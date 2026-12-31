import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import worker, { listing, type Env } from '../worker/index'
import alertText from '../src/components/ui/alert/AlertDescription.vue?raw'
import popUp from '../src/components/ui/sonner/Sonner.vue?raw'
import steps from '../src/components/ReplaceSteps.vue?raw'
import unusedKeys from '../src/components/UnusedKeys.vue?raw'

// A live Keystore without one of its Cloudflare settings: it refuses every write to Cloudflare, names the setting and
// records nothing. Through the real Worker, signed in as production is; every name and value is made up.
const BASE = 'http://keystore.test'
const TEAM = 'https://unconnected.cloudflareaccess.com'
const OLD = 'sk-made-up-OLD-VALUE-123456'
const VALUE = 'sk-made-up-NEW-VALUE-654321'
const DETAILS = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const SETTINGS = { CF_ACCOUNT_ID: 'a', CF_API_TOKEN: 'made-up-cloudflare-token', CF_STORE_ID: 's' }
const TABLES = ['apps', 'secrets', 'secret_envs', 'places', 'pushes', 'requests', 'name_claims', 'mock_store', 'mock_bindings', 'failures']
const NOTHING = { CF_ACCOUNT_ID: undefined, CF_API_TOKEN: undefined, CF_STORE_ID: undefined }

const on = (over: Record<string, unknown>) => ({ ...env, ...over }) as unknown as Env
const production = (over: Record<string, unknown> = {}) =>
  on({ ENVIRONMENT: 'production', CF_MOCK: undefined, POLICY_AUD: 'aud', TEAM_DOMAIN: TEAM, ...SETTINGS, ...over })
const without = (...names: string[]) => production(Object.fromEntries(names.map((name) => [name, undefined])))

const pair = await generateKeyPair('RS256')
const jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k', alg: 'RS256', use: 'sig' }] }
const signed = await new SignJWT({ email: 'owner@example.com' })
  .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(TEAM).setAudience('aud').setExpirationTime('1h').sign(pair.privateKey)

let said: string[]
let sent: string[]
let token = ''

beforeEach(async () => {
  listing.waitMs = 0
  said = []
  sent = []
  for (const level of ['log', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => void said.push(line.join(' ')))
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith(TEAM)) return Response.json(jwks)
    sent.push(url)
    throw new Error('no answer made up')
  })
  token = (await call(env, '/api/tokens', 'POST', { name: 'ask' })).body.token
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function call(at: Env, path: string, method = 'GET', body?: unknown, agent = false, ctx?: ExecutionContext) {
  const who: Record<string, string> = agent ? { authorization: 'Bearer ' + token } : { origin: BASE, 'cf-access-jwt-assertion': signed }
  const response = await worker.fetch(
    new Request(BASE + path, { method, headers: { 'content-type': 'application/json', ...who }, body: body === undefined ? undefined : JSON.stringify(body) }), at, ctx)
  const text = await response.text()
  said.push(text)
  return { status: response.status, body: JSON.parse(text) as any }
}
async function kept() {
  const found: Record<string, unknown> = {}
  for (const name of TABLES) found[name] = (await env.DB.prepare('SELECT * FROM ' + name).all()).results
  return found
}

const newKey = (over: Record<string, unknown> = {}) => ({ appId: 'app_shop_api', name: 'NEW_KEY', value: VALUE, envs: ['prod'], details: DETAILS, ...over })
async function saved(name = 'OLD_KEY', appId = 'app_shop_api') {
  const made = await call(env, '/api/secrets', 'POST', newKey({ name, value: OLD, appId }))
  expect(made.body.results[0].ok).toBe(true)
  return made.body.secret.id as string
}
async function ask(key = 'ASKED_KEY') {
  const made = await call(env, '/api/agent/requests', 'POST', { app: 'shop-api', key, env: 'prod', where: 'cloudflare', why: 'It is needed.', details: DETAILS }, true)
  expect(made.status).toBe(201)
  return made.body.id as string
}

describe('a live Keystore without one of its Cloudflare settings', () => {
  it.each([
    [['CF_ACCOUNT_ID'], 'its setting CF_ACCOUNT_ID is missing.'],
    [['CF_API_TOKEN'], 'its setting CF_API_TOKEN is missing.'],
    [['CF_STORE_ID'], 'its setting CF_STORE_ID is missing.'],
    [Object.keys(SETTINGS), 'its settings CF_ACCOUNT_ID, CF_API_TOKEN and CF_STORE_ID are missing.'],
  ])('refuses every write to Cloudflare without %j and records nothing', async (names, end) => {
    const bare = without(...names)
    await env.DB.prepare("INSERT INTO apps (id, name, slug, kind, worker, created_at) VALUES ('app_site', 'Site', 'site', 'pages', 'site', '2026-11-15T00:00:00Z')").run()
    const id = await saved()
    const page = await saved('PAGE_KEY', 'app_site')
    const asked = await ask()
    const again = await ask('OLD_KEY')
    const group = (await call(env, `/api/keys/${page}/replace`, 'POST')).body.id as string
    const row = (await env.DB.prepare('SELECT id FROM requests WHERE group_id = ?').bind(group).first<{ id: string }>())!.id
    await call(env, '/api/agent/apps', 'GET', undefined, true)
    const before = await kept()
    const tries: [string, string, unknown, boolean?][] = [
      ['/api/secrets', 'POST', newKey()],
      ['/api/secrets', 'POST', newKey({ appId: 'app_site' })],
      ['/api/agent/secrets', 'POST', newKey(), true],
      [`/api/secrets/${id}`, 'PUT', { value: VALUE }],
      [`/api/secrets/${page}`, 'PUT', { value: VALUE }],
      [`/api/agent/secrets/${id}`, 'PUT', { value: VALUE }, true],
      [`/api/secrets/${id}/clone`, 'POST', { appId: 'app_shop_web' }],
      [`/api/secrets/${id}`, 'DELETE', { confirm: 'OLD_KEY' }],
      [`/api/secrets/${page}`, 'DELETE', { confirm: 'PAGE_KEY' }],
      [`/api/requests/${asked}/save`, 'POST', { values: { ASKED_KEY: VALUE } }],
      [`/api/requests/${again}/save`, 'POST', { values: { OLD_KEY: VALUE } }],
      [`/api/requests/${row}/save`, 'POST', { values: { PAGE_KEY: VALUE } }],
    ]
    for (const [path, method, body, agent] of tries) {
      const answer = await call(bare, path, method, body, agent)
      expect(answer, `${method} ${path}`).toEqual({ status: 400, body: { error: `Keystore is not connected to Cloudflare and saves nothing: ${end}` } })
      expect(await kept(), `${method} ${path}`).toEqual(before)
    }
    expect(sent).toEqual([])
    expect(said.join('\n') + JSON.stringify(before)).not.toContain(VALUE)
  })

  it('refuses at the agent door too when ENVIRONMENT is not set', async () => {
    const before = await kept()
    const answer = await call(on({ ENVIRONMENT: undefined, CF_MOCK: undefined, ...NOTHING }), '/api/agent/secrets', 'POST', newKey(), true)
    expect(answer.status).toBe(400)
    expect({ ...(await kept()) }).toEqual(before)
  })

  it('saves the refused ask once the setting is there', async () => {
    const id = await ask()
    expect((await call(without('CF_API_TOKEN'), `/api/requests/${id}/save`, 'POST', { values: { ASKED_KEY: VALUE } })).status).toBe(400)
    const listed = await call(without('CF_API_TOKEN'), '/api/requests')
    expect(listed.body.requests).toMatchObject([{ id, state: 'waiting', error: null }])
    let bound: unknown[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith(TEAM)) return Response.json(jwks)
      const good = (result: unknown) => Response.json({ success: true, result })
      if (url.includes('/secrets_store/')) return good([{ id: 'store-secret', name: 'SHOP_API__ASKED_KEY__PROD' }])
      if (init.method === 'PATCH') bound = [{ type: 'secrets_store_secret', name: 'ASKED_KEY', store_id: 's', secret_name: 'SHOP_API__ASKED_KEY__PROD' }]
      return good({ bindings: bound })
    })
    const done = await call(production(), `/api/requests/${id}/save`, 'POST', { values: { ASKED_KEY: VALUE } })
    expect(done.body).toMatchObject({ ok: true, request: { state: 'saved' } })
    expect((await kept()).mock_store).toEqual([])
  })

  it('opens the console, which says that nothing can be saved', async () => {
    await saved()
    const bare = without('CF_API_TOKEN')
    expect((await call(bare, '/api/bootstrap')).body).toMatchObject({ mock: true, unconnected: true, secrets: [{ name: 'OLD_KEY' }] })
    expect((await call(bare, '/api/keys')).body.keys).toHaveLength(1)
    expect((await call(production(), '/api/bootstrap')).body).toMatchObject({ mock: false, unconnected: false })
  })

  it('does not look for keys in the stand-in, or a lost token would call every key gone', async () => {
    await saved()
    await env.DB.prepare('DELETE FROM mock_bindings').run()
    const ctx = createExecutionContext()
    const before = await kept()
    expect((await call(without('CF_API_TOKEN'), '/api/agent/keys/tests', 'POST', { tests: [] }, true, ctx)).status).toBe(200)
    await waitOnExecutionContext(ctx)
    expect(await kept()).toEqual(before)
  })
})

describe('the stand-in', () => {
  it.each([
    ['development with none of the settings', on({ CF_MOCK: undefined, ...NOTHING })],
    ['production with CF_MOCK=1 and none of the settings', production({ CF_MOCK: '1', ...NOTHING })],
    ['production with CF_MOCK=1 and all of them', production({ CF_MOCK: '1' })],
  ])('takes a save in %s', async (_name, at) => {
    const made = await call(at, '/api/secrets', 'POST', newKey())
    expect(made.status).toBe(201)
    expect(made.body.secret.state).toBe('in_cloudflare')
    expect((await kept()).mock_store).toHaveLength(1)
    expect((await call(at, '/api/bootstrap')).body).toMatchObject({ mock: true, unconnected: false })
    expect(sent).toEqual([])
  })
})

it('breaks a refusal without a lone last word, wherever the console shows one', () => {
  expect(alertText).toMatch(/cn\('[^']*\btext-balance\b/)
  expect(popUp).toContain('[&_[data-title]]:text-balance')
  for (const [part, shown, times] of [[steps, /v-if="p\.error" class/, 2], [unusedKeys, /v-if="unused\.fault\(/, 1]] as const) {
    const lines = part.split('\n').filter((line) => shown.test(line))
    expect(lines).toHaveLength(times)
    for (const line of lines) expect(line).toMatch(/class="[^"]*\btext-balance\b/)
  }
})
