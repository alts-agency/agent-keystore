import { beforeAll, beforeEach } from 'vitest'
import { applyD1Migrations, env } from 'cloudflare:test'

// Migrations come from worker/migrations through the test config, so the schema under test is the schema deployed.
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM requests'),
    env.DB.prepare('DELETE FROM name_claims'),
    env.DB.prepare('DELETE FROM places'),
    env.DB.prepare('DELETE FROM deletes'),
    env.DB.prepare('DELETE FROM failures'),
    env.DB.prepare('DELETE FROM agent_tokens'),
    env.DB.prepare('DELETE FROM mock_store'),
    env.DB.prepare('DELETE FROM secret_envs'),
    env.DB.prepare('DELETE FROM secrets'),
    env.DB.prepare('DELETE FROM pushes'),
    env.DB.prepare('DELETE FROM mock_bindings'),
    env.DB.prepare('DELETE FROM apps'),
    // A new install has no apps; these three are the tests' own.
    env.DB.prepare(
      `INSERT INTO apps (id, name, slug, worker, repo, created_at) VALUES
        ('app_shop_api',  'Shop API',  'shop-api',  'shop-api',  'example-org/shop-api', '2026-11-15T00:00:00Z'),
        ('app_shop_web',  'Shop Web',  'shop-web',  'shop-web',  'example-org/shop-web', '2026-11-15T00:00:00Z'),
        ('app_frontdesk', 'Frontdesk', 'frontdesk', 'frontdesk', NULL,                   '2026-11-15T00:00:00Z')`,
    ),
  ])
})
