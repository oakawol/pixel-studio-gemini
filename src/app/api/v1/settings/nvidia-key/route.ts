import { z } from "zod";
import { tx } from "@/i18n/locales";
import { DomainFailure } from "@/server/errors";
import { api, json, readJson } from "@/server/http";
import { saveVaultSecret, vaultSecretConfigured } from "@/server/vault";

function requirePremium(user: { premium: boolean } | null) {
  if (!user?.premium) throw new DomainFailure("capability_missing", tx("Apenas a conta premium pode salvar a chave NVIDIA", "Only the premium account can save the NVIDIA key"));
}

export const GET = api(async (_req, { studio, user }) => {
  requirePremium(user);
  return json({ configured: Boolean(process.env.NVIDIA_API_KEY) || vaultSecretConfigured(studio.db, "NVIDIA_API_KEY") });
});

const Input = z.strictObject({ apiKey: z.string().trim().min(10).max(500) });

export const POST = api(async (req, { studio, user }) => {
  requirePremium(user);
  const { apiKey } = await readJson(req, Input);
  saveVaultSecret(studio.db, studio.clock, studio.config.paths.dataDir, "NVIDIA_API_KEY", apiKey);
  // Seed the default FLUX.3 profile if it was deleted.
  studio.db.run(
    `INSERT OR IGNORE INTO provider_profiles (id, name, transport, base_url, secret_ref, model, concurrency, config_json, created_at, updated_at)
     VALUES ('nvidia-flux3', 'NVIDIA FLUX.3 Klein', 'nvidia_qwen_image', NULL, 'NVIDIA_API_KEY', 'black-forest-labs/flux-3-image-klein', 1, '{}', :now, :now)`,
    { now: studio.clock.now().toISOString() },
  );
  return json({ ok: true, configured: true });
});
