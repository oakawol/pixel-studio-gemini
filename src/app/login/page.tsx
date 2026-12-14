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
    <main id="studio-content" style={{ minHeight: "80vh", display: "grid", placeItems: "center", padding: 24 }}>
      <section style={{ width: "min(440px,100%)", padding: 32, borderRadius: 24, border: "1px solid rgba(127,255,170,.4)", background: "linear-gradient(160deg,#14231a,#0a120c)", color: "#f4fff7", boxShadow: "0 24px 80px rgba(0,0,0,.45)" }}>
        <p style={{ letterSpacing: 3, fontSize: 12, color: "#7dffaa", fontWeight: 700, margin: 0 }}>OAKAWOL</p>
        <h1 style={{ margin: "8px 0", color: "#ffffff", fontSize: 40 }}>Pixel Studio</h1>
        <p style={{ color: "#cfe8d6", lineHeight: 1.6 }}>Create your account or log in with an email code. Free accounts get 10 generations a day.</p>
        {!sent ? (
          <form onSubmit={requestCode}>
            <label style={{ color: "#eafff0", fontWeight: 600 }}>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" style={{ display: "block", width: "100%", boxSizing: "border-box", margin: "8px 0 16px", padding: 14, borderRadius: 12, border: "1px solid rgba(127,255,170,.45)", background: "#ffffff", color: "#102016", fontSize: 16 }} /></label>
            <button type="submit" disabled={busy || retryIn > 0} style={{ width: "100%", padding: 13, borderRadius: 999, fontWeight: 700, border: 0, background: "linear-gradient(90deg,#2563eb,#7c3aed)", color: "#fff", cursor: "pointer", opacity: retryIn > 0 ? 0.6 : 1 }}>{busy ? "Sending..." : retryIn > 0 ? `Try again in ${retryIn}s` : "Send login code"}</button>
          </form>
        ) : (
          <form onSubmit={verify}>
            <label style={{ color: "#eafff0", fontWeight: 600 }}>6 digit code<input inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456" style={{ display: "block", width: "100%", boxSizing: "border-box", margin: "8px 0 16px", padding: 14, borderRadius: 12, border: "1px solid rgba(127,255,170,.45)", background: "#ffffff", color: "#102016", fontSize: 24, letterSpacing: 8, textAlign: "center" }} /></label>
            <button type="submit" disabled={busy || code.length !== 6} style={{ width: "100%", padding: 13, borderRadius: 999, fontWeight: 700, border: 0, background: "linear-gradient(90deg,#2563eb,#7c3aed)", color: "#fff", cursor: "pointer" }}>{busy ? "Checking..." : "Log in"}</button>
            <button type="button" onClick={() => setSent(false)} style={{ width: "100%", marginTop: 10, padding: 10 }}>Use another email</button>
          </form>
        )}
        {message && <p role="status" style={{ color: "#b9ffd0" }}>{message}</p>}
      </section>
    </main>
  );
}
