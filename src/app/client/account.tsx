"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface Me {
  user: { email: string; premium: boolean } | null;
  usage: { usedToday: number; dailyLimit: number | null; remainingToday: number | null } | null;
}

export function useMe() {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    fetch("/api/v1/auth/me").then((r) => r.json()).then(setMe).catch(() => setMe(null));
  }, []);
  return me;
}

export function AccountBadge() {
  const router = useRouter();
  const me = useMe();
  if (!me?.user) return null;
  const usage = me.user.premium ? "Premium · Unlimited" : `${me.usage?.remainingToday ?? 0}/${me.usage?.dailyLimit ?? 10} generations left today`;
  return (
    <span style={{ display: "inline-flex", gap: 8, alignItems: "center", fontSize: 13 }}>
      <span title={me.user.email}>{usage}</span>
      <button type="button" onClick={async () => { await fetch("/api/v1/auth/logout", { method: "POST" }); router.push("/login"); router.refresh(); }}>
        Log out
      </button>
    </span>
  );
}

export function AccountSettings() {
  const me = useMe();
  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [message, setMessage] = useState("");
  const [cfAccount, setCfAccount] = useState("");
  const [cfToken, setCfToken] = useState("");
  const [cfConfigured, setCfConfigured] = useState<boolean | null>(null);
  const [cfMessage, setCfMessage] = useState("");
  useEffect(() => {
    if (me?.user?.premium) {
      fetch("/api/v1/settings/cloudflare-key").then((r) => r.json()).then((d) => setCfConfigured(Boolean(d.configured))).catch(() => undefined);
      fetch("/api/v1/settings/nvidia-key").then((r) => r.json()).then((d) => setConfigured(Boolean(d.configured))).catch(() => undefined);
    }
  }, [me?.user?.premium]);
  if (!me?.user) return null;
  return (
    <section aria-labelledby="account-title" style={{ margin: "24px 0", padding: 20, border: "1px solid rgba(127,255,170,.35)", borderRadius: 16 }}>
      <h2 id="account-title">Account</h2>
      <p>{me.user.email} · {me.user.premium ? "Premium — unlimited generations" : `Free — ${me.usage?.usedToday ?? 0}/${me.usage?.dailyLimit ?? 10} generations used today`}</p>
      {me.user.premium && (
        <form onSubmit={async (e) => {
          e.preventDefault();
          const res = await fetch("/api/v1/settings/nvidia-key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apiKey: key }) });
          setMessage(res.ok ? "NVIDIA key saved on the server. Generation is ready." : "Could not save the key.");
          if (res.ok) { setKey(""); setConfigured(true); }
        }}>
          <label>
            NVIDIA API key {configured ? "(saved)" : "(not saved yet)"}
            <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste NVIDIA key once" style={{ display: "block", width: "100%", margin: "8px 0", padding: 10 }} />
          </label>
          <button type="submit" disabled={key.trim().length < 10}>Save NVIDIA key</button>
          {message && <p role="status">{message}</p>}
          <p>The key is encrypted on the server and is never shown again.</p>
        </form>
      )}
      {me.user.premium && (
        <form onSubmit={async (e) => {
          e.preventDefault();
          const res = await fetch("/api/v1/settings/cloudflare-key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accountId: cfAccount, apiToken: cfToken }) });
          setCfMessage(res.ok ? "Cloudflare saved on the server. Its image models are ready." : "Could not save Cloudflare credentials.");
          if (res.ok) { setCfAccount(""); setCfToken(""); setCfConfigured(true); }
        }}>
          <label>Cloudflare account ID {cfConfigured ? "(saved)" : "(not saved yet)"}<input autoComplete="off" value={cfAccount} onChange={(e) => setCfAccount(e.target.value)} placeholder="Paste account ID once" style={{ display: "block", width: "100%", margin: "8px 0", padding: 10 }} /></label>
          <label>Cloudflare API token<input type="password" autoComplete="off" value={cfToken} onChange={(e) => setCfToken(e.target.value)} placeholder="Paste Workers AI token once" style={{ display: "block", width: "100%", margin: "8px 0", padding: 10 }} /></label>
          <button type="submit" disabled={cfAccount.trim().length < 10 || cfToken.trim().length < 10}>Save Cloudflare</button>
          {cfMessage && <p role="status">{cfMessage}</p>}
          <p>Encrypted on the server and never shown again.</p>
        </form>
      )}
    </section>
  );
}
