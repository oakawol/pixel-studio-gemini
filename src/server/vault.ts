import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Db } from "./db/connection";
import { iso, type Clock } from "./util";

/** Encrypted server-side secret storage. Values are never returned to the browser. */
function vaultKey(dataDir: string): Buffer {
  const fromEnv = process.env.PIXEL_STUDIO_VAULT_KEY;
  if (fromEnv) return Buffer.from(fromEnv, "base64").subarray(0, 32).length === 32
    ? Buffer.from(fromEnv, "base64").subarray(0, 32)
    : Buffer.alloc(32, fromEnv);
  const file = path.join(dataDir, ".vault-key");
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
  return Buffer.from(readFileSync(file, "utf8").trim(), "base64");
}

export function saveVaultSecret(db: Db, clock: Clock, dataDir: string, name: string, value: string): void {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", vaultKey(dataDir), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const payload = [iv, cipher.getAuthTag(), encrypted].map((b) => b.toString("base64")).join(".");
  db.run(
    `INSERT INTO vault_secrets (name, payload, updated_at) VALUES (:name, :payload, :now)
     ON CONFLICT(name) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
    { name, payload, now: iso(clock.now()) },
  );
}

export function readVaultSecret(db: Db, dataDir: string, name: string): string | null {
  try {
    const row = db.get<{ payload: string }>("SELECT payload FROM vault_secrets WHERE name = :name", { name });
    if (!row) return null;
    const [iv, tag, encrypted] = row.payload.split(".").map((p) => Buffer.from(p, "base64"));
    const decipher = createDecipheriv("aes-256-gcm", vaultKey(dataDir), iv!);
    decipher.setAuthTag(tag!);
    return Buffer.concat([decipher.update(encrypted!), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function vaultSecretConfigured(db: Db, name: string): boolean {
  try {
    return Boolean(db.get("SELECT name FROM vault_secrets WHERE name = :name", { name }));
  } catch {
    return false;
  }
}
