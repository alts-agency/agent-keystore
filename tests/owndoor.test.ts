import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test'
import worker, { listing, type Env } from '../worker/index'
import { isOwn } from '../shared/own'

// The Worker of a computer's own Keystore: no sign-in, so it asks itself who may call it, and it writes nothing to Cloudflare.
// The Node part before it is in owncomputer.test.ts. Every name and value is made up.
const BASE = 'http://localhost:5173'
const VALUE = 'sk-made-up-NEW-VALUE-654321'
const DETAILS = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const REFUSED = 'only Keystore itself, at its own address on this computer, is answered'
const TABLES = ['apps', 'secrets', 'secret_envs', 'places', 'pushes', 'requests', 'name_claims', 'mock_store', 'mock_bindings', 'failures']

const on = (over: Record<string, unknown> = {}) => ({ ...env, ENVIRONMENT: 'computer', ...over }) as unknown as Env
const bare = { CF_MOCK: undefined, CF_STORE_ID: undefined, DESKTOP_KEYS: undefined }

let said: string[]
beforeEach(() => {
  listing.waitMs = 0
  said = []
  for (const level of ['log', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => void said.push(line.join(' ')))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function call(at: Env, path: string, method = 'GET', headers: Record<string, string> = {}, body?: unknown, base = BASE, ctx?: ExecutionContext) {
  const response = await worker.fetch(
    new Request(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), at, ctx)
  const text = await response.text()
  said.push(text)
  return { status: response.status, allowed: response.headers.get('access-control-allow-origin'), body: JSON.parse(text) as any }
}
async function kept() {
  const found: Record<string, unknown> = {}
  for (const name of TABLES) found[name] = (await env.DB.prepare('SELECT * FROM ' + name).all()).results
  return found
}

describe('who a computer\'s own Keystore answers', () => {
  it('leaves the sign-in at Cloudflare and its Workers to its Node part: a hosted Keystore has none', async () => {
    for (const path of ['/api/cloudflare/sign-in', '/api/cloudflare']) {
      for (const method of ['GET', 'POST']) expect((await call(env as unknown as Env, path, method)).status, `${method} ${path}`).toBe(404)
    }
  })

  it.each([[BASE], ['http://127.0.0.1:5173']])('answers its own page and a program at %s', async (base) => {
    for (const headers of [{}, { origin: base, 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }] as Record<string, string>[]) {
      const answer = await call(on(bare), '/api/bootstrap', 'GET', headers, undefined, base)
      expect(answer).toMatchObject({ status: 200, body: { me: { email: 'you@localhost' }, environment: 'computer', mock: false, unconnected: false } })
    }
    expect((await call(on(bare), '/api/tokens', 'POST', { origin: base }, { name: 'mine' }, base)).status).toBe(201)
  })

  it.each([
    ['a name that leads here', {}, 'http://evil.example:5173'],
    ['the hosted console', {}, 'https://keystore.example.com'],
    ['a page of another site', { origin: 'http://evil.example' }, BASE],
    ['a page of another port', { origin: 'http://localhost:3000' }, BASE],
    ['the other name of this computer', { origin: 'http://127.0.0.1:5173' }, BASE],
    ['a page without an address', { origin: 'null' }, BASE],
    ['a call from another site', { 'sec-fetch-site': 'cross-site' }, BASE],
    ['a call from another port', { 'sec-fetch-site': 'same-site' }, BASE],
    ['a link to an answer', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, BASE],
  ] as [string, Record<string, string>, string][])('refuses %s at every door', async (_name, headers, base) => {
    const { token } = (await call(env as unknown as Env, '/api/tokens', 'POST', {}, { name: 'ask' })).body
    const before = await kept()
    for (const [path, extra] of [['/api/bootstrap', {}], ['/api/secrets', {}], ['/api/agent/whoami', {}], ['/api/agent/whoami', { authorization: 'Bearer ' + token }], ['/api/app/whoami', {}], ['/api/none', {}]] as const) {
      for (const method of ['GET', 'POST']) {
        const answer = await call(on(), path, method, { ...headers, ...extra }, method === 'POST' ? {} : undefined, base)
        expect(answer, `${method} ${path}`).toEqual({ status: 403, allowed: null, body: { error: REFUSED } })
      }
    }
    expect(await kept()).toEqual(before)
  })

  it('opens as a page from a link elsewhere, but not in a frame', () => {
    const from = (path: string, dest: string, port?: number, base = BASE) => {
      const headers: Record<string, string> = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': dest }
      return isOwn(new URL(base + path), (name) => headers[name], port)
    }
    expect([from('/', 'document'), from('/keys/a', 'document', 5173)]).toEqual([true, true])
    expect([from('/', 'iframe'), from('/api/bootstrap', 'document'), from('/', 'document', 5174), from('/', 'document', 80, 'http://localhost')]).toEqual([false, false, false, true])
  })

  it('wants no token at the agent door, and one at the app door', async () => {
    for (const headers of [{}, { authorization: 'Bearer ks_unknown' }] as Record<string, string>[]) {
      expect(await call(on(bare), '/api/agent/whoami', 'GET', headers)).toMatchObject({ status: 200, body: { actor: 'agent:this computer', mock: false } })
    }
    expect((await call(on(), '/api/app/whoami')).status).toBe(401)
  })

  it('takes no ask for a key on Cloudflare', async () => {
    const asked = { app: 'shop-api', key: 'ASKED_KEY', env: 'prod', where: 'cloudflare', why: 'It is needed.', details: DETAILS }
    const before = await kept()
    expect(await call(on(bare), '/api/agent/requests', 'POST', {}, asked)).toMatchObject({ status: 400, body: { error: 'this Keystore keeps keys on this computer: ask with where "file"' } })
    expect(await kept()).toEqual(before)
  })

  it.each(['production', 'development', undefined])('still wants a token to ask when ENVIRONMENT is %j', async (ENVIRONMENT) => {
    const asked = { app: 'newsletter', key: 'resend', env: 'prod', where: 'file', why: 'It is needed.', details: DETAILS }
    expect((await call(on({ ENVIRONMENT }), '/api/agent/requests', 'POST', {}, asked)).status).toBe(401)
  })

  it.each([undefined, '', 'Computer', 'computer ', 'production'])('lets nobody in without a sign-in when ENVIRONMENT is %j', async (ENVIRONMENT) => {
    for (const base of [BASE, 'https://keystore.example.com']) {
      expect((await call(on({ ENVIRONMENT, POLICY_AUD: undefined, TEAM_DOMAIN: undefined }), '/api/bootstrap', 'GET', {}, undefined, base)).status).toBe(401)
    }
  })
})

describe('a write to Cloudflare from a computer\'s own Keystore', () => {
  it.each([
    ['nothing else set', bare],
    ['the stand-in asked for', { CF_MOCK: '1' }],
    ['an account set', { CF_MOCK: undefined, CF_ACCOUNT_ID: 'a', CF_API_TOKEN: 'made-up-cloudflare-token', CF_STORE_ID: 's' }],
  ])('is refused in one sentence and leaves nothing, with %s', async (_name, over) => {
    const sent: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      sent.push(String(input))
      throw new Error('no answer made up')
    })
    // A list that has a key and an ask already, made with the stand-in.
    const dev = env as unknown as Env
    const { token } = (await call(dev, '/api/tokens', 'POST', {}, { name: 'ask' })).body
    const agent = { authorization: 'Bearer ' + token }
    const newKey = { appId: 'app_shop_api', name: 'NEW_KEY', value: VALUE, envs: ['prod'], details: DETAILS }
    const { id } = (await call(dev, '/api/secrets', 'POST', {}, { ...newKey, name: 'OLD_KEY', value: 'sk-made-up-OLD-VALUE-123456' })).body.secret
    const asked = (await call(dev, '/api/agent/requests', 'POST', agent, { app: 'shop-api', key: 'ASKED_KEY', env: 'prod', where: 'cloudflare', why: 'It is needed.', details: DETAILS })).body.id
    const before = await kept()
    const tries: [string, string, unknown, Record<string, string>?][] = [
      ['/api/secrets', 'POST', newKey],
      ['/api/agent/secrets', 'POST', newKey, agent],
      [`/api/secrets/${id}`, 'PUT', { value: VALUE }],
      [`/api/agent/secrets/${id}`, 'PUT', { value: VALUE }, agent],
      [`/api/secrets/${id}/clone`, 'POST', { appId: 'app_shop_web' }],
      [`/api/secrets/${id}`, 'DELETE', { confirm: 'OLD_KEY' }],
      [`/api/requests/${asked}/save`, 'POST', { values: { ASKED_KEY: VALUE } }],
    ]
    for (const [path, method, body, headers] of tries) {
      const answer = await call(on(over), path, method, headers ?? { origin: BASE }, body)
      expect(answer, `${method} ${path}`).toMatchObject({ status: 400, body: { error: 'This Keystore keeps keys in files on this computer.' } })
      expect(await kept(), `${method} ${path}`).toEqual(before)
    }
    expect((await call(on(over), '/api/bootstrap')).body).toMatchObject({ mock: false, unconnected: false })
    // The daily look on Cloudflare does not begin either, and is no failure.
    const ctx = createExecutionContext()
    expect((await call(on(over), '/api/agent/keys/tests', 'POST', agent, { tests: [] }, BASE, ctx)).status).toBe(200)
    await waitOnExecutionContext(ctx)
    expect(await kept()).toEqual(before)
    expect(sent).toEqual([])
    expect(said.join('\n') + JSON.stringify(before)).not.toContain(VALUE)
  })
})

describe('the keys folder that the Node part names', () => {
  const FOLDER = '/home/é x/Keys'
  const named = (folder: string) => ({ 'x-keystore-keys': encodeURIComponent(folder) })
  const agent = async () => ({ authorization: 'Bearer ' + (await call(env as unknown as Env, '/api/tokens', 'POST', {}, { name: 'ask' })).body.token })
  /** A key with one file at this path. */
  async function filed(where_at: string, machine = 'this computer') {
    const places = [{ kind: 'file', where_at, machine, env: 'prod', fingerprint: 'aaaaaaaa' }]
    return (await call(env as unknown as Env, '/api/agent/keys/facts', 'POST', await agent(), { app: 'newsletter', key: 'resend', env: 'prod', details: DETAILS, length: 20, places })).body.id as string
  }
  const ask = { kind: 'replace', app: 'newsletter', key: 'resend', why: 'It expires.' }

  it.each([
    [FOLDER, `${FOLDER}/prod/resend.local`, true],
    [FOLDER, '/home/é x/keys/prod/resend.local', false],
    [FOLDER, '/home/other/keys/prod/resend.local', false],
    [FOLDER, `${FOLDER}/dev/resend.local`, false],
    ['C:\\Users\\Me\\Keys', 'c:\\users\\me\\keys\\prod\\resend.local', true],
    ['\\\\nas\\Keys', '\\\\nas\\keys\\prod\\resend.local', true],
    ['C:\\Users\\Me\\Keys', 'C:\\Users\\Me\\old\\keys\\prod\\resend.local', false],
  ])('in %s reaches %s: %s', async (folder, where, reached) => {
    const id = await filed(where)
    const [place] = (await call(on(bare), '/api/keys', 'GET', named(folder))).body.keys.find((key: any) => key.id === id).places
    expect(place.elsewhere).toBe(reached ? undefined : true)
    expect((await call(on(bare), '/api/agent/requests', 'POST', named(folder), ask)).status).toBe(reached ? 201 : 400)
    expect((await call(on(bare), `/api/keys/${id}/replace`, 'POST', named(folder), {})).status).toBe(reached ? 200 : 400)
  })

  it('hands back an open replace only while every place of it is reached', async () => {
    const id = await filed(`${FOLDER}/prod/resend.local`)
    const press = async (folder: string) => (await call(on(bare), `/api/keys/${id}/replace`, 'POST', named(folder), {})).body.id
    const opened = await press(FOLDER)
    expect(await press(FOLDER)).toBe(opened)
    const places = [{ kind: 'file', where_at: '/home/two/dev/resend.local', machine: 'this computer', env: 'dev', fingerprint: 'aaaaaaaa' }]
    await call(env as unknown as Env, '/api/agent/keys/facts', 'POST', await agent(), { app: 'newsletter', key: 'resend', env: 'dev', length: 20, places })
    const other = await press('/home/two')
    expect(other).not.toBe(opened)
    const { requests } = (await call(on(bare), '/api/requests', 'GET', named('/home/two'))).body
    expect(requests.filter((row: any) => row.group_id === other).map((row: any) => row.env)).toEqual(['DEV'])
  })

  it('reaches nothing when none is named, nor a file of the desktop', async () => {
    const id = await filed('C:\\Users\\anna\\keys\\prod\\resend.local', 'desktop')
    for (const headers of [{}, named('C:\\Users\\anna\\keys')]) expect((await call(on(), `/api/keys/${id}/replace`, 'POST', headers, {})).status).toBe(400)
  })

  it('is not read by a hosted Keystore', async () => {
    const id = await filed(`${FOLDER}/prod/resend.local`)
    const hosted = env as unknown as Env
    const plain = await call(hosted, '/api/keys')
    expect(await call(hosted, '/api/keys', 'GET', named(FOLDER))).toEqual(plain)
    expect(JSON.stringify(plain.body)).not.toContain('elsewhere')
    for (const headers of [{}, named(FOLDER), { 'x-keystore-keys': '%' }] as Record<string, string>[]) {
      expect(await call(hosted, `/api/keys/${id}/replace`, 'POST', headers, {})).toMatchObject({ status: 400, body: { error: 'no place of that key can be replaced here' } })
      expect((await call(hosted, '/api/agent/requests', 'POST', { ...(await agent()), ...headers }, ask)).status).toBe(400)
    }
  })
})

describe('the order for a key file that was deleted by hand', () => {
  const place = (machine: string, over = {}) => ({ kind: 'file', machine, where_at: `/home/you/keys/prod/${machine.replace(' ', '-')}.local`, env: 'prod', fingerprint: 'aaaaaaaa', ...over })
  async function key(places: unknown[]) {
    const made = await call(on(bare), '/api/agent/keys/facts', 'POST', {}, { app: 'newsletter', key: 'resend', env: 'prod', details: DETAILS, length: 20, places })
    expect(made.status).toBe(201)
    return made.body.id as string
  }
  const order = (at: Env, id: string) => call(at, `/api/keys/${id}/delete`, 'POST', { origin: BASE }, {})

  it('holds the places on this computer alone, and leaves the others', async () => {
    const id = await key([place('this computer'), place('desktop')])
    const made = await order(on(bare), id)
    expect(made.status).toBe(201)
    expect((await call(on(bare), `/api/agent/deletes/${made.body.id}`)).body.places).toEqual([place('this computer')])
    const gone = [place('this computer'), place('desktop')]
    expect((await call(on(bare), `/api/agent/deletes/${made.body.id}/result`, 'POST', {}, { gone })).body).toEqual({ deleted: false })
    expect((await call(on(bare), '/api/keys')).body.keys).toMatchObject([{ id, places: [{ machine: 'desktop' }] }])
    expect(await order(on(bare), id)).toMatchObject({ status: 400, body: { error: 'Keystore knows no file of this key.' } })
  })

  it.each(['development', 'Computer'])('is refused for this computer by any other Keystore: %s', async (ENVIRONMENT) => {
    const id = await key([place('this computer')])
    const before = await kept()
    const answer = await order(on({ ENVIRONMENT, ...(ENVIRONMENT === 'development' ? {} : { POLICY_AUD: undefined, TEAM_DOMAIN: undefined }) }), id)
    if (ENVIRONMENT === 'development') expect(answer).toMatchObject({ status: 400, body: { error: 'This key is also somewhere other than a key file on the desktop.' } })
    else expect(answer.status).toBe(401)
    expect(await kept()).toEqual(before)
  })

  it('ends a replace of the key with it, and no ask for a new one', async () => {
    const id = await key([place('this computer')])
    const { id: ask } = (await call(on(bare), '/api/agent/requests', 'POST', {}, { app: 'newsletter', key: 'resend', env: 'prod', where: 'file', why: 'It is needed.', details: DETAILS })).body
    const { id: dev } = (await call(on(bare), '/api/agent/requests', 'POST', {}, { app: 'newsletter', key: 'resend', env: 'dev', where: 'file', why: 'It is needed.', details: DETAILS })).body
    await env.DB.prepare("UPDATE requests SET kind = 'replace' WHERE id = ?").bind(dev).run()
    const made = await order(on(bare), id)
    expect((await call(on(bare), `/api/agent/deletes/${made.body.id}/result`, 'POST', {}, { gone: [place('this computer')] })).body).toEqual({ deleted: true })
    const states = (await env.DB.prepare('SELECT id, state FROM requests').all<{ id: string; state: string }>()).results
    expect(Object.fromEntries(states.map((row) => [row.id, row.state]))).toEqual({ [ask]: 'waiting', [dev]: 'cancelled' })
  })
})
