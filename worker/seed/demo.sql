-- Demo rows for looking at the console. Applied by hand, never by `npm run db:migrate`:
--   npx wrangler d1 execute keystore --local --file worker/seed/demo.sql
-- Every row says what the mock bindings say, so a "pushed" secret is consistent with its fake Cloudflare side.

INSERT OR IGNORE INTO apps (id, name, slug, worker, repo, created_at) VALUES
  ('app_demo_api',   'Example API',   'example-api',   'example-api',   'example-org/example-api', '2026-11-15T00:00:00Z'),
  ('app_demo_web',   'Example Web',   'example-web',   'example-web',   'example-org/example-web', '2026-11-15T00:00:00Z'),
  ('app_demo_notes', 'Example Notes', 'example-notes', 'example-notes', NULL,                      '2026-11-15T00:00:00Z');

INSERT OR IGNORE INTO secrets
  (id, app_id, name, provider, details, preview, fingerprint, length, state, pushed_at, created_at, updated_at)
VALUES
  ('sec_demo_openai', 'app_demo_api', 'OPENAI_API_KEY', 'openai', 'Replies and embeddings for the assistant',
   'sk-pro••••••Xr7Q', '9f2c1a4b', 164, 'in_cloudflare', '2026-11-14T09:12:00Z', '2026-10-02T08:00:00Z', '2026-11-14T09:12:00Z'),
  ('sec_demo_discord', 'app_demo_api', 'DISCORD_OPS_WEBHOOK', 'discord', 'the #ops webhook',
   'discord.com/••••••LmTz', '4b81d0c2', 118, 'in_cloudflare', '2026-11-13T17:40:00Z', '2026-09-19T11:00:00Z', '2026-11-13T17:40:00Z'),
  ('sec_demo_stripe', 'app_demo_web', 'STRIPE_SECRET_KEY', 'stripe', 'Checkout for the website',
   'sk_liv••••••9Kp2', 'c73a5e19', 107, 'stale', '2026-09-28T10:05:00Z', '2026-08-04T09:30:00Z', '2026-09-28T10:05:00Z'),
  ('sec_demo_resend', 'app_demo_web', 'RESEND_API_KEY', 'resend', 'Contact form and receipts',
   're_8f2••••••Qz1A', 'a1d94b70', 36, 'in_cloudflare', '2026-11-13T17:35:00Z', '2026-08-04T09:31:00Z', '2026-11-13T17:35:00Z'),
  ('sec_demo_gh', 'app_demo_notes', 'GITHUB_TOKEN', 'github', 'Reads the private repos for release notes',
   'ghp_7Kd••••••m4Qe', 'e20b6c88', 40, 'in_cloudflare', '2026-11-12T14:20:00Z', '2026-10-21T16:00:00Z', '2026-11-12T14:20:00Z');

INSERT OR IGNORE INTO secret_envs (secret_id, env, state, pushed_at) VALUES
  ('sec_demo_openai',  'prod', 'in_cloudflare', '2026-11-14T09:12:00Z'),
  ('sec_demo_openai',  'uat',  'in_cloudflare', '2026-11-14T09:12:00Z'),
  ('sec_demo_discord', 'prod', 'in_cloudflare', '2026-11-13T17:40:00Z'),
  ('sec_demo_stripe',  'prod', 'in_cloudflare', '2026-09-28T10:05:00Z'),
  ('sec_demo_stripe',  'uat',  'stale',         '2026-09-28T10:05:00Z'),
  ('sec_demo_resend',  'prod', 'in_cloudflare', '2026-11-13T17:35:00Z'),
  ('sec_demo_gh',      'prod', 'in_cloudflare', '2026-11-12T14:20:00Z');

INSERT OR IGNORE INTO mock_bindings (script, name, pushed_at) VALUES
  ('example-api',     'OPENAI_API_KEY',       '2026-11-14T09:12:00Z'),
  ('example-api-uat', 'OPENAI_API_KEY',       '2026-11-14T09:12:00Z'),
  ('example-api',     'DISCORD_OPS_WEBHOOK',  '2026-11-13T17:40:00Z'),
  ('example-web',     'STRIPE_SECRET_KEY',    '2026-09-28T10:05:00Z'),
  ('example-web',     'RESEND_API_KEY',       '2026-11-13T17:35:00Z'),
  ('example-notes',   'GITHUB_TOKEN',         '2026-11-12T14:20:00Z');

INSERT OR IGNORE INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at) VALUES
  ('sec_demo_openai',  'OPENAI_API_KEY',      'Example API',  'prod', 'replace', 'ok', 'fingerprint 9f2c1a4b', 'owner@example.com', '2026-11-14T09:12:00Z'),
  ('sec_demo_discord', 'DISCORD_OPS_WEBHOOK', 'Example API',  'prod', 'create',  'ok', 'fingerprint 4b81d0c2', 'owner@example.com', '2026-11-13T17:40:00Z'),
  ('sec_demo_resend',  'RESEND_API_KEY',      'Example Web',  'prod', 'create',  'ok', 'fingerprint a1d94b70', 'owner@example.com', '2026-11-13T17:35:00Z'),
  ('sec_demo_gh',      'GITHUB_TOKEN',        'Example Notes', 'prod', 'create',  'ok', 'fingerprint e20b6c88', 'owner@example.com', '2026-11-12T14:20:00Z'),
  ('sec_demo_stripe',  'STRIPE_SECRET_KEY',   'Example Web',  'prod', 'replace', 'ok', 'fingerprint c73a5e19', 'owner@example.com', '2026-09-28T10:05:00Z');
