import { z } from "zod";
import { tx } from "@/i18n/locales";
import { DomainFailure } from "@/server/errors";
import { api, json, readJson } from "@/server/http";
import { saveVaultSecret, vaultSecretConfigured } from "@/server/vault";
function requirePremium(user: { premium: boolean } | null) {
  if (!user?.premium) throw new DomainFailure("capability_missing", tx("Apenas a conta premium pode salvar Cloudflare", "Only the premium account can save Cloudflare credentials"));
}
export const GET = api(async (_req, { studio, user }) => {
  requirePremium(user);
  return json({ configured: vaultSecretConfigured(studio.db, "CLOUDFLARE_API_TOKEN") && vaultSecretConfigured(studio.db, "CLOUDFLARE_ACCOUNT_ID") });
});
const Input = z.strictObject({ accountId: z.string().trim().min(10).max(100), apiToken: z.string().trim().min(10).max(500) });
export const POST = api(async (req, { studio, user }) => {
  requirePremium(user);
  const { accountId, apiToken } = await readJson(req, Input);
  saveVaultSecret(studio.db, studio.clock, studio.config.paths.dataDir, "CLOUDFLARE_ACCOUNT_ID", accountId);
  saveVaultSecret(studio.db, studio.clock, studio.config.paths.dataDir, "CLOUDFLARE_API_TOKEN", apiToken);
  return json({ ok: true, configured: true });
});
