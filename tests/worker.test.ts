import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiBootstrap, ApiSecretResult, ApiTokenMinted } from '../shared/types'

// The real Worker, a real D1, and the mock Cloudflare store: every route below runs exactly as it does locally.
const BASE = 'http://keystore.test'
const VALUE = 'sk-test-1234567890abcdef'
const HEADERS = { 'content-type': 'application/json', origin: BASE }

function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(BASE + path, init), env)
}

function write(path: string, method: string, body: unknown, init: RequestInit = {}): Promise<Response> {
  return call(path, { method, headers: HEADERS, body: JSON.stringify(body), ...init })
}

const secret = (over: Record<string, unknown> = {}) => ({
  appId: 'app_shop_api',
  name: 'TEST_KEY',
  envs: ['prod'],
  value: VALUE,
  ...over,
})

async function bootstrap(init: RequestInit = {}): Promise<ApiBootstrap> {
  return (await call('/api/bootstrap', init)).json() as Promise<ApiBootstrap>
}

async function count(sql: string): Promise<number> {
  const row = await env.DB.prepare(sql).first<{ n: number }>()
  return row?.n ?? 0
}

beforeAll(() => {
  listing.waitMs = 0
})

describe('reading the console', () => {
  it('gives the three apps, no secrets, and the development identity', async () => {
    const data = await bootstrap()
    expect(data.apps.map((app) => app.slug)).toEqual(['frontdesk', 'shop-api', 'shop-web'])
    expect(data.secrets).toEqual([])
    expect(data.activity).toEqual([])
    expect(data.me.email).toBe('you@localhost')
    expect(data.mock).toBe(true)
    expect(data.environment).toBe('development')
  })

  it('refuses in production without a verified Cloudflare Access token, header or not (tests/access.test.ts)', async () => {
    const production = new Proxy(env, {
      get: (target, key) => (key === 'ENVIRONMENT' ? 'production' : Reflect.get(target, key)),
    }) as typeof env

    const anonymous = await worker.fetch(new Request(`${BASE}/api/bootstrap`), production)
    expect(anonymous.status).toBe(401)

    const headerOnly = await worker.fetch(
      new Request(`${BASE}/api/bootstrap`, {
        headers: { 'cf-access-authenticated-user-email': 'owner@example.com' },
      }),
      production,
    )
    expect(headerOnly.status).toBe(401)
  })
})

describe('creating a secret', () => {
  it('stores the short form and the fingerprint, never the value, and proves the name landed', async () => {
    const response = await write('/api/secrets', 'POST', secret({ envs: ['prod', 'uat'] }))
    expect(response.status).toBe(201)
    const body = (await response.json()) as ApiSecretResult

    expect(body.secret.preview).toBe('sk-tes••••••cdef')
    expect(body.secret.fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(body.secret.length).toBe(VALUE.length)
    expect(body.secret.state).toBe('in_cloudflare')
    expect(body.secret.envs.map((entry) => entry.env)).toEqual(['prod', 'uat'])

    const names = await env.DB.prepare('SELECT script, name FROM mock_bindings ORDER BY script').all()
    expect(names.results).toEqual([
      { script: 'shop-api', name: 'TEST_KEY' },
      { script: 'shop-api-uat', name: 'TEST_KEY' },
    ])

    expect(await count('SELECT COUNT(*) AS n FROM pushes')).toBe(2)
    expect(await count('SELECT COUNT(*) AS n FROM secret_envs')).toBe(2)
  })

  it('never lets the value into the database or into a reply', async () => {
    const created = await (await write('/api/secrets', 'POST', secret())).text()
    const listed = await (await call('/api/bootstrap')).text()
    const replaced = await (await write('/api/secrets/sec-unknown', 'PUT', { value: VALUE })).text()

    for (const payload of [created, listed, replaced]) expect(payload).not.toContain(VALUE)

    const rows = await env.DB.prepare(
      'SELECT name, provider, details, preview, fingerprint, previous_fingerprint FROM secrets',
    ).all()
    expect(JSON.stringify(rows.results)).not.toContain(VALUE)

    const pushes = await env.DB.prepare('SELECT detail FROM pushes').all()
    expect(JSON.stringify(pushes.results)).not.toContain(VALUE)
  })

  it('refuses a second live secret of the same name, and the database is the one that decides', async () => {
    expect((await write('/api/secrets', 'POST', secret())).status).toBe(201)
    const duplicate = await write('/api/secrets', 'POST', secret({ value: 'another-value-here' }))
    expect(duplicate.status).toBe(400)
    expect(((await duplicate.json()) as { error: string }).error).toContain('already has a key with this name')

    // A name can be used again once the first one is deleted, because the index only covers live rows.
    const body = (await (await call('/api/bootstrap')).json()) as ApiBootstrap
    await write(`/api/secrets/${body.secrets[0].id}`, 'DELETE', { confirm: 'TEST_KEY' })
    expect((await write('/api/secrets', 'POST', secret())).status).toBe(201)
    expect(await count('SELECT COUNT(*) AS n FROM secrets')).toBe(2)
  })

  it('refuses names, values and environments Cloudflare would refuse', async () => {
    const cases = [
      secret({ name: 'lower_case' }),
      secret({ name: '1LEADING' }),
      secret({ name: 'A'.repeat(64) }),
      secret({ name: '' }),
      secret({ value: 'abc' }),
      secret({ value: `x${'\u0001'}value` }),
      secret({ value: 'x'.repeat(6000) }),
      secret({ envs: [] }),
      secret({ envs: ['prod', 'prod', 'prod', 'prod'] }),
      secret({ envs: ['staging'] }),
      secret({ appId: 'app_nope' }),
    ]
    for (const payload of cases) {
      const response = await write('/api/secrets', 'POST', payload)
      expect(response.status, JSON.stringify(payload).slice(0, 60)).toBe(400)
    }
    expect(await count('SELECT COUNT(*) AS n FROM secrets')).toBe(0)
  })

  it('accepts a full 5 KB value and one that only fits in bytes under the limit', async () => {
    const maximal = await write('/api/secrets', 'POST', secret({ name: 'FIVE_KB', value: 'a'.repeat(5120) }))
    expect(maximal.status).toBe(201)

    // Four-byte characters: 1,400 of them are 5,600 bytes, so the byte rule has to be the one that decides.
    const emoji = await write('/api/secrets', 'POST', secret({ name: 'EMOJI', value: '🔑'.repeat(1400) }))
    expect(emoji.status).toBe(400)
  })

  it('keeps prose short so a row cannot be pushed out of shape', async () => {
    const response = await write(
      '/api/secrets',
      'POST',
      secret({ provider: 'p'.repeat(100), details: 'd'.repeat(400) }),
    )
    const body = (await response.json()) as ApiSecretResult
    expect(body.secret.provider).toHaveLength(40)
    expect(body.secret.details).toHaveLength(300)
  })

  it('refuses a write from another site, and still serves a read without an Origin', async () => {
    const crossSite = await write('/api/secrets', 'POST', secret(), { headers: { 'content-type': 'application/json', origin: 'https://evil.test' } })
    expect(crossSite.status).toBe(403)
    expect((await call('/api/bootstrap')).status).toBe(200)
  })

  it('logs one activity row per environment, naming the fingerprint and never the value', async () => {
    await write('/api/secrets', 'POST', secret({ envs: ['prod', 'dev'] }))
    const activity = (await bootstrap()).activity
    expect(activity.map((entry) => entry.env).sort()).toEqual(['dev', 'prod'])
    for (const entry of activity) {
      expect(entry.action).toBe('create')
      expect(entry.detail).toMatch(/^fingerprint [0-9a-f]{8}$/)
      expect(entry.detail).not.toContain(VALUE)
    }
  })
})

describe('replacing a value', () => {
  it('moves the fingerprint on and keeps the old one as history', async () => {
    const created = (await (await write('/api/secrets', 'POST', secret())).json()) as ApiSecretResult
    const replaced = await write(`/api/secrets/${created.secret.id}`, 'PUT', { value: 'sk-new-value-0000000' })
    expect(replaced.status).toBe(200)
    const body = (await replaced.json()) as ApiSecretResult

    expect(body.secret.fingerprint).not.toBe(created.secret.fingerprint)
    expect(body.secret.preview).toBe('sk-new••••••0000')
    expect(body.secret.replacedAt).not.toBeNull()
    expect(body.results.every((result) => result.ok)).toBe(true)

    const stored = await env.DB.prepare('SELECT previous_fingerprint FROM secrets WHERE id = ?')
      .bind(created.secret.id)
      .first<{ previous_fingerprint: string }>()
    expect(stored?.previous_fingerprint).toBe(created.secret.fingerprint)
  })

  it('refuses an unknown secret and a value too short to be one', async () => {
    expect((await write('/api/secrets/sec_nope', 'PUT', { value: VALUE })).status).toBe(400)
    const created = (await (await write('/api/secrets', 'POST', secret())).json()) as ApiSecretResult
    expect((await write(`/api/secrets/${created.secret.id}`, 'PUT', { value: 'no' })).status).toBe(400)
  })
})

describe('deleting a secret', () => {
  it('refuses the wrong confirmation and keeps the secret visible', async () => {
    const created = (await (await write('/api/secrets', 'POST', secret())).json()) as ApiSecretResult
    const refused = await write(`/api/secrets/${created.secret.id}`, 'DELETE', { confirm: 'test_key' })
    expect(refused.status).toBe(400)
    expect((await bootstrap()).secrets).toHaveLength(1)
    expect(await count('SELECT COUNT(*) AS n FROM mock_bindings')).toBe(1)
  })

  it('stays visible and failed when Cloudflare refuses the delete', async () => {
    const created = (await (await write('/api/secrets', 'POST', secret())).json()) as ApiSecretResult
    // A trigger stands in for a refused account call: the D1 stand-in throws on the delete the Worker attempts.
    await env.DB.exec(
      "CREATE TRIGGER refuse_delete BEFORE DELETE ON mock_bindings BEGIN SELECT RAISE(ABORT, 'refused by the account'); END;",
    )
    try {
      const response = await write(`/api/secrets/${created.secret.id}`, 'DELETE', { confirm: 'TEST_KEY' })
      const body = (await response.json()) as { deleted: boolean; results: { ok: boolean }[] }
      expect(response.status).toBe(200)
      expect(body.deleted).toBe(false)
      expect(body.results[0].ok).toBe(false)

      expect((await bootstrap()).secrets).toHaveLength(1)
      const row = await env.DB.prepare('SELECT state, deleted_at FROM secrets WHERE id = ?')
        .bind(created.secret.id)
        .first<{ state: string; deleted_at: string | null }>()
      expect(row?.state).toBe('push_failed')
      expect(row?.deleted_at).toBeNull()
    } finally {
      await env.DB.exec('DROP TRIGGER refuse_delete')
    }
  })

  it('removes it everywhere, hides it from the console and keeps the record as history', async () => {
    const created = (await (await write('/api/secrets', 'POST', secret({ envs: ['prod', 'uat'] }))).json()) as ApiSecretResult
    const response = await write(`/api/secrets/${created.secret.id}`, 'DELETE', { confirm: 'TEST_KEY' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ deleted: true })

    expect((await bootstrap()).secrets).toEqual([])
    expect(await count('SELECT COUNT(*) AS n FROM mock_bindings')).toBe(0)

    const row = await env.DB.prepare('SELECT state, deleted_at FROM secrets WHERE id = ?')
      .bind(created.secret.id)
      .first<{ state: string; deleted_at: string | null }>()
    expect(row?.state).toBe('deleted')
    expect(row?.deleted_at).not.toBeNull()

    const activity = await env.DB.prepare("SELECT action, state FROM pushes WHERE action = 'delete'").all()
    expect(activity.results).toHaveLength(2)
    expect((await write(`/api/secrets/${created.secret.id}`, 'DELETE', { confirm: 'TEST_KEY' })).status).toBe(400)
  })
})

describe('agent tokens and the agent door', () => {
  async function mint(name = 'ask window'): Promise<string> {
    const response = await write('/api/tokens', 'POST', { name })
    expect(response.status).toBe(201)
    return ((await response.json()) as ApiTokenMinted).token
  }

  function agent(token: string, path: string, init: RequestInit = {}): Promise<Response> {
    return worker.fetch(
      new Request(BASE + path, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
      }),
      env,
    )
  }

  it('shows the plaintext once and keeps only a hash and a prefix', async () => {
    const response = await write('/api/tokens', 'POST', { name: 'the ask window' })
    expect(response.status).toBe(201)
    const body = (await response.json()) as ApiTokenMinted
    expect(body.token).toMatch(/^ks_[0-9a-f]{48}$/)
    expect(body.record.prefix).toBe(body.token.slice(0, 11))

    const stored = await env.DB.prepare('SELECT name, prefix, hash FROM agent_tokens').first<{
      name: string
      prefix: string
      hash: string
    }>()
    expect(stored?.name).toBe('the ask window')
    expect(stored?.hash).not.toContain(body.token)
    expect(stored?.hash).toHaveLength(64)
  })

  it('opens the agent door only with a live token', async () => {
    const token = await mint()
    expect((await agent(token, '/api/agent/whoami')).status).toBe(200)
    expect(((await (await agent(token, '/api/agent/whoami')).json()) as { actor: string }).actor).toBe(
      'agent:ask window',
    )

    expect((await call('/api/agent/apps')).status).toBe(401)
    expect((await agent('ks_' + '0'.repeat(48), '/api/agent/apps')).status).toBe(401)

    const id = await env.DB.prepare('SELECT id FROM agent_tokens').first<{ id: string }>()
    await write(`/api/tokens/${id!.id}`, 'DELETE', {})
    expect((await agent(token, '/api/agent/apps')).status).toBe(401)
  })

  it('cannot mint, list or delete anything with an agent token', async () => {
    const token = await mint()
    expect((await agent(token, '/api/tokens', { method: 'POST', body: JSON.stringify({ name: 'x' }) })).status).toBe(401)
    expect((await agent(token, '/api/bootstrap')).status).toBe(401)

    const created = (await (await write('/api/secrets', 'POST', secret())).json()) as ApiSecretResult
    const removed = await agent(token, `/api/secrets/${created.secret.id}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm: 'TEST_KEY' }),
    })
    expect(removed.status).toBe(401)
    expect((await bootstrap()).secrets).toHaveLength(1)
  })

  it('lists the apps the window may offer', async () => {
    const token = await mint()
    const response = await agent(token, '/api/agent/apps')
    expect(response.status).toBe(200)
    const body = (await response.json()) as { apps: { slug: string }[] }
    expect(body.apps.map((app) => app.slug)).toEqual(['frontdesk', 'shop-api', 'shop-web'])
  })

  it('stores a secret handed over by the window, with the test it ran', async () => {
    const token = await mint()
    const testedAt = new Date().toISOString()
    const response = await agent(token, '/api/agent/secrets', {
      method: 'POST',
      body: JSON.stringify(
        secret({
          details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore',
          envs: ['prod', 'uat'],
          test: { state: 'works', at: testedAt, detail: 'The service accepted it (200).' },
        }),
      ),
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as ApiSecretResult
    expect(body.secret.test.state).toBe('works')
    expect(body.secret.test.at).toBe(testedAt)
    expect(body.secret.preview).toBe('sk-tes••••••cdef')

    const actor = (await bootstrap()).activity[0].actor
    expect(actor).toBe('agent:ask window')

    const stored = await env.DB.prepare('SELECT test_state, test_detail FROM secrets').first<{
      test_state: string
      test_detail: string
    }>()
    expect(stored).toEqual({ test_state: 'works', test_detail: 'The service accepted it (200).' })

    const rows = await env.DB.prepare('SELECT preview, fingerprint FROM secrets').all()
    expect(JSON.stringify(rows.results)).not.toContain(VALUE)
  })

  it('replaces through the agent door, keeping the fingerprint history', async () => {
    const token = await mint()
    const created = (await (
      await agent(token, '/api/agent/secrets', { method: 'POST', body: JSON.stringify(secret({ details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore' })) })
    ).json()) as ApiSecretResult

    const replaced = await agent(token, `/api/agent/secrets/${created.secret.id}`, {
      method: 'PUT',
      body: JSON.stringify({ value: 'sk-another-value-0000', test: { state: 'works', detail: '200' } }),
    })
    expect(replaced.status).toBe(200)
    const body = (await replaced.json()) as ApiSecretResult
    expect(body.secret.fingerprint).not.toBe(created.secret.fingerprint)
    expect(body.secret.test.state).toBe('works')
    expect((await bootstrap()).activity[0].actor).toBe('agent:ask window')
  })

  it('does not believe a state or a detail it was not told about', async () => {
    const token = await mint()
    const response = await agent(token, '/api/agent/secrets', {
      method: 'POST',
      body: JSON.stringify(
        secret({
          name: 'SUSPECT_KEY',
          details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore',
          test: { state: 'perfect', at: 'not a date', detail: 'x'.repeat(400) },
        }),
      ),
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as ApiSecretResult
    expect(body.secret.test.state).toBe('unverified')
    expect(body.secret.test.at).toBeNull()
    expect(body.secret.test.detail).toHaveLength(140)
  })
})

describe('copying a value into another app', () => {
  async function clone(target: string, body: Record<string, unknown> = {}, envs: ('prod' | 'uat' | 'dev')[] = ['prod', 'uat']) {
    const source = (await (
      await write('/api/secrets', 'POST', secret({ envs, provider: 'openai', label: 'OpenAI — API' }))
    ).json()) as ApiSecretResult
    const apps = (await bootstrap()).apps
    const app = apps.find((entry) => entry.slug === target)!
    const response = await write(`/api/secrets/${source.secret.id}/clone`, 'POST', {
      appId: app.id,
      label: 'OpenAI — web',
      ...body,
    })
    return { source, response }
  }

  it('duplicates the store secret for each environment and keeps the value unread', async () => {
    const { source, response } = await clone('shop-web')
    expect(response.status).toBe(201)
    const text = await response.text()
    expect(text).not.toContain(VALUE)
    const body = JSON.parse(text) as ApiSecretResult

    expect(body.secret.name).toBe('TEST_KEY')
    expect(body.secret.appSlug).toBe('shop-web')
    expect(body.secret.label).toBe('OpenAI — web')
    expect(body.secret.provider).toBe('openai')
    expect(body.secret.clonedFrom).toBe('Shop API/TEST_KEY')
    expect(body.secret.fingerprint).toBe(source.secret.fingerprint)
    expect(body.secret.preview).toBe(source.secret.preview)
    expect(body.secret.test.state).toBe('unverified')
    expect(body.secret.envs.map((entry) => entry.env)).toEqual(['prod', 'uat'])
    expect(body.secret.envs.every((entry) => entry.binding === 'TEST_KEY' && entry.storeName)).toBe(true)

    // One store secret per app and environment: the source's two, the copy's two, and no shared pointer.
    expect(await count('SELECT COUNT(*) AS n FROM mock_store')).toBe(4)
    const names = await env.DB.prepare('SELECT name FROM mock_store ORDER BY name').all<{ name: string }>()
    expect(new Set(names.results.map((row) => row.name)).size).toBe(4)
    const bindings = await env.DB.prepare('SELECT script, name FROM mock_bindings ORDER BY script').all<{
      script: string
      name: string
    }>()
    expect(bindings.results.map((row) => row.script)).toEqual(['shop-api', 'shop-api-uat', 'shop-web', 'shop-web-uat'])
  })

  const copyPlaces = async () => {
    const { keys } = (await (await call('/api/keys')).json()) as { keys: { app: string; places: Record<string, unknown>[] }[] }
    return keys.find((key) => key.app === 'shop-web')!.places
  }

  it('records where the copy lives', async () => {
    const { source } = await clone('shop-web')
    const place = { kind: 'worker', machine: 'cloudflare', fingerprint: source.secret.fingerprint }
    expect(await copyPlaces()).toEqual([
      expect.objectContaining({ ...place, where_at: 'shop-web', env: 'prod' }),
      expect.objectContaining({ ...place, where_at: 'shop-web-uat', env: 'uat' }),
    ])
  })

  it('records no place for an environment the copy missed', async () => {
    const source = (await (await write('/api/secrets', 'POST', secret({ envs: ['prod', 'uat'] }))).json()) as ApiSecretResult
    await env.DB.prepare("UPDATE secret_envs SET state = 'push_failed' WHERE env = 'uat'").run()
    expect((await write(`/api/secrets/${source.secret.id}/clone`, 'POST', { appId: 'app_shop_web' })).status).toBe(201)
    expect((await copyPlaces()).map((place) => place.where_at)).toEqual(['shop-web'])
  })

  it('refuses a name the target app already uses, and a missing app', async () => {
    const first = await clone('shop-web', { name: 'TAKEN_KEY' })
    expect(first.response.status).toBe(201)
    const apps = (await bootstrap()).apps
    const web = apps.find((entry) => entry.slug === 'shop-web')!
    const response = await write(`/api/secrets/${first.source.secret.id}/clone`, 'POST', {
      appId: web.id,
      name: 'TAKEN_KEY',
    })
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('already has a key with this name')
    expect((await write(`/api/secrets/${first.source.secret.id}/clone`, 'POST', { appId: 'nope' })).status).toBe(400)
  })

  it('renames the console label without touching the binding', async () => {
    const created = (await (await write('/api/secrets', 'POST', secret())).json()) as ApiSecretResult
    const response = await write(`/api/secrets/${created.secret.id}`, 'PATCH', {
      label: 'OpenRouter — main API',
      providerRef: 'or-…9f2c',
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as ApiSecretResult
    expect(body.secret.label).toBe('OpenRouter — main API')
    expect(body.secret.providerRef).toBe('or-…9f2c')
    expect(body.secret.name).toBe('TEST_KEY')
    expect(body.secret.envs[0].binding).toBe('TEST_KEY')
  })
})

describe("the app's own check", () => {
  const RECIPE = {
    method: 'GET',
    url: 'https://api.example.com/v1/models',
    headers: { Authorization: 'Bearer {value}' },
    ok_status: [200],
  }

  async function appToken(slug: string): Promise<string> {
    const app = (await bootstrap()).apps.find((entry) => entry.slug === slug)!
    const response = await write('/api/tokens', 'POST', { name: `${slug} check`, appId: app.id })
    expect(response.status).toBe(201)
    return ((await response.json()) as ApiTokenMinted).token
  }

  function door(token: string, path: string, init: RequestInit = {}): Promise<Response> {
    return worker.fetch(
      new Request(BASE + path, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
      }),
      env,
    )
  }

  async function created(envs: ('prod' | 'uat' | 'dev')[] = ['prod', 'uat']): Promise<ApiSecretResult> {
    return (await (
      await write('/api/secrets', 'POST', secret({ envs, testRecipe: RECIPE }))
    ).json()) as ApiSecretResult
  }

  it('stores the recipe without the value and hands it to the app that owns it', async () => {
    const body = await created()
    const saved = (await bootstrap()).secrets[0]
    expect(saved.testRecipe?.method).toBe('GET')
    expect(saved.testRecipe?.url).toBe('https://api.example.com/v1/models')
    expect(saved.testRecipe?.okStatus).toEqual([200])
    expect(JSON.stringify(saved.testRecipe)).not.toContain(VALUE)
    expect(body.secret.testRecipe?.headers.Authorization).toBe('Bearer {value}')

    const probe = await appToken('shop-api')
    const response = await door(probe, '/api/app/recipes')
    expect(response.status).toBe(200)
    const recipes = (await response.json()) as {
      app: { slug: string }
      secrets: { name: string; envs: string[]; recipe: { url: string; headers: Record<string, string> } }[]
    }
    expect(recipes.app.slug).toBe('shop-api')
    expect(recipes.secrets).toHaveLength(1)
    expect(recipes.secrets[0].name).toBe('TEST_KEY')
    expect(recipes.secrets[0].envs.sort()).toEqual(['prod', 'uat'])
    expect(recipes.secrets[0].recipe.headers.Authorization).toContain('{value}')
    expect(JSON.stringify(recipes)).not.toContain(VALUE)
  })

  it('records a verdict per environment, rolls up the worst, and logs who checked', async () => {
    await created()
    const probe = await appToken('shop-api')

    const worked = await door(probe, '/api/app/evidence', {
      method: 'POST',
      body: JSON.stringify({ name: 'TEST_KEY', env: 'prod', state: 'works', detail: 'the service accepted it (200)' }),
    })
    expect(worked.status).toBe(200)

    const refused = await door(probe, '/api/app/evidence', {
      method: 'POST',
      body: JSON.stringify({ name: 'TEST_KEY', env: 'uat', state: 'refused', detail: 'the service answered 401' }),
    })
    expect(refused.status).toBe(200)
    const body = (await refused.json()) as ApiSecretResult
    expect(body.secret.test.state).toBe('refused')
    expect(body.secret.test.detail).toBe('the service answered 401')
    expect(body.secret.envs.find((entry) => entry.env === 'prod')?.test.state).toBe('works')
    expect(body.secret.envs.find((entry) => entry.env === 'uat')?.test.state).toBe('refused')

    const checked = (await bootstrap()).activity.find((entry) => entry.action === 'test')
    expect(checked?.actor).toBe('app:shop-api check')
    expect(checked?.env).toBe('uat')
    expect(checked?.detail).toContain('refused')
    expect(JSON.stringify(body)).not.toContain(VALUE)
  })

  it('refuses a verdict about another app, and a name it does not hold', async () => {
    await created()
    const other = await appToken('shop-web')
    const foreign = await door(other, '/api/app/evidence', {
      method: 'POST',
      body: JSON.stringify({ name: 'TEST_KEY', env: 'prod', state: 'works', detail: 'x' }),
    })
    expect(foreign.status).toBe(400)
    expect(await foreign.text()).toContain('no secret')

    const probe = await appToken('shop-api')
    const missing = await door(probe, '/api/app/evidence', {
      method: 'POST',
      body: JSON.stringify({ name: 'NOT_A_KEY', env: 'prod', state: 'works', detail: 'x' }),
    })
    expect(missing.status).toBe(400)
  })

  it('keeps the two token kinds apart', async () => {
    await created()
    const probe = await appToken('shop-api')
    expect((await door(probe, '/api/agent/apps')).status).toBe(401)

    const agentToken = ((await (await write('/api/tokens', 'POST', { name: 'the ask window' })).json()) as ApiTokenMinted).token
    expect((await door(agentToken, '/api/app/recipes')).status).toBe(401)
    expect((await door(agentToken, '/api/app/evidence', { method: 'POST', body: '{}' })).status).toBe(401)

    const tokens = (await bootstrap()).tokens
    expect(tokens.find((entry) => entry.name === 'shop-api check')?.appName).toBe('Shop API')
    expect(tokens.find((entry) => entry.name === 'the ask window')?.appId).toBeNull()
  })

  it('copies the recipe with a clone, so the new app can check its own copy', async () => {
    const source = await created(['prod'])
    const web = (await bootstrap()).apps.find((entry) => entry.slug === 'shop-web')!
    const response = await write(`/api/secrets/${source.secret.id}/clone`, 'POST', { appId: web.id })
    expect(response.status).toBe(201)
    const copy = (await response.json()) as ApiSecretResult
    expect(copy.secret.testRecipe?.url).toBe((await bootstrap()).secrets[0].testRecipe?.url)
    expect(copy.secret.testRecipe).not.toBeNull()
  })
})

describe('more than 100 Cloudflare keys', () => {
  // D1 takes at most 100 bound values in one query.
  async function hold(total: number) {
    const at = '2026-12-01T00:00:00Z'
    const recipe = JSON.stringify({ method: 'GET', url: 'https://api.example.com/v1', headers: { Authorization: 'Bearer {value}' } })
    await env.DB.batch(
      Array.from({ length: total }, (_, n) => [
        env.DB.prepare(
          "INSERT INTO secrets (id, app_id, name, preview, fingerprint, length, state, created_at, updated_at, test_recipe) VALUES (?, 'app_shop_api', ?, 'x', 'deadbeef', 20, 'in_cloudflare', ?, ?, ?)",
        ).bind(`s${n}`, `KEY_${n}`, at, at, recipe),
        env.DB.prepare("INSERT INTO secret_envs (secret_id, env, state) VALUES (?, 'prod', 'in_cloudflare')").bind(`s${n}`),
      ]).flat(),
    )
  }

  it('loads them all on the console', async () => {
    await hold(101)
    const response = await call('/api/bootstrap')
    expect(response.status).toBe(200)
    const { secrets } = (await response.json()) as ApiBootstrap
    expect(secrets).toHaveLength(101)
    expect(secrets.every((entry) => entry.envs.length === 1)).toBe(true)
  })

  it("hands an app all of its own recipes", async () => {
    await hold(101)
    const minted = (await (await write('/api/tokens', 'POST', { name: 'check', appId: 'app_shop_api' })).json()) as ApiTokenMinted
    const response = await call('/api/app/recipes', { headers: { authorization: `Bearer ${minted.token}` } })
    expect(response.status).toBe(200)
    const { secrets } = (await response.json()) as { secrets: { envs: string[] }[] }
    expect(secrets).toHaveLength(101)
    expect(secrets.every((entry) => entry.envs.length === 1)).toBe(true)
  })
})

describe('the routes themselves', () => {
  it('answers an unknown endpoint and a bad body without a stack trace', async () => {
    expect((await call('/api/nope')).status).toBe(404)
    const badJson = await call('/api/secrets', {
      method: 'POST',
      headers: HEADERS,
      body: 'not json',
    })
    expect(badJson.status).toBe(400)
    expect(await badJson.text()).toContain('not JSON')
  })

  it('prefers the mock store whenever a token or the store id is missing, or the mock is asked for', async () => {
    const { valueLayer, usingMock } = await import('../worker/index')
    expect(usingMock(env)).toBe(true)
    expect(valueLayer(env)).toBeTruthy()
    const withStore = new Proxy(env, {
      get: (target, key) =>
        key === 'CF_ACCOUNT_ID'
          ? 'acct'
          : key === 'CF_API_TOKEN'
            ? 'token'
            : key === 'CF_STORE_ID'
              ? 'store'
              : key === 'CF_MOCK'
                ? '0'
                : Reflect.get(target, key),
    }) as typeof env
    expect(usingMock(withStore)).toBe(false)
    expect(valueLayer(withStore)).not.toBe(valueLayer(env))
  })

  it('reports a refused write per environment and calls the secret failed', async () => {
    const { deliver, stateOf } = await import('../worker/index')
    const failing = {
      write: async (script: string, _binding: string, secretName: string) => {
        if (script.endsWith('-uat')) throw new Error('Cloudflare refused the write')
        return { secretId: 'secret-1', secretName }
      },
      listed: async () => false,
      duplicate: async () => ({ secretId: 'copy', secretName: 'copy' }),
      remove: async () => undefined,
    }
    const delivered = await deliver(
      failing,
      { worker: 'shop-api', name: 'Shop API', slug: 'shop-api' },
      'X_KEY',
      'value',
      ['prod', 'uat'],
    )
    expect(delivered.results).toEqual([
      { env: 'prod', ok: false, detail: 'shop-api does not show the key yet.' },
      { env: 'uat', ok: false, detail: 'Cloudflare refused the write' },
    ])
    expect(stateOf(delivered.results)).toBe('push_failed')
    expect(stateOf([{ env: 'prod', ok: true, detail: null }])).toBe('in_cloudflare')
  })
})

describe('what the project pastes, and a binding listed late', () => {
  it('shows a Worker secret its secrets_store_secrets entry, per environment, with the store and store-secret name', async () => {
    const created = (await (await write('/api/secrets', 'POST', secret({ envs: ['prod', 'uat'] }))).json()) as ApiSecretResult
    const [prod, uat] = created.secret.envs
    expect(prod.paste).toBe(
      '{ "binding": "TEST_KEY", "store_id": "store_test", "secret_name": "SHOP_API__TEST_KEY__PROD" }',
    )
    expect(uat.paste).toContain('"secret_name": "SHOP_API__TEST_KEY__UAT"')
    const again = await bootstrap()
    expect(again.secrets[0].envs[0].paste).toBe(prod.paste)
    // With no store id there is nothing to paste: no entry that names some other store.
    const bare = new Proxy(env, { get: (t, key) => (key === 'CF_STORE_ID' ? undefined : Reflect.get(t, key)) }) as typeof env
    const none = (await (await worker.fetch(new Request(`${BASE}/api/bootstrap`), bare)).json()) as ApiBootstrap
    expect(none.secrets[0].envs[0].paste).toBeNull()
  })

  it('reads the binding list a second time before it says push_failed, and a second miss still fails', async () => {
    const { deliver, stateOf } = await import('../worker/index')
    const reads: number[] = []
    const late = {
      write: async (_s: string, _b: string, secretName: string) => ({ secretId: 'id', secretName }),
      listed: async () => reads.push(1) > 1,
      duplicate: async () => ({ secretId: 'c', secretName: 'c' }),
      remove: async () => undefined,
    }
    const app = { worker: 'shop-api', name: 'Shop API', slug: 'shop-api' }
    const first = await deliver(late, app, 'X_KEY', 'v', ['prod'])
    expect(reads.length).toBe(2)
    expect(stateOf(first.results)).toBe('in_cloudflare')

    reads.length = 0
    const never = { ...late, listed: async () => (reads.push(1), false) }
    const second = await deliver(never, app, 'X_KEY', 'v', ['prod'])
    expect(reads.length).toBe(2)
    expect(stateOf(second.results)).toBe('push_failed')
  })
})
