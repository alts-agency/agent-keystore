import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiTokenMinted } from '../shared/types'

// The names-only search, and what a laptop adds to a file key's facts (its length and its check recipe).
const BASE = 'http://keystore.test'
const VALUE = 'sk-search-1234567890abcdef'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const PRINT = 'abcd1234'

beforeAll(() => {
  listing.waitMs = 0
})

const console_ = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = HEADERS) =>
  worker.fetch(new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)

async function mint(body: Record<string, unknown> = { name: 'ask' }): Promise<string> {
  return ((await (await console_('/api/tokens', 'POST', body)).json()) as ApiTokenMinted).token
}

const agent = (token: string, path: string, method = 'GET', body?: unknown) =>
  console_(path, method, body, { authorization: 'Bearer ' + token, 'content-type': 'application/json' })

const place = (over: Record<string, unknown> = {}) => ({
  kind: 'file', where_at: 'C:\\Users\\anna\\keys\\dev\\openai-key.local', machine: 'laptop', env: 'dev', fingerprint: PRINT, ...over,
})

const FORMED = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const facts = (over: Record<string, unknown> = {}) => ({
  app: 'tools', key: 'openai-key', env: 'dev', details: FORMED, places: [place()], ...over,
})

const recipe = { method: 'GET', url: 'https://api.openai.com/v1/models', headers: { Authorization: 'Bearer {value}' }, ok_status: [200] }

async function seed(): Promise<string> {
  const token = await mint()
  expect((await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'STRIPE_KEY', envs: ['prod'], value: VALUE, details: 'Payments' })).status).toBe(201)
  expect((await agent(token, '/api/agent/keys/facts', 'POST', facts({ length: 26, testRecipe: recipe }))).status).toBe(201)
  return token
}

type Listed = { keys: Array<Record<string, any>> }
const search = async (token: string, q = '') => (await (await agent(token, '/api/agent/keys' + q)).json()) as Listed

describe('the names-only key search', () => {
  it('refuses without an agent token: nothing, a dead token, an app token, an Access sign-in', async () => {
    await seed()
    const appToken = await mint({ name: 'probe', appId: 'app_shop_api' })
    expect((await console_('/api/agent/keys', 'GET', undefined, {})).status).toBe(401)
    expect((await agent('ks_' + '0'.repeat(48), '/api/agent/keys')).status).toBe(401)
    expect((await agent(appToken, '/api/agent/keys')).status).toBe(401)
    const access = { cookie: 'CF_Authorization=x', 'cf-access-jwt-assertion': 'x', 'cf-access-authenticated-user-email': 'owner@example.com' }
    expect((await console_('/api/agent/keys', 'GET', undefined, access)).status).toBe(401)
  })

  it('names every key with its app and places, and never a value, a short form, a length or a fingerprint', async () => {
    const token = await seed()
    const response = await agent(token, '/api/agent/keys')
    expect(response.status).toBe(200)
    const text = await response.text()
    for (const hidden of [VALUE, PRINT, 'sk-sea', 'cdef', 'fingerprint', 'preview', 'length', 'recipe', 'api.openai.com']) {
      expect(text).not.toContain(hidden)
    }
    const { keys } = JSON.parse(text) as Listed
    expect(keys.map((key) => key.name).sort()).toEqual(['STRIPE_KEY', 'openai-key'])
    const file = keys.find((key) => key.name === 'openai-key')!
    expect(file).toEqual({
      name: 'openai-key', app: 'tools', provider: null, envs: ['dev'], what: FORMED,
      places: [{ kind: 'file', machine: 'laptop', where_at: place().where_at, env: 'dev' }],
    })
    const cloud = keys.find((key) => key.name === 'STRIPE_KEY')!
    expect(cloud.envs).toEqual(['prod'])
    expect(cloud.places[0]).toMatchObject({ machine: 'cloudflare', env: 'prod' })
    await agent(token, '/api/agent/keys/facts', 'POST', facts({ provider: 'openai' }))
    expect((await search(token, '?q=openai-key')).keys[0].provider).toBe('openai')
  })

  it('narrows by words: every word must be in the name, the app, what it is or a place', async () => {
    const token = await seed()
    const names = async (q: string) => (await search(token, '?q=' + encodeURIComponent(q))).keys.map((key) => key.name)
    expect(await names('OPENAI')).toEqual(['openai-key'])
    expect(await names('smoke tools')).toEqual(['openai-key'])
    expect(await names('payments')).toEqual(['STRIPE_KEY'])
    expect(await names('laptop')).toEqual(['openai-key'])
    expect(await names('openai payments')).toEqual([])
    expect(await names("' OR 1=1 --")).toEqual([])
  })

  it('says what the daily look found of a Cloudflare place, and has no such field on a file', async () => {
    const token = await seed()
    for (const found of ['there', 'gone', null]) {
      // On the file's place too: only the machine decides.
      await env.DB.prepare('UPDATE places SET on_cloudflare = ?').bind(found).run()
      const text = await (await agent(token, '/api/agent/keys')).text()
      const { keys } = JSON.parse(text) as Listed
      const placesOf = (name: string) => keys.find((key) => key.name === name)!.places
      expect(placesOf('STRIPE_KEY')).toEqual([{ kind: 'worker', machine: 'cloudflare', where_at: 'shop-api', env: 'prod', on_cloudflare: found }])
      expect(placesOf('openai-key')).toEqual([{ kind: 'file', machine: 'laptop', where_at: place().where_at, env: 'dev' }])
      for (const hidden of [VALUE, PRINT, 'sk-sea', 'cdef', 'fingerprint', 'preview', 'length']) expect(text).not.toContain(hidden)
    }
    await env.DB.prepare("UPDATE places SET on_cloudflare = 'gone'").run()
    for (const q of ['gone', 'on_cloudflare']) expect((await search(token, '?q=' + q)).keys).toEqual([])
  })

  it('leaves a deleted key out', async () => {
    const token = await seed()
    await env.DB.prepare("UPDATE secrets SET deleted_at = '2026-12-01T00:00:00Z' WHERE name = 'openai-key'").run()
    expect((await search(token)).keys.map((key) => key.name)).toEqual(['STRIPE_KEY'])
  })
})

describe("a file key's length and check recipe", () => {
  const row = () => env.DB.prepare("SELECT length, fingerprint, test_recipe FROM secrets WHERE name = 'openai-key'").first<{ length: number; fingerprint: string; test_recipe: string | null }>()

  it('keeps both from a facts report, and a later report without them keeps them', async () => {
    const token = await seed()
    await agent(token, '/api/agent/keys/facts', 'POST', facts())
    const kept = await row()
    expect(kept).toMatchObject({ length: 26, fingerprint: PRINT })
    expect(JSON.parse(kept!.test_recipe!)).toMatchObject({ url: recipe.url, okStatus: [200] })
  })

  it('drops an old test verdict when a report without one brings a different value', async () => {
    const token = await mint()
    const verdict = () => env.DB.prepare("SELECT test_state, test_at FROM secrets WHERE name = 'openai-key'").first()
    await agent(token, '/api/agent/keys/facts', 'POST', facts({ test: { state: 'works', at: '2026-12-01T00:00:00Z' } }))
    await agent(token, '/api/agent/keys/facts', 'POST', facts())
    expect(await verdict()).toEqual({ test_state: 'works', test_at: '2026-12-01T00:00:00.000Z' })
    await agent(token, '/api/agent/keys/facts', 'POST', facts({ places: [place({ fingerprint: '99999999' })] }))
    expect(await verdict()).toEqual({ test_state: 'unverified', test_at: null })
  })

  it("keeps the verdict when the other env's file of the same key is reported: that copy never changed", async () => {
    const token = await mint()
    const verdict = () => env.DB.prepare("SELECT test_state FROM secrets WHERE name = 'openai-key'").first()
    const prod = place({ where_at: 'C:\\Users\\anna\\keys\\prod\\openai-key.local', env: 'prod', fingerprint: '11111111' })
    await agent(token, '/api/agent/keys/facts', 'POST', facts({ env: 'prod', places: [prod], test: { state: 'works' } }))
    await agent(token, '/api/agent/keys/facts', 'POST', facts())
    expect(await verdict()).toEqual({ test_state: 'works' })
  })

  it('lists an app made for a file key among the apps, so a later report finds it', async () => {
    const token = await seed()
    const { apps } = (await (await agent(token, '/api/agent/apps')).json()) as { apps: { slug: string }[] }
    expect(apps.map((app) => app.slug)).toContain('tools')
  })

  it('drops the verdict when a new value shows up at a copy not recorded before', async () => {
    const token = await mint()
    const verdict = () => env.DB.prepare("SELECT test_state, test_at FROM secrets WHERE name = 'openai-key'").first()
    await agent(token, '/api/agent/keys/facts', 'POST', facts({ test: { state: 'works' } }))
    await agent(token, '/api/agent/keys/facts', 'POST', facts({ places: [place({ machine: 'desktop', fingerprint: '99999999' })] }))
    expect(await verdict()).toEqual({ test_state: 'unverified', test_at: null })
  })

  it('keeps only a check that goes over https and says where the value goes', async () => {
    const token = await mint()
    for (const testRecipe of [{ url: 'http://x.invalid/?v={value}' }, { url: 'https://x.invalid', headers: { Authorization: 'Bearer abc' } }]) {
      expect((await agent(token, '/api/agent/keys/facts', 'POST', facts({ testRecipe }))).status).toBe(400)
    }
    for (const testRecipe of [{ url: 'https://x.invalid/{value}' }, { url: 'https://x.invalid', body: 'k={value}', method: 'POST' }]) {
      expect((await agent(token, '/api/agent/keys/facts', 'POST', facts({ testRecipe }))).status).toBe(201)
    }
  })

  it('does not serve a stored check that goes in the clear', async () => {
    const token = await seed()
    await env.DB.prepare("UPDATE secrets SET test_recipe = ? WHERE name = 'openai-key'").bind(JSON.stringify({ url: 'http://x.invalid/{value}' })).run()
    const made = (await (await agent(token, '/api/agent/requests', 'POST', { why: 'The smoke test key', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore', key: 'openai-key', app: 'tools', env: 'dev', where: 'file' })).json()) as { id: string }
    expect(((await (await agent(token, '/api/agent/requests/' + made.id)).json()) as { testRecipe: unknown }).testRecipe).toBeNull()
  })

  it("serves a file request only a file key's check, never a Cloudflare secret's of the same name", async () => {
    const token = await seed()
    const made = (await (await agent(token, '/api/agent/requests', 'POST', { why: 'The smoke test key', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore', key: 'openai-key', app: 'tools', env: 'dev', where: 'file' })).json()) as { id: string }
    await env.DB.prepare("UPDATE secrets SET where_kind = 'cloudflare' WHERE name = 'openai-key'").run()
    expect(((await (await agent(token, '/api/agent/requests/' + made.id)).json()) as { testRecipe: unknown }).testRecipe).toBeNull()
  })

  it('does not count an env whose Cloudflare copy was deleted', async () => {
    const token = await seed()
    await env.DB.prepare("INSERT INTO secret_envs (secret_id, env, state) SELECT id, 'prod', 'deleted' FROM secrets WHERE name = 'openai-key'").run()
    expect((await search(token, '?q=openai')).keys[0].envs).toEqual(['dev'])
  })

  const fileAsk = async (token: string, key = 'openai-key', envName = 'dev') =>
    ((await (await agent(token, '/api/agent/requests', 'POST', { why: 'The smoke test key', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore', key, app: 'tools', env: envName, where: 'file' })).json()) as { id: string }).id
  const asked = async (token: string, id: string) =>
    (await (await agent(token, '/api/agent/requests/' + id)).json()) as { state: string; result: unknown }
  const saving = (token: string, id: string) => agent(token, '/api/agent/requests/' + id + '/progress', 'POST', { done: 2, steps: ['Checking', 'Storing'] })
  const saved = (request: string, over: Record<string, unknown> = {}) => facts({ request, length: 26, test: { state: 'works' }, ...over })

  it('ends a file request as saved when the facts of its save arrive and its result never did', async () => {
    const token = await seed()
    const id = await fileAsk(token)
    await saving(token, id)
    expect((await agent(token, '/api/agent/keys/facts', 'POST', saved(id))).status).toBe(201)
    expect(await asked(token, id)).toMatchObject({ state: 'saved', result: { length: 26, fingerprint: PRINT, tested: 'works' } })
  })

  it('ends it too when no progress post arrived either, and says no test when none gave a verdict', async () => {
    const token = await seed()
    const id = await fileAsk(token)
    await agent(token, '/api/agent/keys/facts', 'POST', saved(id, { test: { state: 'no_answer' } }))
    expect(await asked(token, id)).toMatchObject({ state: 'saved', result: { tested: 'no test' } })
  })

  it('leaves a request alone unless the facts name it, match its key and env, and say what was saved', async () => {
    const token = await seed()
    const id = await fileAsk(token)
    await saving(token, id)
    const prod = place({ env: 'prod' })
    for (const report of [
      facts({ length: 26 }),                                          // a register post names no request
      saved(id, { key: 'other-key' }),
      saved(id, { env: 'prod', places: [prod] }),
      saved(id, { app: 'shop-api' }),
      saved(id, { length: undefined }),
      saved(id, { places: [] }),
      saved('rq_unknown'),
    ]) {
      expect((await agent(token, '/api/agent/keys/facts', 'POST', report)).status).toBe(201)
      expect((await asked(token, id)).state).toBe('saving')
    }
  })

  it('never ends a Cloudflare request: no value reached Cloudflare through a file report', async () => {
    const token = await mint()
    const made = await agent(token, '/api/agent/requests', 'POST', { why: 'The smoke test key', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore', key: 'NEW_KEY', app: 'shop-api', env: 'dev', where: 'cloudflare' })
    expect(made.status).toBe(201)
    const { id } = (await made.json()) as { id: string }
    expect((await agent(token, '/api/agent/keys/facts', 'POST', saved(id, { app: 'shop-api', key: 'NEW_KEY' }))).status).toBe(201)
    expect((await asked(token, id)).state).toBe('waiting')
  })

  it('does not bring back a request that was cancelled', async () => {
    const token = await seed()
    const id = await fileAsk(token)
    expect((await console_('/api/requests/' + id + '/cancel', 'POST', {})).status).toBe(200)
    await agent(token, '/api/agent/keys/facts', 'POST', saved(id))
    expect((await asked(token, id)).state).toBe('cancelled')
  })

  it('refuses a length that is not a whole number and a recipe that is not a safe call', async () => {
    const token = await mint()
    for (const bad of [{ length: -1 }, { length: 1.5 }, { length: '26' }, { testRecipe: { url: 'file:///x' } }]) {
      expect((await agent(token, '/api/agent/keys/facts', 'POST', facts(bad))).status).toBe(400)
    }
    expect(await row()).toBeNull()
  })

  it('serves the recipe with a file request for that key, and null when there is none', async () => {
    const token = await seed()
    const ask = async (key: string) => {
      const made = (await (await agent(token, '/api/agent/requests', 'POST', { why: 'The smoke test key', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore', key, app: 'tools', env: 'dev', where: 'file' })).json()) as { id: string }
      return (await (await agent(token, '/api/agent/requests/' + made.id)).json()) as { testRecipe: unknown }
    }
    expect((await ask('openai-key')).testRecipe).toMatchObject({ url: recipe.url, headers: recipe.headers })
    expect((await ask('other-key')).testRecipe).toBeNull()
  })

  it("does not hand a file key's recipe to the app's own Worker, which holds no binding for it", async () => {
    const token = await mint()
    await agent(token, '/api/agent/keys/facts', 'POST', facts({ app: 'shop-api', testRecipe: recipe }))
    const appToken = await mint({ name: 'probe', appId: 'app_shop_api' })
    const body = (await (await agent(appToken, '/api/app/recipes')).json()) as { secrets: unknown[] }
    expect(body.secrets).toEqual([])
  })
})
