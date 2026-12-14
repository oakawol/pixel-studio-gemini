import { z } from "zod";
import { requestOtp } from "@/server/auth";
import { api, json, readJson } from "@/server/http";

const Input = z.strictObject({ email: z.email().max(254) });

export const POST = api(async (req, { studio }) => {
  const { email } = await readJson(req, Input);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
  await requestOtp(studio, email, ip);
  return json({ ok: true, message: "If this email can receive mail, a login code is on its way." });
});
