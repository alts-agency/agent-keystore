import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import { secretsStore, CloudflareError } from '../worker/cloudflare'
import type { ApiSecretResult } from '../shared/types'

// What the record says after a push that did not land, and a store secret left behind by one.
const BASE = 'http://keystore.test'
const OLD = 'sk-old-value-1234567890'
const NEW = 'sk-new-value-0987654321-longer'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const STORE_NAME = 'SHOP_API__TEST_KEY__PROD'

beforeAll(() => {
  listing.waitMs = 0
})

const send = (path: string, method: string, body?: unknown) =>
  worker.fetch(new Request(BASE + path, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) }), env)

const create = async (over: Record<string, unknown> = {}) =>
  (await (await send('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'TEST_KEY', envs: ['prod'], value: OLD, ...over })).json()) as ApiSecretResult

const replace = async (id: string, over: Record<string, unknown> = {}) => {
  const response = await send('/api/secrets/' + id, 'PUT', { value: NEW, ...over })
  expect(response.status).toBe(200)
  return (await response.json()) as ApiSecretResult
}

const one = <T = Record<string, unknown>>(sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values).first<T>()
const record = (id: string) =>
  one('SELECT preview, fingerprint, length, previous_fingerprint, pushed_at, replaced_at, test_state, test_at, test_detail, test_recipe FROM secrets WHERE id = ?', id)
const envRow = (id: string, name = 'prod') =>
  one('SELECT state, pushed_at, binding, store_secret_id, store_secret_name, test_state, test_at FROM secret_envs WHERE secret_id = ? AND env = ?', id, name)
const stateOfSecret = async (id: string) => (await one<{ state: string }>('SELECT state FROM secrets WHERE id = ?', id))!.state
const storeRows = async () => (await env.DB.prepare('SELECT id, name FROM mock_store ORDER BY name').all<{ id: string; name: string }>()).results
const places = async () => (await env.DB.prepare('SELECT env, fingerprint FROM places ORDER BY env').all()).results

async function noValueAnywhere(...replies: unknown[]) {
  let all = JSON.stringify(replies)
  for (const table of ['apps', 'secrets', 'secret_envs', 'pushes', 'requests', 'places', 'failures', 'mock_store', 'mock_bindings']) {
    all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
  }
  expect(all).not.toContain(OLD)
  expect(all).not.toContain(NEW)
}

/** A trigger stands in for a refused account call, so the push fails at the step named. */
async function refusing<T>(when: string, run: () => Promise<T>): Promise<T> {
  await env.DB.exec(`CREATE TRIGGER refuse BEFORE ${when} BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;`)
  try {
    return await run()
  } finally {
    await env.DB.exec('DROP TRIGGER refuse')
  }
}
const VALUE_WRITE = 'UPDATE ON mock_store'
const BINDING = 'INSERT ON mock_bindings'

const works = { state: 'works', at: '2026-12-01T00:00:00Z', detail: 'old value accepted' }
const refused = { state: 'refused', at: '2026-12-02T00:00:00Z', detail: 'new value refused' }
const recipe = { url: 'https://api.example.com/me', headers: { Authorization: 'Bearer {value}' } }

describe('a replace no environment took', () => {
  it('keeps the old record, verdict and recipe, and marks the push failed', async () => {
    const { secret } = await create({ test: works, testRecipe: recipe })
    const before = await record(secret.id)
    const envBefore = await envRow(secret.id)
    const placesBefore = await places()
    const body = await refusing(VALUE_WRITE, () => replace(secret.id, { test: refused, testRecipe: null }))
    expect(body.results.map((r) => r.ok)).toEqual([false])
    expect(await record(secret.id)).toEqual(before)
    expect(await stateOfSecret(secret.id)).toBe('push_failed')
    expect(await envRow(secret.id)).toEqual({ ...envBefore, state: 'push_failed' })
    expect(await places()).toEqual(placesBefore)
    expect(body.secret.fingerprint).toBe(secret.fingerprint)
    await noValueAnywhere(body)
  })

  it('shows the failure on the Keys page', async () => {
    const { secret } = await create()
    const keys = async () => ((await (await send('/api/keys', 'GET')).json()) as { keys: { pushFailed: boolean }[] }).keys
    expect((await keys())[0].pushFailed).toBe(false)
    await refusing(VALUE_WRITE, () => replace(secret.id))
    expect((await keys())[0].pushFailed).toBe(true)
  })

  it('moves the record on when a bound Worker already reads the new value, and still calls the push failed', async () => {
    const { secret } = await create()
    const body = await refusing(BINDING, () => replace(secret.id))
    expect(body.secret.fingerprint).not.toBe(secret.fingerprint)
    expect(body.secret.state).toBe('push_failed')
    expect((await envRow(secret.id))!.binding).toBe('TEST_KEY')
    expect(await places()).toEqual([{ env: 'prod', fingerprint: body.secret.fingerprint }])
    await noValueAnywhere(body)
  })

  it('moves the places both environments hold when only the binding call failed for one: no copy differs', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'] })
    const body = await refusing(`${BINDING} WHEN NEW.script = 'shop-api-dev'`, () => replace(secret.id))
    expect(Object.fromEntries(body.results.map((r) => [r.env, r.ok]))).toEqual({ prod: true, dev: false })
    expect((await places()).map((p) => p.fingerprint)).toEqual([body.secret.fingerprint, body.secret.fingerprint])
  })

  // The write returned and the list never showed it: the value counts as taken, but no new place is claimed.
  it('claims no new place for a binding Cloudflare never listed', async () => {
    await env.DB.exec("CREATE TRIGGER unlisted AFTER INSERT ON mock_bindings BEGIN DELETE FROM mock_bindings; END;")
    try {
      const { secret, results } = await create()
      expect(results[0].ok).toBe(false)
      expect(await places()).toEqual([])
      const body = await replace(secret.id)
      expect(body.secret.fingerprint).not.toBe(secret.fingerprint)
      expect(await places()).toEqual([])
      await noValueAnywhere(body)
    } finally {
      await env.DB.exec('DROP TRIGGER unlisted')
    }
  })
})

describe('a replace some environments took', () => {
  it('describes the new value, and the environment that missed it keeps its own verdict and date', async () => {
    const { secret } = await create({ envs: ['prod', 'uat'], test: works })
    const uat = await envRow(secret.id, 'uat')
    const body = await refusing(`${VALUE_WRITE} WHEN OLD.name = 'SHOP_API__TEST_KEY__UAT'`, () => replace(secret.id, { test: refused }))
    expect(body.results.map((r) => r.ok)).toEqual([true, false])
    expect(body.secret.fingerprint).not.toBe(secret.fingerprint)
    expect(body.secret.state).toBe('push_failed')
    expect(await record(secret.id)).toMatchObject({ previous_fingerprint: secret.fingerprint, test_state: 'refused' })
    expect(await envRow(secret.id, 'uat')).toEqual({ ...uat, state: 'push_failed' })
    expect(await envRow(secret.id, 'prod')).toMatchObject({ state: 'in_cloudflare', test_state: 'refused' })
    expect(new Set((await places()).map((p) => p.fingerprint)).size).toBe(2)
    await noValueAnywhere(body)
  })
})

describe('a store secret that already exists by its name', () => {
  it('is kept on record when the binding fails on create, and updated by the replace', async () => {
    const { secret } = await refusing(BINDING, () => create())
    expect(secret.state).toBe('push_failed')
    const [made] = await storeRows()
    expect((await envRow(secret.id))!.store_secret_id).toBe(made.id)

    const again = await refusing(BINDING, () => replace(secret.id))
    // No Worker was ever bound to it, so nothing reads the new value: the record stays.
    expect(again.secret.fingerprint).toBe(secret.fingerprint)

    const landed = await replace(secret.id)
    expect(landed.results.map((r) => r.ok)).toEqual([true])
    expect(await storeRows()).toEqual([made])
    await noValueAnywhere(again, landed)
  })

  it('is found by the replace when no id was recorded (the rows of 25 Nov)', async () => {
    const { secret } = await refusing(BINDING, () => create())
    await env.DB.prepare('UPDATE secret_envs SET store_secret_id = NULL, store_secret_name = NULL').run()
    const [made] = await storeRows()
    const landed = await replace(secret.id)
    expect(landed.results.map((r) => r.ok)).toEqual([true])
    expect(await storeRows()).toEqual([made])
    expect((await envRow(secret.id))!.store_secret_id).toBe(made.id)
  })

  const leftBehind = (name: string) =>
    env.DB.prepare("INSERT INTO mock_store (id, name, pushed_at) VALUES ('mst_left', ?, '2026-11-25')").bind(name).run()

  it('is found by the create', async () => {
    await leftBehind(STORE_NAME)
    const { secret, results } = await create()
    expect(results.map((r) => r.ok)).toEqual([true])
    expect(await storeRows()).toEqual([{ id: 'mst_left', name: STORE_NAME }])
    expect((await envRow(secret.id))!.store_secret_id).toBe('mst_left')
  })

  it("is not taken over when another key's record holds it", async () => {
    const other = await create({ name: 'OTHER_KEY' })
    await env.DB.prepare('UPDATE secret_envs SET store_secret_name = ? WHERE secret_id = ?').bind(STORE_NAME, other.secret.id).run()
    await env.DB.prepare('UPDATE mock_store SET name = ?').bind(STORE_NAME).run()
    const { results } = await create()
    expect(results[0]).toMatchObject({ ok: false, detail: expect.stringContaining(STORE_NAME) })
    expect(await storeRows()).toHaveLength(1)
    await noValueAnywhere(results)
  })

  it('is not taken over when the name was cut at 64 characters and could mean another environment', async () => {
    const name = 'A'.repeat(60)
    const cut = ('SHOP_API__' + name).slice(0, 64)
    await leftBehind(cut)
    const { results } = await create({ name })
    expect(results[0]).toMatchObject({ ok: false, detail: expect.stringContaining(cut) })
  })

  it('is not shared by two environments of one push whose cut names are the same', async () => {
    const { results } = await create({ name: 'A'.repeat(60), envs: ['prod', 'dev'] })
    expect(results.map((r) => r.ok)).toEqual([true, false])
  })

  it('is not copied from a failed push: the clone is refused with no row left, and works after a replace', async () => {
    const { secret } = await refusing(BINDING, () => create())
    const clone = () => send('/api/secrets/' + secret.id + '/clone', 'POST', { appId: 'app_shop_web' })
    const counts = () => one("SELECT (SELECT COUNT(*) FROM secrets) AS secrets, (SELECT COUNT(*) FROM pushes) AS pushes")
    const before = await counts()
    const response = await clone()
    expect(response.status).toBe(400)
    const said = await response.text()
    expect(said).toContain('Replace the key')
    expect(await counts()).toEqual(before)
    expect(await storeRows()).toHaveLength(1)
    await replace(secret.id)
    const again = await clone()
    expect(again.status).toBe(201)
    await noValueAnywhere(said, await again.json())
  })

  // "a--b" + C and "a" + B__C make one store name: a name that can be read two ways is never taken over.
  it('is not taken over when the slug or the name could be read as another app and key', async () => {
    await env.DB.prepare(
      "INSERT INTO apps (id, name, slug, worker, repo, created_at) VALUES ('app_dd', 'Two dashes', 'a--b', 'two-dashes', NULL, 'x'), ('app_a', 'A', 'a', 'one-a', NULL, 'x')",
    ).run()
    await leftBehind('A__B__C__PROD')
    for (const over of [{ appId: 'app_dd', name: 'C' }, { appId: 'app_a', name: 'B__C' }]) {
      const body = await create(over)
      expect(body.results[0]).toMatchObject({ ok: false, detail: expect.stringContaining('A__B__C__PROD') })
      await noValueAnywhere(body)
    }
  })
})

describe('a later save of one environment', () => {
  it('does not clear the failure another environment still has', async () => {
    const { secret } = await create({ envs: ['prod', 'dev'] })
    await refusing(`${VALUE_WRITE} WHEN OLD.name = 'SHOP_API__TEST_KEY__DEV'`, () => replace(secret.id))
    const { token } = (await (await send('/api/tokens', 'POST', { name: 'ask' })).json()) as { token: string }
    const save = async (envName: string) => {
      const asked = await worker.fetch(new Request(BASE + '/api/agent/requests', {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'TEST_KEY', app: 'shop-api', env: envName, where: 'cloudflare', why: 'The test key', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore' }),
      }), env)
      const { id } = (await asked.json()) as { id: string }
      const reply = await (await send('/api/requests/' + id + '/save', 'POST', { values: { TEST_KEY: NEW } })).json()
      expect(reply).toMatchObject({ ok: true })
      await noValueAnywhere(reply)
    }
    const seen = async () => ({
      keys: ((await (await send('/api/keys', 'GET')).json()) as { keys: { pushFailed: boolean }[] }).keys[0].pushFailed,
      sheet: ((await (await send('/api/bootstrap', 'GET')).json()) as { secrets: { state: string }[] }).secrets[0].state,
    })
    await save('prod')
    expect(await seen()).toEqual({ keys: true, sheet: 'push_failed' })
    // A row written wrong before this rule: the Keys page still reads the environments.
    await env.DB.prepare("UPDATE secrets SET state = 'in_cloudflare'").run()
    expect((await seen()).keys).toBe(true)
    await save('dev')
    expect(await seen()).toEqual({ keys: false, sheet: 'in_cloudflare' })
  })
})

describe('the Secrets Store layer', () => {
  const credentials = { accountId: 'acct_1', token: 'tok_1', storeId: 'store_1' }
  const root = 'https://api.cloudflare.com/client/v4/accounts/acct_1'
  const secrets = root + '/secrets_store/stores/store_1/secrets'

  function account(settings: { ok: boolean }, pages: { id: string; name: string; status?: string }[][], refusal = 'secret_name_already_exists') {
    const calls: string[] = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push(method + ' ' + url.replace(root, ''))
      const reply = (result: unknown) => new Response(JSON.stringify({ success: true, result }))
      const fail = (status: number, message: string) => new Response(JSON.stringify({ success: false, errors: [{ code: 1, message }] }), { status })
      if (url === secrets && method === 'POST') return fail(409, refusal)
      if (url.startsWith(secrets + '?')) return reply(pages[Number(new URL(url).searchParams.get('page')) - 1] ?? [])
      if (url.startsWith(secrets + '/')) return reply({})
      return settings.ok ? reply({ bindings: [] }) : fail(404, 'This Worker does not exist')
    }
    return { fetchImpl, calls }
  }

  const filler = Array.from({ length: 100 }, (_, i) => ({ id: 'f' + i, name: 'SHOP_API__K__PROD_' + i }))
  const pages = [filler, [{ id: 'gone', name: 'SHOP_API__K__PROD', status: 'deleted' }, { id: 'sid', name: 'SHOP_API__K__PROD', status: 'active' }]]

  it('looks the secret up by its exact name, over every page, and updates it', async () => {
    const { fetchImpl, calls } = account({ ok: true }, pages)
    const place = await secretsStore(credentials, fetchImpl).write('shop-api', 'K', 'SHOP_API__K__PROD', 'v-1', undefined, async () => true)
    expect(place).toEqual({ secretId: 'sid', secretName: 'SHOP_API__K__PROD' })
    expect(calls).toContain('PATCH /secrets_store/stores/store_1/secrets/sid')
    expect(calls.filter((c) => c.startsWith('GET /secrets_store')).length).toBe(2)
  })

  it('does not depend on how Cloudflare words the refusal, and passes it on when no secret has the name', async () => {
    const reworded = account({ ok: true }, pages, 'name is taken')
    expect(await secretsStore(credentials, reworded.fetchImpl).write('shop-api', 'K', 'SHOP_API__K__PROD', 'v-1', undefined, async () => true)).toMatchObject({ secretId: 'sid' })
    const other = account({ ok: true }, [[]], 'the value is too long')
    await expect(secretsStore(credentials, other.fetchImpl).write('shop-api', 'K', 'SHOP_API__K__PROD', 'v-1')).rejects.toThrow('the value is too long')
  })

  it('says so in a sentence, and writes nothing, when it may not take the secret over', async () => {
    const { fetchImpl, calls } = account({ ok: true }, pages)
    await expect(secretsStore(credentials, fetchImpl).write('shop-api', 'K', 'SHOP_API__K__PROD', 'v-1')).rejects.toThrow(/already has an entry called SHOP_API__K__PROD/)
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false)
  })

  it('names where the value went when the binding fails after the store took it', async () => {
    const { fetchImpl } = account({ ok: false }, pages)
    const error = await secretsStore(credentials, fetchImpl)
      .write('shop-api', 'K', 'SHOP_API__K__PROD', 'v-1', { secretId: 'sid', secretName: 'SHOP_API__K__PROD' })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CloudflareError)
    expect((error as CloudflareError).stored).toEqual({ secretId: 'sid', secretName: 'SHOP_API__K__PROD' })
  })
})
