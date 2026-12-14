CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_login_at TEXT
) STRICT;
CREATE TABLE auth_otps (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  ip TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX auth_otps_email_created ON auth_otps(email, created_at);
CREATE INDEX auth_otps_ip_created ON auth_otps(ip, created_at);
CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE TABLE generation_usage (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL,
  day TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX generation_usage_user_day ON generation_usage(user_id, day);
CREATE TABLE vault_secrets (
  name TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
INSERT OR IGNORE INTO provider_profiles (id, name, transport, base_url, secret_ref, model, concurrency, config_json, created_at, updated_at)
VALUES ('nvidia-flux3', 'NVIDIA FLUX.3 Klein', 'nvidia_qwen_image', NULL, 'NVIDIA_API_KEY', 'black-forest-labs/flux-3-image-klein', 1, '{}', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z');
DELETE FROM provider_profiles WHERE transport = 'codex_cli';
