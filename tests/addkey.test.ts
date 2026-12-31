import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import { state } from '../src/lib/store'
import { historyUnder } from '../src/lib/format'
import { findRows, grouped, keyRows, projectsByKeys, undeleted } from '../src/lib/keys'
import type { ApiActivity, ApiBootstrap, ApiSecret, ApiTokenMinted } from '../shared/types'
import type { ConsoleApp, ConsoleKey } from '../src/lib/console-types'

// End to end: a renamed project, and History's stored lines.
const BASE = 'http://keystore.test'
const VALUE = 'sk-made-up-1234567890abcdef'
const DETAILS = 'The demo key | the demo reads it | openai.com account Anna | never | keystore'
type Env = typeof env

beforeAll(() => {
  listing.waitMs = 0
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Object.assign(state, { data: null, keys: [], apps: [], error: null, loading: true })
})

const call = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = { origin: BASE }, on: Env = env) =>
  worker.fetch(new Request(BASE + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), on)
const read = async <T>(answer: Promise<Response>): Promise<T> => {
  const response = await answer
  expect(response.ok, await response.clone().text()).toBe(true)
  return (await response.json()) as T
}
async function agentDoor() {
  const { token } = await read<ApiTokenMinted>(call('/api/tokens', 'POST', { name: 'ask window' }))
  return (path: string, method = 'GET', body?: unknown) => call(path, method, body, { authorization: 'Bearer ' + token })
}
type Agent = Awaited<ReturnType<typeof agentDoor>>
const boot = () => read<ApiBootstrap>(call('/api/bootstrap'))
const create = (over: Record<string, unknown> = {}) =>
  call('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'DEMO_KEY', envs: ['prod', 'dev'], value: VALUE, details: DETAILS, ...over })
const fileKey = (agent: Agent, app: string) =>
  read(agent('/api/agent/keys/facts', 'POST', { app, key: 'filekey', env: 'dev', details: DETAILS, length: 20, places: [{ kind: 'file', where_at: 'C:/a', machine: 'desktop', fingerprint: 'aaaaaaaa' }] }))

/** The batch that renames a project in the live database. */
const rename = (id: string, from: string, to: string) =>
  env.DB.batch([
    env.DB.prepare('UPDATE apps SET name = ? WHERE id = ?').bind(to, id),
    env.DB.prepare('UPDATE pushes SET app_name = ? WHERE app_name = ?').bind(to, from),
    env.DB.prepare("UPDATE pushes SET name = ? WHERE action = 'app' AND name = ?").bind(to, from),
  ])

/** The same database, where Cloudflare's stand-in refuses one script. */
const refusing = (script: string): Env => {
  const DB = {
    prepare(sql: string) {
      const statement = env.DB.prepare(sql)
      if (!sql.includes('INSERT INTO mock_bindings')) return statement
      return { bind: (...values: unknown[]) => (values[0] === script ? { run: () => Promise.reject(new Error('refused by Cloudflare')) } : statement.bind(...values)) }
    },
    batch: (all: D1PreparedStatement[]) => env.DB.batch(all),
  }
  return { ...env, DB: DB as unknown as D1Database }
}

describe('a project renamed in the live database', () => {
  const ask = { app: 'shop-api', env: 'prod', where: 'cloudflare', why: 'The demo needs it.', details: DETAILS, asked_by: { machine: 'desktop', agent: 'Claude' } }
  const askLines = async () => (await env.DB.prepare("SELECT name, app_name, state FROM pushes WHERE action = 'ask'").all()).results
  const toPlatform = () => rename('app_shop_api', 'Shop API', 'Shop Platform')

  it('keeps an open ask, and saves it into the same project under the new name', async () => {
    const agent = await agentDoor()
    const { id } = await read<{ id: string }>(agent('/api/agent/requests', 'POST', { ...ask, key: 'ASKED_KEY' }))
    await toPlatform()
    const { requests } = await read<{ requests: unknown[] }>(call('/api/requests'))
    expect(requests).toEqual([expect.objectContaining({ id, project: 'Shop Platform' })])
    expect(await read(call(`/api/requests/${id}/save`, 'POST', { values: { ASKED_KEY: VALUE } }))).toMatchObject({ ok: true })
    expect(await read(agent(`/api/agent/requests/${id}`))).toMatchObject({ state: 'saved', app: 'shop-api' })
    expect((await boot()).activity[0]).toMatchObject({ name: 'ASKED_KEY', appName: 'Shop Platform', action: 'create' })
  })

  it.each([
    ['with History in the same batch', toPlatform, 0],
    ['but two, had only the project been renamed', () => env.DB.prepare("UPDATE apps SET name = 'Shop Platform' WHERE id = 'app_shop_api'").run(), 1],
  ])('gives a save that failed before the rename one line, %s', async (_, change, more) => {
    const agent = await agentDoor()
    const { id } = await read<{ id: string }>(agent('/api/agent/requests', 'POST', { ...ask, key: 'ASKED_KEY' }))
    expect(await read(call(`/api/requests/${id}/save`, 'POST', { values: { ASKED_KEY: VALUE } }, undefined, refusing('shop-api')))).toMatchObject({ ok: false })
    await change()
    await read(call(`/api/requests/${id}/cancel`, 'POST'))
    expect(await askLines()).toHaveLength(more)
  })

  it('keeps an open group whole, and its end is one line under the new name', async () => {
    await read(create())
    const agent = await agentDoor()
    const { id } = await read<{ id: string }>(agent('/api/agent/requests', 'POST', { kind: 'replace', app: 'shop-api', key: 'DEMO_KEY', why: 'It leaked.', asked_by: ask.asked_by }))
    // Older than the ask, as every line before the rename day is.
    await env.DB.prepare("UPDATE pushes SET at = '2026-11-20T00:00:00.000Z'").run()
    await toPlatform()
    const { groups, requests } = await read<{ groups: unknown[]; requests: { project: string }[] }>(call('/api/requests'))
    expect(groups).toHaveLength(1)
    expect(requests.map((r) => r.project)).toEqual(['Shop Platform', 'Shop Platform'])
    await read(call(`/api/requests/groups/${id}/cancel`, 'POST'))
    expect(await askLines()).toEqual([{ name: 'DEMO_KEY', app_name: 'Shop Platform', state: 'cancelled' }])
  })

  it('still knows a delete that did not finish, for History is renamed with it', async () => {
    const { secret } = await read<{ secret: ApiSecret }>(create())
    await env.DB.prepare("INSERT INTO pushes (secret_id, name, app_name, env, action, state, actor, at) VALUES (?, 'DEMO_KEY', 'Shop API', 'prod', 'delete', 'failed', 'x', '2099-01-01')").bind(secret.id).run()
    const old = (await boot()).activity
    await toPlatform()
    const { secrets, activity } = await boot()
    expect(undeleted(secrets[0], activity)).toBe(true)
    expect(undeleted(secrets[0], old)).toBe(false)
  })

  it('changes nothing at the agent door: search and facts go by the slug', async () => {
    await read(create())
    const agent = await agentDoor()
    const before = await read(agent('/api/agent/keys?q=shop-api'))
    await toPlatform()
    expect(await read(agent('/api/agent/keys?q=shop-api'))).toEqual(before)
    await fileKey(agent, 'shop-api')
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM apps WHERE slug = 'shop-api'").first()).toEqual({ n: 1 })
  })

  it('names a new store secret by the slug', async () => {
    await toPlatform()
    await read(create({ envs: ['prod'] }))
    expect(await env.DB.prepare('SELECT name FROM mock_store').first()).toEqual({ name: 'SHOP_API__DEMO_KEY__PROD' })
  })

  const onScreen = async () => {
    const { keys } = await read<{ keys: ConsoleKey[] }>(call('/api/keys'))
    const { apps } = await read<{ apps: ConsoleApp[] }>(call('/api/apps'))
    return { keys, apps, rows: keyRows(keys, apps) }
  }

  it('finds the key by the new name, and heads its project with it', async () => {
    await read(create())
    await toPlatform()
    const { rows } = await onScreen()
    expect(projectsByKeys(rows)).toEqual([{ id: 'shop-api', name: 'Shop Platform' }])
    expect(grouped(rows, findRows(rows, 'platform')).map((p) => [p.name, p.rows.length])).toEqual([['Shop Platform', 1]])
  })

  it("Find a key still finds a project by its slug, the name agents say", async () => {
    await fileKey(await agentDoor(), 'radio')
    expect(findRows((await onScreen()).rows, 'radio')).toHaveLength(1)
    const { id, name } = (await env.DB.prepare("SELECT id, name FROM apps WHERE slug = 'radio'").first<{ id: string; name: string }>())!
    await rename(id, name, 'The Morning Show')
    expect(findRows((await onScreen()).rows, 'radio')).toHaveLength(1)
  })

  it("a project whose new name is another project's slug holds only its own keys", async () => {
    await read(create())
    await rename('app_shop_web', 'Shop Web', 'Shop-Api')
    await fileKey(await agentDoor(), 'shop-web')
    const { rows } = await onScreen()
    expect(grouped(rows, rows).map((p) => [p.id, p.rows.map((r) => r.key.key)])).toEqual([['shop-api', ['DEMO_KEY']], ['shop-web', ['filekey']]])
  })

  it("the rename batch gives the `Project added` line its new title", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO apps (id, name, slug, worker, created_at) VALUES ('app_tv', 'tv-guide', 'tv-guide', '', '2026-11-15')"),
      env.DB.prepare("INSERT INTO pushes (name, app_name, action, state, detail, actor, at) VALUES ('tv-guide', 'tv-guide', 'app', 'ok', 'not on Cloudflare', 'agent:ask', '2026-11-15')"),
    ])
    await rename('app_tv', 'tv-guide', 'TV Guide Weekly')
    expect((await boot()).activity[0]).toMatchObject({ name: 'TV Guide Weekly', appName: 'TV Guide Weekly' })
  })
})

describe('History: every kind of stored line', () => {
  const rows: [Partial<ApiActivity>, string][] = [
    [{ action: 'replace', detail: 'fingerprint 9c41d7e2' }, 'Your agent'],
    [{ detail: 'Ben makes images.', actor: 'Claude on the desktop' }, 'Claude on the desktop · Ben makes images.'],
    [{ action: 'app', detail: 'not on Cloudflare' }, 'Your agent · Keys kept in files'],
    [{ action: 'test', detail: 'works: 200', actor: 'app:probe' }, 'probe · works: 200'],
    [{ action: 'delete', detail: 'shop-api no longer lists it', actor: 'owner@example.com' }, 'owner@example.com · shop-api no longer lists it'],
    [{ action: 'ask', detail: null, actor: 'an agent' }, 'Shop API · an agent'],
    [{ actor: 'agent:app:odd' }, 'Your agent'],
  ]
  it.each(rows)('%j', (row, said) => {
    expect(historyUnder({ action: 'create', appName: 'Shop API', actor: 'agent:ask window', detail: null, ...row }, 'anna@example.com')).toBe(said)
  })

  it('a copy whose source has no fingerprint on record is said without `binds`', async () => {
    const { secret } = await read<{ secret: ApiSecret }>(create({ envs: ['prod'] }))
    await env.DB.prepare('UPDATE places SET fingerprint = NULL').run()
    await read(call(`/api/secrets/${secret.id}/clone`, 'POST', { appId: 'app_shop_web' }))
    const line = (await boot()).activity.find((one) => one.appName === 'Shop Web')!
    expect(historyUnder(line, 'anna@example.com')).not.toMatch(/\bbinds?\b/)
  })
})

describe('a copy stored with `binds` in its line', () => {
  it('is said without `binds`', () => {
    expect(historyUnder({ action: 'create', appName: 'Shop Web', actor: 'owner@example.com', detail: 'copied from Shop API; shop-web-dev binds it' }, 'anna@example.com')).toBe('owner@example.com · copied from Shop API')
  })
})
