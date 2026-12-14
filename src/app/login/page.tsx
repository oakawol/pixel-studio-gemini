"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [retryIn, setRetryIn] = useState(0);

  useEffect(() => {
    if (retryIn <= 0) return;
    const t = setTimeout(() => setRetryIn((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [retryIn]);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMessage("");
    const res = await fetch("/api/v1/auth/request-code", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
    setBusy(false);
    if (res.ok) { setSent(true); setMessage("Code sent. Check your email inbox."); }
    else {
      const d = await res.json().catch(() => ({}));
      const wait = Number(d.details?.retryAfterSeconds ?? 0);
      if (wait > 0) setRetryIn(wait);
      setMessage(d.message ?? "Could not send the code. Try again.");
    }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMessage("");
    const res = await fetch("/api/v1/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, code }) });
    setBusy(false);
    if (res.ok) { router.push("/"); router.refresh(); }
    else { const d = await res.json().catch(() => ({})); setMessage(d.message ?? "Invalid or expired code."); }
  }

  return (
    <main id="studio-content" className="login-main">
      <section className="login-card">
        <p className="login-kicker">OAKAWOL</p>
        <h1>Pixel Studio</h1>
        <p className="login-sub">Create your account or log in with an email code. Free accounts get 10 generations a day.</p>
        {!sent ? (
          <form onSubmit={requestCode}>
            <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className="login-input" /></label>
            <button type="submit" className="login-submit" disabled={busy || retryIn > 0}>{busy ? "Sending..." : retryIn > 0 ? `Try again in ${retryIn}s` : "Send login code"}</button>
          </form>
        ) : (
          <form onSubmit={verify}>
            <label>6 digit code<input inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456" className="login-input login-code" /></label>
            <button type="submit" className="login-submit" disabled={busy || code.length !== 6}>{busy ? "Checking..." : "Log in"}</button>
            <button type="button" className="login-alt secondary" onClick={() => setSent(false)}>Use another email</button>
          </form>
        )}
        {message && <p role="status" className="login-message">{message}</p>}
      </section>
    </main>
  );
}
