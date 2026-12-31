import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import { secretsStore } from '../worker/cloudflare'
import type { ApiSecretResult } from '../shared/types'

// Saves and copies keep the right record.
const BASE = 'http://keystore.test'
const OLD = 'sk-old-value-1234567890'
const NEW = 'sk-new-value-0987654321-longer'
const HEADERS = { 'content-type': 'application/json', origin: BASE }

beforeAll(() => {
  listing.waitMs = 0
})
afterEach(() => {
  vi.restoreAllMocks()
})

const send = (path: string, method: string, body?: unknown, headers: Record<string, string> = HEADERS) =>
  worker.fetch(new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
const make = (over: Record<string, unknown> = {}) =>
  send('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'TEST_KEY', envs: ['prod'], value: OLD, ...over })
const create = async (over: Record<string, unknown> = {}) => (await (await make(over)).json()) as ApiSecretResult
const copy = async (id: string, over: Record<string, unknown> = {}) => {
  const response = await send(`/api/secrets/${id}/clone`, 'POST', { appId: 'app_shop_web', ...over })
  expect(response.status).toBe(201)
  return (await response.json()) as ApiSecretResult
}

const all = async (sql: string, ...values: unknown[]) => (await env.DB.prepare(sql).bind(...values).all()).results
const places = (id: string) => all('SELECT where_at, env, fingerprint FROM places WHERE secret_id = ? ORDER BY where_at', id)
const activity = (id: string) => all('SELECT env, action, state, detail FROM pushes WHERE secret_id = ? ORDER BY env DESC', id)
const keys = async () => ((await (await send('/api/keys', 'GET')).json()) as { keys: { id: string; differs: boolean; envs: string[] }[] }).keys

/** A trigger stands in for a refused account call, so the push fails at the step named. */
async function refusing<T>(when: string, run: () => Promise<T>): Promise<T> {
  await env.DB.exec(`CREATE TRIGGER refuse BEFORE ${when} BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;`)
  try {
    return await run()
  } finally {
    await env.DB.exec('DROP TRIGGER refuse')
  }
}

/** A new value for dev alone, the way a key request saves it. */
async function saveDev(value: string): Promise<void> {
  const { token } = (await (await send('/api/tokens', 'POST', { name: 'ask' })).json()) as { token: string }
  const asked = await send(
    '/api/agent/requests',
    'POST',
    { key: 'TEST_KEY', app: 'shop-api', env: 'dev', where: 'cloudflare', why: 'The test key', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore' },
    { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
  )
  const { id } = (await asked.json()) as { id: string }
  expect(await (await send(`/api/requests/${id}/save`, 'POST', { values: { TEST_KEY: value } })).json()).toMatchObject({ ok: true })
}

/** The database with a step slipped in around the first batch (the one that records the key), or a statement that fails. */
function hooked(on: { before?: () => Promise<unknown>; after?: () => Promise<unknown>; fails?: RegExp }): typeof env {
  let first = true
  const DB = new Proxy(env.DB, {
    get(db, key) {
      if (key === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          const mine = first
          first = false
          if (mine) await on.before?.()
          const done = await db.batch(statements)
          if (mine) await on.after?.()
          return done
        }
      }
      if (key === 'prepare' && on.fails) {
        return (sql: string) =>
          on.fails!.test(sql) ? { bind: () => ({ run: () => Promise.reject(new Error('D1_ERROR: storage was reset')) }) } : db.prepare(sql)
      }
      const value = Reflect.get(db, key)
      return typeof value === 'function' ? value.bind(db) : value
    },
  })
  return { ...env, DB }
}
const via = (on: typeof env, path: string, method: string, body: unknown) =>
  worker.fetch(new Request(BASE + path, { method, headers: HEADERS, body: JSON.stringify(body) }), on)
const newKey = { appId: 'app_shop_api', name: 'TEST_KEY', envs: ['prod'], value: OLD }
const replaceWithNew = (id: string) => send(`/api/secrets/${id}`, 'PUT', { value: NEW })

describe('two creates of one name at once', () => {
  const pushes = () => vi.spyOn(console, 'log').mockImplementation(() => {})
  const count = (log: ReturnType<typeof pushes>) => log.mock.calls.filter(([line]) => String(line).includes('"event":"push"')).length

  it('send one value to Cloudflare and refuse the other with a sentence', async () => {
    const log = pushes()
    const both = await Promise.all([make(), make({ value: NEW })])
    expect(both.map((r) => r.status).sort()).toEqual([201, 400])
    const said = await both.find((r) => r.status === 400)!.text()
    expect(said).toContain('being saved')
    expect(said).not.toContain(OLD)
    expect(said).not.toContain(NEW)
    expect(count(log)).toBe(1)
  })

  it('does not let a create take over the store secret a copy is making', async () => {
    const { secret } = await create()
    let late: Response | undefined
    // The create arrives after the copy duplicated the store secret and before it recorded it.
    const on = hooked({ before: async () => (late = await make({ appId: 'app_shop_web', value: NEW })) })
    const log = pushes()
    const request = new Request(`${BASE}/api/secrets/${secret.id}/clone`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ appId: 'app_shop_web' }) })
    expect((await worker.fetch(request, on)).status).toBe(201)
    expect(late!.status).toBe(400)
    expect(await late!.text()).toContain('being saved')
    expect(count(log)).toBe(0)
  })

  it('does not block a retry after a create that failed', async () => {
    const failed = await refusing('INSERT ON secrets', () => make())
    expect(failed.status).toBe(500)
    expect((await make()).status).toBe(201)
  })

  it('refuses while a claim is fresh, before any value is sent, and takes over one a stopped Worker left', async () => {
    const claim = (at: string) =>
      env.DB.prepare("INSERT OR REPLACE INTO name_claims (app_id, name, at) VALUES ('app_shop_api', 'TEST_KEY', ?)").bind(at).run()
    await claim(new Date().toISOString())
    expect((await make()).status).toBe(400)
    expect(await all('SELECT id FROM mock_store')).toEqual([])
    await claim(new Date(Date.now() - 6 * 60_000).toISOString())
    expect((await make()).status).toBe(201)
    expect(await all('SELECT * FROM name_claims')).toEqual([])
  })
})

describe('a copy where one environment failed', () => {
  it('records what each environment holds', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'] })
    const body = await refusing("INSERT ON mock_bindings WHEN NEW.script = 'shop-web-dev'", () => copy(secret.id))
    const id = body.secret.id
    expect(Object.fromEntries(body.results.map((r) => [r.env, r.ok]))).toEqual({ prod: true, dev: false })
    expect(await all('SELECT state, fingerprint, cloned_from, pushed_at IS NOT NULL AS pushed FROM secrets WHERE id = ?', id)).toEqual([
      { state: 'push_failed', fingerprint: secret.fingerprint, cloned_from: 'Shop API/TEST_KEY', pushed: 1 },
    ])
    expect(await all('SELECT env, state, binding, store_secret_name, pushed_at IS NOT NULL AS pushed FROM secret_envs WHERE secret_id = ? ORDER BY env DESC', id)).toEqual([
      { env: 'prod', state: 'in_cloudflare', binding: 'TEST_KEY', store_secret_name: 'SHOP_WEB__TEST_KEY__PROD', pushed: 1 },
      { env: 'dev', state: 'push_failed', binding: null, store_secret_name: null, pushed: 0 },
    ])
    expect(await places(id)).toEqual([{ where_at: 'shop-web', env: 'prod', fingerprint: secret.fingerprint }])
    expect(await activity(id)).toEqual([
      { env: 'prod', action: 'create', state: 'ok', detail: `fingerprint ${secret.fingerprint}` },
      { env: 'dev', action: 'create', state: 'failed', detail: expect.stringContaining('This Worker does not exist') },
    ])
  })
})

describe('the fingerprint of a copy', () => {
  it('is the one the source holds in that environment', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'] })
    await saveDev(NEW)
    const [dev, prod] = [(await places(secret.id))[1], (await places(secret.id))[0]].map((p) => p.fingerprint)
    expect(dev).not.toBe(prod)
    const body = await copy(secret.id)
    expect(await places(body.secret.id)).toEqual([
      { where_at: 'shop-web', env: 'prod', fingerprint: prod },
      { where_at: 'shop-web-dev', env: 'dev', fingerprint: dev },
    ])
    expect((await activity(body.secret.id)).map((a) => a.detail)).toEqual([`fingerprint ${prod}`, `fingerprint ${dev}`])
  })

  it('is none where the source has no place on record', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'] })
    await env.DB.prepare("DELETE FROM places WHERE where_at = 'shop-api-dev'").run()
    const body = await copy(secret.id)
    expect(await places(body.secret.id)).toEqual([
      { where_at: 'shop-web', env: 'prod', fingerprint: secret.fingerprint },
      { where_at: 'shop-web-dev', env: 'dev', fingerprint: null },
    ])
    expect((await activity(body.secret.id))[1].detail).toBe('copied from Shop API')
  })
})

describe('testing is its own environment in places', () => {
  it('lets uat and dev hold different keys without calling one odd', async () => {
    const { secret } = await create({ envs: ['uat', 'dev'] })
    expect((await places(secret.id)).map((p) => p.env)).toEqual(['dev', 'uat'])
    await saveDev(NEW)
    expect((await keys())[0]).toMatchObject({ differs: false, envs: ['dev'] })
  })

  it('moves the uat place with a value that took hold unconfirmed', async () => {
    const { secret } = await create({ envs: ['uat'] })
    const body = await refusing('INSERT ON mock_bindings', async () =>
      (await (await send(`/api/secrets/${secret.id}`, 'PUT', { value: NEW })).json()) as ApiSecretResult,
    )
    expect(await places(secret.id)).toEqual([{ where_at: 'shop-api-uat', env: 'uat', fingerprint: body.secret.fingerprint }])
    expect(body.secret.fingerprint).not.toBe(secret.fingerprint)
  })
})

describe('a Pages delete that fails for one environment', () => {
  it('keeps that environment a place', async () => {
    await env.DB.prepare(
      "INSERT INTO apps (id, name, slug, kind, worker, repo, created_at) VALUES ('app_site', 'Site', 'site', 'pages', 'site', NULL, 'x')",
    ).run()
    const { secret } = await create({ appId: 'app_site', envs: ['prod', 'dev'] })
    const response = await refusing("DELETE ON mock_bindings WHEN OLD.script = 'site (preview)'", () =>
      send(`/api/secrets/${secret.id}`, 'DELETE', { confirm: 'TEST_KEY' }),
    )
    expect(await response.json()).toMatchObject({ deleted: false })
    expect((await places(secret.id)).map((p) => p.env)).toEqual(['dev'])
  })
})

describe('a claim that cannot be released', () => {
  const noRelease = () => hooked({ fails: /^DELETE FROM name_claims/ })
  let logged: string[] = []
  const spy = () => {
    logged = []
    for (const kind of ['log', 'error'] as const) vi.spyOn(console, kind).mockImplementation((...said) => void logged.push(said.join(' ')))
  }
  const states = () => all('SELECT state FROM secrets')

  it('does not turn a saved key into an error, and says so in the log without the key', async () => {
    spy()
    const response = await via(noRelease(), '/api/secrets', 'POST', newKey)
    expect(await states()).toEqual([{ state: 'in_cloudflare' }])
    expect(response.status).toBe(201)
    const line = logged.find((one) => one.includes('claim-release'))!
    expect(line).toBeDefined()
    expect(line).not.toContain(OLD)
    expect(line).not.toContain('TEST_KEY')
  })

  it('nor its request into a failed one', async () => {
    spy()
    const { token } = (await (await send('/api/tokens', 'POST', { name: 'a' })).json()) as { token: string }
    const asked = await send(
      '/api/agent/requests',
      'POST',
      { key: 'TEST_KEY', app: 'shop-api', env: 'prod', where: 'cloudflare', why: 'x', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore' },
      { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    )
    const { id } = (await asked.json()) as { id: string }
    const answer = await (await via(noRelease(), `/api/requests/${id}/save`, 'POST', { values: { TEST_KEY: OLD } })).json()
    expect(await states()).toEqual([{ state: 'in_cloudflare' }])
    expect(answer).toMatchObject({ ok: true })
  })

  it('nor hides the sentence of a refusal', async () => {
    spy()
    await create()
    expect((await via(noRelease(), '/api/secrets', 'POST', newKey)).status).toBe(400)
  })
})

describe('a replace beside a create or a copy', () => {
  const newest = async (id: string) => (await all('SELECT fingerprint FROM secrets WHERE id = ?', id))[0].fingerprint
  const prints = async (id: string) => (await places(id)).map((p) => p.fingerprint)

  it('during the copy: the copy keeps the fingerprint of the value it was made from', async () => {
    const { secret } = await create()
    const on = hooked({ before: () => replaceWithNew(secret.id) })
    const body = (await (await via(on, `/api/secrets/${secret.id}/clone`, 'POST', { appId: 'app_shop_web' })).json()) as ApiSecretResult
    expect(await prints(body.secret.id)).toEqual([secret.fingerprint])
  })

  it('right after the key row of a create: the place keeps the newer fingerprint', async () => {
    let id = ''
    const on = hooked({
      after: async () => {
        id = String((await all('SELECT id FROM secrets'))[0].id)
        await replaceWithNew(id)
      },
    })
    await via(on, '/api/secrets', 'POST', newKey)
    expect(await prints(id)).toEqual([await newest(id)])
  })

  it('right after the key row of a copy: the same', async () => {
    const { secret } = await create()
    let id = ''
    const on = hooked({
      after: async () => {
        id = String((await all("SELECT id FROM secrets WHERE app_id = 'app_shop_web'"))[0].id)
        await replaceWithNew(id)
      },
    })
    await via(on, `/api/secrets/${secret.id}/clone`, 'POST', { appId: 'app_shop_web' })
    expect(await prints(id)).toEqual([await newest(id)])
  })
})

describe('a second delete of a Worker key', () => {
  const place = { secretId: 'sid', secretName: 'SHOP_API__K__PROD' }
  /** `list`: what the name lookup answers; 'down' fails it, null answers success with no result. */
  const account = (status: number, list: { id: string; name: string }[] | 'down' | null) =>
    secretsStore({ accountId: 'a', token: 't', storeId: 's' }, async (url, init) => {
      const reply = (result: unknown) => new Response(JSON.stringify({ success: true, result }))
      const fail = (code: number) => new Response(JSON.stringify({ success: false, errors: [{ code, message: 'no' }] }), { status: code })
      if (init?.method === 'DELETE') return fail(status)
      if (url.includes('/secrets?')) return list === 'down' ? fail(500) : reply(list)
      return reply({ bindings: [] })
    })
  const remove = (status: number, list: { id: string; name: string }[] | 'down' | null) => account(status, list).remove('shop-api', 'K', place)

  it('finishes when Cloudflare no longer has the secret', async () => {
    await expect(remove(404, [])).resolves.toBeUndefined()
  })

  it('does not count any other failure as deleted', async () => {
    const held = [{ id: 'sid', name: 'SHOP_API__K__PROD' }]
    await expect(remove(403, held)).rejects.toThrow('no')
    await expect(remove(404, held)).rejects.toThrow('no')
    await expect(remove(404, 'down')).rejects.toThrow('no')
  })

  it('does not ask the list about a delete Cloudflare could not serve or would not allow', async () => {
    for (const status of [500, 401, 403, 429]) await expect(remove(status, [])).rejects.toThrow('no')
  })

  it('takes a list answer with no result as proof of nothing', async () => {
    await expect(remove(404, null)).rejects.toThrow('no')
  })
})

describe('an environment that failed', () => {
  const works = { state: 'works', at: '2026-12-01T00:00:00Z', detail: 'accepted' }
  const verdicts = (id: string) => all('SELECT env, test_state, test_at, test_detail FROM secret_envs WHERE secret_id = ? ORDER BY env DESC', id)
  const kept = expect.objectContaining({ env: 'prod', test_state: 'works' })
  const none = { env: 'dev', test_state: null, test_at: null, test_detail: null }

  it('stores no test verdict, on a create', async () => {
    const { secret } = await refusing("INSERT ON mock_bindings WHEN NEW.script = 'shop-api-dev'", () => create({ envs: ['prod', 'dev'], test: works }))
    expect(await verdicts(secret.id)).toEqual([kept, none])
  })

  it('stores no test verdict, on a copy', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'], test: works })
    const body = await refusing("INSERT ON mock_bindings WHEN NEW.script = 'shop-web-dev'", () => copy(secret.id))
    expect(await verdicts(body.secret.id)).toEqual([kept, none])
  })
})

describe('a value in force that Cloudflare lists late', () => {
  const works = { state: 'works', at: '2026-12-01T00:00:00Z', detail: 'accepted' }
  const unlisted = async <T>(run: () => Promise<T>): Promise<T> => {
    await env.DB.exec('CREATE TRIGGER unlisted AFTER INSERT ON mock_bindings BEGIN DELETE FROM mock_bindings; END;')
    try {
      return await run()
    } finally {
      await env.DB.exec('DROP TRIGGER unlisted')
    }
  }
  const verdict = (id: string) => all('SELECT state, test_state FROM secret_envs WHERE secret_id = ?', id)

  it('keeps its verdict on a create', async () => {
    const { secret } = await unlisted(() => create({ test: works }))
    expect(await verdict(secret.id)).toEqual([{ state: 'push_failed', test_state: 'works' }])
  })

  it('keeps its verdict on a copy', async () => {
    const { secret } = await create({ test: works })
    const body = await unlisted(() => copy(secret.id))
    expect(await verdict(body.secret.id)).toEqual([{ state: 'push_failed', test_state: 'works' }])
  })
})

describe('the key row of a partial copy', () => {
  const row = async (id: string) => (await all('SELECT preview, length, fingerprint, test_state FROM secrets WHERE id = ?', id))[0]

  it('describes a key the copy holds when it holds none of the newest', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'], test: { state: 'works', at: '2026-12-01T00:00:00Z' } })
    await saveDev(NEW)
    const prod = (await places(secret.id))[0].fingerprint
    const body = await copy(secret.id, { envs: ['prod'] })
    expect(await row(body.secret.id)).toEqual({ preview: '••••••', length: 0, fingerprint: prod, test_state: null })
  })

  it('stays the source newest when the copy holds it', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'] })
    await saveDev(NEW)
    const source = await row(secret.id)
    const body = await copy(secret.id, { envs: ['dev'] })
    expect(await row(body.secret.id)).toMatchObject({ preview: source.preview, length: source.length, fingerprint: source.fingerprint })
  })
})
