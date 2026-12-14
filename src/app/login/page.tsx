"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function requestCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMessage("");
    const res = await fetch("/api/v1/auth/request-code", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
    setBusy(false);
    if (res.ok) { setSent(true); setMessage("Code sent. Check your email inbox."); }
    else { const d = await res.json().catch(() => ({})); setMessage(d.message ?? "Could not send the code. Try again."); }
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
      <section style={{ width: "min(440px,100%)", padding: 32, borderRadius: 24, border: "1px solid rgba(127,255,170,.4)", background: "rgba(10,18,12,.92)", boxShadow: "0 24px 80px rgba(0,0,0,.45)" }}>
        <p style={{ letterSpacing: 3, fontSize: 12, opacity: .75 }}>OAKAWOL</p>
        <h1 style={{ margin: "8px 0" }}>Pixel Studio</h1>
        <p>Create your account or log in with an email code. Free accounts get 10 generations a day.</p>
        {!sent ? (
          <form onSubmit={requestCode}>
            <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" style={{ display: "block", width: "100%", margin: "8px 0 16px", padding: 12, borderRadius: 10 }} /></label>
            <button type="submit" disabled={busy} style={{ width: "100%", padding: 13, borderRadius: 999, fontWeight: 700 }}>{busy ? "Sending..." : "Send login code"}</button>
          </form>
        ) : (
          <form onSubmit={verify}>
            <label>6 digit code<input inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456" style={{ display: "block", width: "100%", margin: "8px 0 16px", padding: 12, borderRadius: 10, fontSize: 24, letterSpacing: 8, textAlign: "center" }} /></label>
            <button type="submit" disabled={busy || code.length !== 6} style={{ width: "100%", padding: 13, borderRadius: 999, fontWeight: 700 }}>{busy ? "Checking..." : "Log in"}</button>
            <button type="button" onClick={() => setSent(false)} style={{ width: "100%", marginTop: 10, padding: 10 }}>Use another email</button>
          </form>
        )}
        {message && <p role="status">{message}</p>}
      </section>
    </main>
  );
}
