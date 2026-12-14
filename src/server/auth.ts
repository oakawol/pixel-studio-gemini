import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { tx } from "@/i18n/locales";
import { DomainFailure } from "./errors";
import type { Studio } from "./studio";
import { iso, newId } from "./util";

export const SESSION_COOKIE = "pixel_studio_session";
export const OTP_TTL_MS = 10 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AuthUser { id: string; email: string; premium: boolean; }
export interface Usage { premium: boolean; usedToday: number; dailyLimit: number | null; remainingToday: number | null; day: string; }

export function normalizeEmail(email: string): string { return email.trim().toLowerCase(); }
export function isPremiumEmail(studio: Studio, email: string): boolean {
  return studio.config.premiumEmails.includes(normalizeEmail(email));
}
export function usageDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function otpHash(email: string, code: string): string { return hash(`pixel-studio-otp:${email}:${code}`); }

export type SendOtpEmail = (email: string, code: string) => Promise<void>;

export async function sendOtpWithResend(email: string, code: string): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new DomainFailure("provider_auth", tx("Envio de e-mail não configurado", "Email sending is not configured"));
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: process.env.PIXEL_STUDIO_EMAIL_FROM ?? "Oakawol Pixel Studio <login@oakawol.online>",
      to: [email],
      subject: "Your Pixel Studio login code",
      text: `Your Pixel Studio login code is ${code}. It expires in 10 minutes. If you did not ask for it, ignore this email.`,
      html: `<div style="font-family:Arial,sans-serif;background:#0b0f0c;color:#f4fff6;padding:32px;border-radius:16px"><h1 style="margin:0 0 12px">Pixel Studio</h1><p>Your login code is:</p><p style="font-size:36px;letter-spacing:8px;font-weight:700">${code}</p><p>It expires in 10 minutes. If you did not ask for it, ignore this email.</p></div>`,
    }),
  });
  if (!res.ok) throw new DomainFailure("provider_unavailable", tx("Não foi possível enviar o código", "Could not send the login code"));
}

export async function requestOtp(studio: Studio, rawEmail: string, ip: string, send: SendOtpEmail = sendOtpWithResend): Promise<void> {
  const email = normalizeEmail(rawEmail);
  const now = studio.clock.now();
  const hourAgo = iso(new Date(now.getTime() - 60 * 60 * 1000));
  const tenMinutesAgo = now.getTime() - 10 * 60 * 1000;
  // Rows are inserted only after a successful send, so every row here is a
  // code that actually reached the inbox; failed sends never count.
  // Limit: 3 codes per 10 minutes and 10 per hour per email.
  const emailRows = studio.db.all<{ created_at: string }>(
    "SELECT created_at FROM auth_otps WHERE email = :email AND created_at > :since ORDER BY created_at DESC",
    { email, since: hourAgo },
  );
  const ipCount = studio.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM auth_otps WHERE ip = :ip AND created_at > :since", { ip, since: hourAgo })!.n;
  const recent = emailRows.filter((r) => Date.parse(r.created_at) > tenMinutesAgo);
  let retryAfterSeconds = 0;
  if (recent.length >= 3) retryAfterSeconds = Math.max(retryAfterSeconds, Math.ceil((Date.parse(recent[2]!.created_at) + 600_000 - now.getTime()) / 1000));
  if (emailRows.length >= 10) retryAfterSeconds = Math.max(retryAfterSeconds, Math.ceil((Date.parse(emailRows[9]!.created_at) + 3_600_000 - now.getTime()) / 1000));
  if (ipCount >= 30) retryAfterSeconds = Math.max(retryAfterSeconds, 60);
  if (retryAfterSeconds > 0) {
    const wait = retryAfterSeconds >= 120 ? `${Math.ceil(retryAfterSeconds / 60)} minutes` : `${retryAfterSeconds} seconds`;
    throw new DomainFailure(
      "budget_exceeded",
      tx(`Muitos códigos pedidos. Tente de novo em ${wait}`, `Too many codes requested. Try again in ${wait}`),
      { retryAfterSeconds },
    );
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await send(email, code);
  const sentAt = studio.clock.now();
  studio.db.run(
    "INSERT INTO auth_otps (id, email, code_hash, ip, attempts, expires_at, created_at) VALUES (:id, :email, :hash, :ip, 0, :expires, :now)",
    { id: newId("otp"), email, hash: otpHash(email, code), ip, expires: iso(new Date(sentAt.getTime() + OTP_TTL_MS)), now: iso(sentAt) },
  );
}

export function verifyOtp(studio: Studio, rawEmail: string, code: string): { user: AuthUser; token: string } {
  const email = normalizeEmail(rawEmail);
  const now = studio.clock.now();
  const row = studio.db.get<{ id: string; code_hash: string; attempts: number; expires_at: string }>(
    "SELECT id, code_hash, attempts, expires_at FROM auth_otps WHERE email = :email AND used_at IS NULL ORDER BY created_at DESC LIMIT 1",
    { email },
  );
  const invalid = () => new DomainFailure("validation_failed", tx("Código inválido ou expirado", "Invalid or expired code"));
  if (!row || Date.parse(row.expires_at) <= now.getTime() || row.attempts >= 5) throw invalid();
  const expected = Buffer.from(row.code_hash, "hex");
  const actual = Buffer.from(otpHash(email, code), "hex");
  if (!timingSafeEqual(expected, actual)) {
    studio.db.run("UPDATE auth_otps SET attempts = attempts + 1 WHERE id = :id", { id: row.id });
    throw invalid();
  }
  return studio.db.transaction(() => {
    studio.db.run("UPDATE auth_otps SET used_at = :now WHERE id = :id", { now: iso(now), id: row.id });
    let user = studio.db.get<{ id: string; email: string }>("SELECT id, email FROM users WHERE email = :email", { email });
    if (!user) {
      user = { id: newId("usr"), email };
      studio.db.run("INSERT INTO users (id, email, created_at, last_login_at) VALUES (:id, :email, :now, :now)", { ...user, now: iso(now) });
    } else {
      studio.db.run("UPDATE users SET last_login_at = :now WHERE id = :id", { id: user.id, now: iso(now) });
    }
    const token = randomBytes(32).toString("base64url");
    studio.db.run(
      "INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at) VALUES (:id, :user, :hash, :expires, :now)",
      { id: newId("ses"), user: user.id, hash: hash(token), expires: iso(new Date(now.getTime() + SESSION_TTL_MS)), now: iso(now) },
    );
    return { user: { ...user, premium: isPremiumEmail(studio, email) }, token };
  });
}

export function userForToken(studio: Studio, token: string | undefined): AuthUser | null {
  if (!token) return null;
  const row = studio.db.get<{ id: string; email: string; expires_at: string }>(
    "SELECT u.id, u.email, s.expires_at FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = :hash",
    { hash: hash(token) },
  );
  if (!row || Date.parse(row.expires_at) <= studio.clock.now().getTime()) return null;
  return { id: row.id, email: row.email, premium: isPremiumEmail(studio, row.email) };
}

export function tokenFromRequest(req: Request): string | undefined {
  const cookie = req.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

export function logout(studio: Studio, token: string | undefined): void {
  if (token) studio.db.run("DELETE FROM auth_sessions WHERE token_hash = :hash", { hash: hash(token) });
}

export function usageFor(studio: Studio, user: AuthUser): Usage {
  const day = usageDay(studio.clock.now());
  const usedToday = studio.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM generation_usage WHERE user_id = :user AND day = :day", { user: user.id, day })!.n;
  const dailyLimit = user.premium ? null : studio.config.dailyGenerationLimit;
  return { premium: user.premium, usedToday, dailyLimit, remainingToday: dailyLimit === null ? null : Math.max(0, dailyLimit - usedToday), day };
}

/** Called inside the job enqueue transaction via queue apply callback. */
export function recordGenerationUsage(studio: Studio, user: AuthUser, jobId: string): void {
  const usage = usageFor(studio, user);
  if (usage.dailyLimit !== null && usage.usedToday >= usage.dailyLimit) {
    throw new DomainFailure("budget_exceeded", tx(`Limite diário de ${usage.dailyLimit} gerações atingido`, `Daily limit of ${usage.dailyLimit} generations reached`), { usage });
  }
  studio.db.run(
    "INSERT INTO generation_usage (id, user_id, job_id, day, created_at) VALUES (:id, :user, :job, :day, :now)",
    { id: newId("use"), user: user.id, job: jobId, day: usage.day, now: iso(studio.clock.now()) },
  );
}

export function sessionCookie(token: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`;
}
export function clearSessionCookie(): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=0`;
}
