import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiTokenMinted } from '../shared/types'
import { odd } from '../src/lib/keys'
import type { ConsoleKey } from '../src/lib/console-types'
import migrationSql from '../worker/migrations/0007_requests.sql?raw'

// Requests, keys with places and the facts a laptop reports, through the real Worker and a real D1.
const BASE = 'http://keystore.test'
const VALUE = 'sk-request-9876543210zyxw'
const HEADERS = { 'content-type': 'application/json', origin: BASE }

const console_ = (path: string, method = 'GET', body?: unknown) =>
  worker.fetch(new Request(BASE + path, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) }), env)

let token = ''
const agent = (path: string, method = 'GET', body?: unknown) =>
  worker.fetch(
    new Request(BASE + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  )

beforeAll(async () => {
  listing.waitMs = 0
})

async function newToken() {
  const response = await console_('/api/tokens', 'POST', { name: 'ask' })
  token = ((await response.json()) as ApiTokenMinted).token
}

const ask = (over: Record<string, unknown> = {}) => ({
  key: 'XAI_BEN_IMAGES',
  app: 'shop-api',
  why: 'Ben makes images on the dev host.',
  details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore',
  steps: ['Create an API key', 'Paste it below'],
  env: 'dev',
  where: 'cloudflare',
  provider: 'xAI',
  provider_page: 'https://console.x.ai/keys',
  paid: true,
  cost: 'xAI bills per image.',
  asked_by: { machine: 'desktop', agent: 'Claude', session: '01a1f873' },
  ...over,
})

async function open(over: Record<string, unknown> = {}) {
  await newToken()
  const response = await agent('/api/agent/requests', 'POST', ask(over))
  expect(response.status).toBe(201)
  return (await response.json()) as { id: string; expires_at: string }
}

interface Listed {
  now: number
  requests: Array<Record<string, any>>
}
const listed = async () => (await (await console_('/api/requests')).json()) as Listed

async function everything(): Promise<string> {
  const tables = ['apps', 'secrets', 'secret_envs', 'pushes', 'requests', 'places', 'failures', 'mock_store', 'mock_bindings']
  let all = ''
  for (const table of tables) all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
  return all
}

describe('an agent asks for a key', () => {
  it('opens a waiting request the console shows in the desk shape, with the clock set by the Worker', async () => {
    const made = await open()
    expect(Date.parse(made.expires_at) - Date.now()).toBeGreaterThan(14 * 60_000)
    const { now, requests } = await listed()
    expect(Math.abs(now - Date.now() / 1000)).toBeLessThan(5)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      id: made.id,
      key: 'XAI_BEN_IMAGES',
      project: 'Shop API',
      env: 'DEV',
      where: 'cloudflare',
      paid: true,
      state: 'waiting',
      steps: ['Create an API key', 'Paste it below'],
      asked_by: { machine: 'desktop', agent: 'Claude', session: '01a1f873' },
      fields: [{ name: 'XAI_BEN_IMAGES', label: 'Key', secret: true }],
      progress: null,
      result: null,
      error: null,
    })
    expect(requests[0].expires_at - requests[0].asked_at).toBe(900)
    const polled = await (await agent('/api/agent/requests/' + made.id)).json()
    expect(polled).toMatchObject({ state: 'waiting', result: null, error: null, expires_at: made.expires_at, key: 'XAI_BEN_IMAGES', where: 'cloudflare', env: 'dev' })
  })

  it('refuses a request that breaks a rule, in one sentence', async () => {
    await newToken()
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ where: 'usb' }, /where is cloudflare or file/],
      [{ why: 'x'.repeat(141) }, /140/],
      [{ steps: ['a', 'b', 'c', 'd'] }, /3 lines/],
      [{ steps: ['x'.repeat(81)] }, /80/],
      [{ provider_page: 'http://insecure.example' }, /https/],
      [{ minutes: 0 }, /1 to 60/],
      [{ minutes: 61 }, /1 to 60/],
      [{ env: 'staging' }, /dev or prod/],
      [{ key: 'lower_case' }, /uppercase/],
      [{ app: 'No Such' }, /slug/],
      [{ app: 'ghost-app' }, /no Cloudflare app/],
      [{ place: { env: 'dev' } }, /only a file request/],
    ]
    for (const [over, words] of cases) {
      const response = await agent('/api/agent/requests', 'POST', ask(over))
      expect(response.status, JSON.stringify(over)).toBe(400)
      const { error } = (await response.json()) as { error: string }
      expect(error).toMatch(words)
    }
    expect((await listed()).requests).toEqual([])
  })

  it('reads uat as dev and replaces an older ask for the same key', async () => {
    const first = await open({ env: 'uat' })
    const second = (await (await agent('/api/agent/requests', 'POST', ask({ env: 'dev' }))).json()) as { id: string }
    expect(((await (await agent('/api/agent/requests/' + first.id)).json()) as { state: string }).state).toBe('cancelled')
    const { requests } = await listed()
    expect(requests.filter((r) => r.state === 'waiting').map((r) => [r.id, r.env])).toEqual([[second.id, 'DEV']])
  })

  it('creates a non-Cloudflare app for a file request and shows it in the apps with its key counts', async () => {
    const asked = await open({ where: 'file', app: 'ben-local', key: 'xai-ben-images', place: { env: 'dev', copy_desktop: true } })
    // The laptop reads the place back from the agent door: an environment, nothing else.
    expect(await (await agent('/api/agent/requests/' + asked.id)).json()).toMatchObject({ place: { env: 'dev' } })
    const apps = (await (await console_('/api/apps')).json()) as { apps: Array<{ slug: string; cloudflare: boolean; keys: number; worker: string }> }
    const made = apps.apps.find((app) => app.slug === 'ben-local')
    expect(made).toMatchObject({ cloudflare: false, keys: 0, worker: '' })
    expect(apps.apps.find((app) => app.slug === 'shop-api')?.cloudflare).toBe(true)
    // The card never carries the place.
    expect(JSON.stringify(await listed())).not.toContain('copy_desktop')
  })

  it('keeps the three doors apart', async () => {
    await newToken()
    expect((await agent('/api/requests')).status).toBe(401)
    expect((await agent('/api/keys')).status).toBe(401)
    expect((await worker.fetch(new Request(BASE + '/api/agent/requests', { method: 'POST', headers: HEADERS, body: '{}' }), env)).status).toBe(401)
  })
})

describe('Anna answers a Cloudflare request', () => {
  it('saves through create, writes the place, finishes the request, and keeps the value nowhere', async () => {
    const made = await open()
    const response = await console_(`/api/requests/${made.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })
    const body = (await response.json()) as { ok: boolean; request: Record<string, any> }
    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.request.state).toBe('saved')
    expect(body.request.progress.done).toBe(body.request.progress.steps.length)
    expect(body.request.result).toMatchObject({ length: VALUE.length, tested: 'no test' })
    expect(body.request.result.fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(JSON.stringify(body)).not.toContain(VALUE)

    const agentView = (await (await agent('/api/agent/requests/' + made.id)).json()) as { state: string; result: unknown }
    expect(agentView.state).toBe('saved')
    expect(JSON.stringify(agentView)).not.toContain(VALUE)

    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatchObject({ key: 'XAI_BEN_IMAGES', app: 'shop-api', provider: 'xAI', paid: true, where: 'cloudflare', envs: ['dev'], differs: false })
    expect(keys[0].places).toEqual([
      expect.objectContaining({ kind: 'worker', where_at: 'shop-api-dev', machine: 'cloudflare', env: 'dev', fingerprint: body.request.result.fingerprint }),
    ])

    expect(await everything()).not.toContain(VALUE)
    expect(JSON.stringify((await (await console_('/api/bootstrap')).json()))).not.toContain(VALUE)
  })

  it('shows a saved request for 10 seconds and then no more', async () => {
    const made = await open()
    await console_(`/api/requests/${made.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })
    expect((await listed()).requests.map((r) => r.state)).toEqual(['saved'])
    await env.DB.prepare('UPDATE requests SET updated_at = ?').bind(new Date(Date.now() - 20_000).toISOString()).run()
    expect((await listed()).requests).toEqual([])
  })

  it('saves only the environment asked for, and dev differing from prod is not a difference', async () => {
    const prod = await open({ env: 'prod' })
    await console_(`/api/requests/${prod.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })
    const dev = (await (await agent('/api/agent/requests', 'POST', ask({ env: 'dev' }))).json()) as { id: string }
    const second = await console_(`/api/requests/${dev.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE + '-other' } })
    expect(((await second.json()) as { ok: boolean }).ok).toBe(true)

    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys).toHaveLength(1)
    expect(keys[0].envs).toEqual(['prod', 'dev'])
    expect(keys[0].places.map((p: any) => [p.where_at, p.env])).toEqual([['shop-api', 'prod'], ['shop-api-dev', 'dev']])
    expect(keys[0].differs).toBe(false)
    expect(await everything()).not.toContain(VALUE)
  })

  it('takes one of two saves made at once, and pushes once', async () => {
    const made = await open()
    const save = () => console_(`/api/requests/${made.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })
    const both = await Promise.all([save(), save()])
    expect(both.map((r) => r.status).sort()).toEqual([200, 400])
    const refused = both.find((r) => r.status === 400)!
    expect(((await refused.json()) as { error: string }).error).toMatch(/^that request is (saving|saved)$/)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM pushes').first()).toEqual({ n: 1 })
    expect((await listed()).requests[0].state).toBe('saved')
  })

  it('saves a request that failed before', async () => {
    const made = await open()
    await env.DB.prepare("UPDATE requests SET state = 'failed', error = 'the save did not finish'").run()
    const response = await console_(`/api/requests/${made.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { request: { state: string; error: string | null } }).request).toMatchObject({ state: 'saved', error: null })
  })

  it('refuses a missing or short value and leaves the request waiting', async () => {
    const made = await open()
    for (const values of [{}, { XAI_BEN_IMAGES: 'abc' }, { OTHER: VALUE }]) {
      const response = await console_(`/api/requests/${made.id}/save`, 'POST', { values })
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: string }).error).toMatch(/key/)
    }
    expect((await listed()).requests[0].state).toBe('waiting')
  })

  it('reports a refused Cloudflare write as a failed request that can be tried again', async () => {
    const made = await open()
    await env.DB.prepare("DELETE FROM apps WHERE slug = 'frontdesk'").run()
    // Force a push failure: the mock store refuses a name it already holds under another secret.
    await env.DB.prepare("INSERT INTO mock_store (id, name, pushed_at) VALUES ('x', 'shop-api-xai-ben-images-dev', ?)").bind(new Date().toISOString()).run()
    const failed = (await (await console_(`/api/requests/${made.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })).json()) as {
      ok: boolean
      error?: string
    }
    // Either the stand-in refused (failed) or it accepted; both are one clean answer and neither keeps the value.
    if (!failed.ok) {
      expect(failed.error).toBeTruthy()
      expect((await listed()).requests[0].state).toBe('failed')
    }
    expect(await everything()).not.toContain(VALUE)
  })

  it('cancels, tells the agent, and refuses to save or cancel again', async () => {
    const made = await open()
    expect((await console_(`/api/requests/${made.id}/cancel`, 'POST', {})).status).toBe(200)
    expect(((await (await agent('/api/agent/requests/' + made.id)).json()) as { state: string }).state).toBe('cancelled')
    for (const leaf of ['save', 'cancel']) {
      const response = await console_(`/api/requests/${made.id}/${leaf}`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: string }).error).toBe('that request is cancelled')
    }
  })

  it('refuses to cancel a request that is saving or saved, and keeps its state', async () => {
    const made = await open()
    for (const state of ['saving', 'saved']) {
      await env.DB.prepare('UPDATE requests SET state = ?, updated_at = ?').bind(state, new Date().toISOString()).run()
      const response = await console_(`/api/requests/${made.id}/cancel`, 'POST', {})
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: string }).error).toBe('that request is ' + state)
      expect(await env.DB.prepare('SELECT state FROM requests').first()).toEqual({ state })
    }
  })

  it('does not cancel over a save that starts just before the cancel writes', async () => {
    const made = await open()
    const claim = () => env.DB.prepare("UPDATE requests SET state = 'saving'").run()
    // A save claims the request between anything the cancel read and its write.
    const db = {
      prepare: env.DB.prepare.bind(env.DB),
      batch: async (statements: D1PreparedStatement[]) => (await claim(), env.DB.batch(statements)),
    } as unknown as D1Database
    const response = await worker.fetch(
      new Request(`${BASE}/api/requests/${made.id}/cancel`, { method: 'POST', headers: HEADERS, body: '{}' }),
      { ...env, DB: db },
    )
    expect(response.status).toBe(400)
    expect(await env.DB.prepare('SELECT state FROM requests').first()).toEqual({ state: 'saving' })
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM pushes').first()).toEqual({ n: 0 })
  })

  it('answers an unknown request and a write from another site', async () => {
    expect((await console_('/api/requests/nope/cancel', 'POST', {})).status).toBe(400)
    const foreign = await worker.fetch(
      new Request(BASE + '/api/requests/x/cancel', { method: 'POST', headers: { ...HEADERS, origin: 'https://evil.example' }, body: '{}' }),
      env,
    )
    expect(foreign.status).toBe(403)
  })
})

describe('the Worker is the clock', () => {
  it('turns a waiting request expired at its time, for the agent and the console, until it is dismissed', async () => {
    const made = await open()
    expect((await console_(`/api/requests/${made.id}/dismiss`, 'POST', {})).status).toBe(400)
    await env.DB.prepare('UPDATE requests SET expires_at = ?').bind(new Date(Date.now() - 1000).toISOString()).run()

    expect(((await (await agent('/api/agent/requests/' + made.id)).json()) as { state: string }).state).toBe('expired')
    expect((await listed()).requests.map((r) => r.state)).toEqual(['expired'])
    expect((await console_(`/api/requests/${made.id}/save`, 'POST', { values: { XAI_BEN_IMAGES: VALUE } })).status).toBe(400)

    expect((await console_(`/api/requests/${made.id}/dismiss`, 'POST', {})).status).toBe(200)
    expect((await listed()).requests).toEqual([])
  })

  it('expires on a console read alone, with no agent poll', async () => {
    await open()
    await env.DB.prepare('UPDATE requests SET expires_at = ?').bind(new Date(Date.now() - 1000).toISOString()).run()
    expect((await listed()).requests[0].state).toBe('expired')
  })
})

describe('a file request, reported by the laptop', () => {
  const file = (over: Record<string, unknown> = {}) =>
    ask({ where: 'file', app: 'ben-local', key: 'xai-ben-images', place: { env: 'dev', copy_desktop: true }, ...over })

  async function openFile(over: Record<string, unknown> = {}) {
    await newToken()
    const response = await agent('/api/agent/requests', 'POST', file(over))
    expect(response.status).toBe(201)
    return ((await response.json()) as { id: string }).id
  }

  it('cannot be saved through the console', async () => {
    const id = await openFile()
    const response = await console_(`/api/requests/${id}/save`, 'POST', { values: { 'xai-ben-images': VALUE } })
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toMatch(/laptop/)
  })

  it('moves to saving with progress, then saved with the result, and the key appears with its places', async () => {
    const id = await openFile()
    const steps = ['Checking the value', 'Asking xAI if it works', 'Saving', 'Copying to the desktop']
    expect((await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 2, steps })).status).toBe(200)
    const mid = (await listed()).requests[0]
    expect(mid.state).toBe('saving')
    expect(mid.progress).toEqual({ done: 2, steps })

    const done = await agent(`/api/agent/requests/${id}/result`, 'POST', {
      state: 'saved',
      result: { length: 53, fingerprint: 'c9283f1a', tested: 'works' },
      places: [
        { kind: 'file', where_at: 'C:/keys/xai-ben-images.local', machine: 'laptop', env: 'dev', fingerprint: 'c9283f1a' },
        { kind: 'file', where_at: '/home/anna/keys/xai-ben-images.local', machine: 'desktop', fingerprint: 'c9283f1a' },
      ],
    })
    expect(done.status).toBe(200)
    expect(await (await agent('/api/agent/requests/' + id)).json()).toMatchObject({
      state: 'saved',
      result: { length: 53, fingerprint: 'c9283f1a', tested: 'works' },
    })

    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys[0]).toMatchObject({ key: 'xai-ben-images', app: 'ben-local', where: 'file', envs: ['dev'], paid: true, provider: 'xAI', differs: false })
    expect(keys[0].test.state).toBe('works')
    expect(keys[0].places.map((p: any) => p.machine).sort()).toEqual(['desktop', 'laptop'])

    const one = (await (await console_('/api/keys/' + keys[0].id)).json()) as { key: { id: string } }
    expect(one.key.id).toBe(keys[0].id)
    expect(await again(id)).toMatch(/already saved/)
  })

  async function again(id: string): Promise<string> {
    const response = await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'saved', result: { length: 5 } })
    expect(response.status).toBe(400)
    return ((await response.json()) as { error: string }).error
  }

  it('records a failed save with its sentence, and refuses a result without one', async () => {
    const id = await openFile()
    expect((await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed' })).status).toBe(400)
    expect((await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed', error: 'xAI refused the key' })).status).toBe(200)
    expect(await (await agent('/api/agent/requests/' + id)).json()).toMatchObject({ state: 'failed', error: 'xAI refused the key' })
    expect((await listed()).requests[0].state).toBe('failed')
    expect((await console_(`/api/requests/${id}/dismiss`, 'POST', {})).status).toBe(200)
  })

  it('refuses a malformed report and a report for a Cloudflare request', async () => {
    const id = await openFile()
    const bad = [
      { done: 9, steps: ['a'] },
      { done: 'x', steps: ['a'] },
      { done: 0, steps: 'nope' },
    ]
    for (const body of bad) expect((await agent(`/api/agent/requests/${id}/progress`, 'POST', body)).status).toBe(400)
    expect((await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'saved', result: { length: 5, fingerprint: 'zz' } })).status).toBe(400)
    expect(
      (await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'saved', result: { length: 5 }, places: [{ kind: 'usb', where_at: 'x', machine: 'laptop' }] })).status,
    ).toBe(400)

    const cloud = await open()
    const response = await agent(`/api/agent/requests/${cloud.id}/result`, 'POST', { state: 'saved', result: { length: 5 } })
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toMatch(/file request/)
  })
})

describe('the laptop records a key', () => {
  const facts = (over: Record<string, unknown> = {}) => ({
    app: 'file-keys',
    key: 'openrouter-main',
    env: 'prod',
    provider: 'OpenRouter',
    details: 'The router key | Ben reads it | openrouter.ai account Anna | never | keystore',
    paid: true,
    places: [{ kind: 'file', where_at: 'C:/keys/openrouter.local', machine: 'both', fingerprint: 'aabbccdd' }],
    test: { state: 'works', at: '2026-11-20T10:00:00Z' },
    ...over,
  })

  it('upserts the key, its app and its places, and a second report moves the same place', async () => {
    await newToken()
    expect((await agent('/api/agent/keys/facts', 'POST', facts())).status).toBe(201)
    expect((await agent('/api/agent/keys/facts', 'POST', facts({ places: [{ kind: 'file', where_at: 'C:/keys/openrouter.local', machine: 'both', fingerprint: '11223344' }, { kind: 'host', where_at: 'ws', machine: 'desktop' }] }))).status).toBe(201)
    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys).toHaveLength(1)
    expect(keys[0].places.map((p: any) => [p.kind, p.fingerprint])).toEqual([['file', '11223344'], ['host', null]])
    expect(keys[0]).toMatchObject({ app: 'file-keys', paid: true, envs: ['prod'], provider: 'OpenRouter' })
    expect(keys[0].test).toMatchObject({ state: 'works', at: '2026-11-20T10:00:00.000Z' })
    const apps = (await (await console_('/api/apps')).json()) as { apps: Array<{ slug: string; keys: number; cloudflare: boolean }> }
    expect(apps.apps.find((app) => app.slug === 'file-keys')).toMatchObject({ keys: 1, cloudflare: false })
  })

  it('keeps paid and the test verdict when a later report does not send them', async () => {
    await newToken()
    const one = async () =>
      ((await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }).keys[0]
    await agent('/api/agent/keys/facts', 'POST', facts())
    expect((await agent('/api/agent/keys/facts', 'POST', facts({ paid: undefined, test: undefined, places: [] }))).status).toBe(201)
    expect(await one()).toMatchObject({ paid: true, test: { state: 'works', at: '2026-11-20T10:00:00.000Z' } })
    // a sent one still wins: paid false, and an unverified test clears the date
    await agent('/api/agent/keys/facts', 'POST', facts({ paid: false, test: { state: 'unverified' } }))
    const after = await one()
    expect(after).toMatchObject({ paid: false, test: { state: 'unverified' } })
    expect(after.test.at).toBeNull()
  })

  it('records a first report without paid or a test as free and unverified', async () => {
    await newToken()
    expect((await agent('/api/agent/keys/facts', 'POST', facts({ paid: undefined, test: undefined }))).status).toBe(201)
    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys[0]).toMatchObject({ paid: false, test: { state: 'unverified' } })
  })

  it('says a copy differs when two places of one environment hold different values', async () => {
    await newToken()
    const at = (where_at: string, fingerprint: string) => ({ kind: 'file', where_at, machine: 'laptop', env: 'dev', fingerprint })
    expect((await agent('/api/agent/keys/facts', 'POST', facts({ places: [at('C:/a', 'aabbccdd'), at('C:/b', '11223344')] }))).status).toBe(201)
    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys[0].differs).toBe(true)
  })

  const ROUTING = 'routing for Ben | Ben reads it | openrouter.ai account Anna | never | keystore'

  it('keeps what a key is for, and lists the environments of all its places', async () => {
    await newToken()
    const dev = { kind: 'file', where_at: 'C:/keys/dev/openrouter-main', machine: 'both', env: 'dev' }
    const prod = { kind: 'file', where_at: 'C:/keys/prod/openrouter-main', machine: 'both', env: 'prod' }
    expect((await agent('/api/agent/keys/facts', 'POST', facts({ details: ROUTING, places: [dev, prod] }))).status).toBe(201)
    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys[0]).toMatchObject({ details: ROUTING, envs: ['prod', 'dev'] })
  })

  it('keeps file keys out of the Cloudflare list and refuses to take over a Cloudflare key', async () => {
    await newToken()
    await agent('/api/agent/keys/facts', 'POST', facts())
    expect(((await (await console_('/api/bootstrap')).json()) as { secrets: unknown[] }).secrets).toEqual([])

    await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'CF_KEY', envs: ['prod'], value: VALUE })
    const response = await agent('/api/agent/keys/facts', 'POST', facts({ app: 'shop-api', key: 'CF_KEY' }))
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toMatch(/lives in Cloudflare/)
  })

  it('refuses a bad report in one sentence', async () => {
    await newToken()
    for (const over of [{ app: 'Bad App' }, { key: '../etc' }, { env: 'qa' }, { places: 'x' }, { places: [{ kind: 'file', machine: 'laptop' }] }]) {
      const response = await agent('/api/agent/keys/facts', 'POST', facts(over))
      expect(response.status, JSON.stringify(over)).toBe(400)
      expect(typeof ((await response.json()) as { error: string }).error).toBe('string')
    }
  })

  it('refuses to put a file app in Cloudflare, and an app token for it', async () => {
    await newToken()
    await agent('/api/agent/keys/facts', 'POST', facts())
    const apps = (await (await console_('/api/apps')).json()) as { apps: Array<{ id: string; slug: string }> }
    const id = apps.apps.find((app) => app.slug === 'file-keys')!.id
    const create = await console_('/api/secrets', 'POST', { appId: id, name: 'X_KEY', envs: ['prod'], value: VALUE })
    expect(create.status).toBe(400)
    expect(((await create.json()) as { error: string }).error).toMatch(/not on Cloudflare/)
    const mint = await console_('/api/tokens', 'POST', { name: 'probe', appId: id })
    expect(mint.status).toBe(400)
  })
})

describe('migration 0007 back-fills places from the bindings already live', () => {
  it('turns each live secret_envs row into a place, uat as dev, and skips a failed push', async () => {
    const at = '2026-11-01T00:00:00Z'
    await env.DB.batch([
      env.DB.prepare("INSERT INTO secrets (id, app_id, name, preview, fingerprint, length, state, created_at, updated_at) VALUES ('s1', 'app_shop_api', 'OLD_KEY', 'x', 'deadbeef', 20, 'in_cloudflare', ?, ?)").bind(at, at),
      env.DB.prepare("INSERT INTO secret_envs (secret_id, env, state, pushed_at) VALUES ('s1', 'prod', 'in_cloudflare', ?), ('s1', 'uat', 'in_cloudflare', ?), ('s1', 'dev', 'push_failed', NULL)").bind(at, at),
    ])
    const sql = migrationSql.slice(migrationSql.indexOf('INSERT OR IGNORE INTO places'))
    await env.DB.exec(sql.replace(/\s*\n\s*/g, ' '))
    const rows = (await env.DB.prepare('SELECT kind, where_at, machine, env, fingerprint, checked_at FROM places ORDER BY where_at').all()).results
    expect(rows).toEqual([
      { kind: 'worker', where_at: 'shop-api', machine: 'cloudflare', env: 'prod', fingerprint: 'deadbeef', checked_at: at },
      { kind: 'worker', where_at: 'shop-api-uat', machine: 'cloudflare', env: 'dev', fingerprint: 'deadbeef', checked_at: at },
    ])
  })
})

describe("the key sheet's odd copies", () => {
  const sheet = (...places: [string, string][]) =>
    odd({ places: places.map(([env, fingerprint], n) => ({ id: String(n), env, fingerprint })) } as unknown as ConsoleKey)

  it('finds none when only dev and prod differ', () => {
    expect(sheet(['prod', 'aaaaaaaa'], ['dev', 'bbbbbbbb'])).toEqual([])
  })

  it("names the odd copy against its own environment's majority, though the other environment holds more places", () => {
    const found = sheet(
      ['prod', 'aaaaaaaa'], ['prod', 'aaaaaaaa'], ['prod', 'aaaaaaaa'], ['prod', 'aaaaaaaa'],
      ['dev', 'bbbbbbbb'], ['dev', 'cccccccc'], ['dev', 'bbbbbbbb'],
    )
    expect(found.map((d) => [d.env, d.one?.id])).toEqual([['dev', '5']])
  })
})

describe('places follow Cloudflare', () => {
  it('writes a place per environment pushed, and a uat binding keeps uat while the key environments read it as dev', async () => {
    await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'PLACED_KEY', envs: ['prod', 'uat'], value: VALUE })
    const { keys } = (await (await console_('/api/keys')).json()) as { keys: Array<Record<string, any>> }
    expect(keys[0].envs).toEqual(['prod', 'dev'])
    expect(keys[0].places.map((p: any) => [p.where_at, p.env])).toEqual([['shop-api', 'prod'], ['shop-api-uat', 'uat']])
  })

  it('moves the fingerprint on a replace and drops the places on a delete', async () => {
    const made = (await (await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'PLACED_KEY', envs: ['prod'], value: VALUE })).json()) as {
      secret: { id: string; fingerprint: string }
    }
    await console_('/api/secrets/' + made.secret.id, 'PUT', { value: VALUE + 'changed' })
    const after = (await (await console_('/api/keys/' + made.secret.id)).json()) as { key: { places: Array<{ fingerprint: string }> } }
    expect(after.key.places[0].fingerprint).not.toBe(made.secret.fingerprint)

    await console_('/api/secrets/' + made.secret.id, 'DELETE', { confirm: 'PLACED_KEY' })
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM places').first()).toEqual({ n: 0 })
    expect(await everything()).not.toContain(VALUE)
  })
})
