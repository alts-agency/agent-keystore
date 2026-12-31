import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import { looking } from '../worker/oncloudflare'
import { pagesProjects, secretsStore } from '../worker/cloudflare'
import { cloudflareTarget } from '../shared/naming'
import { problems } from '../src/lib/keypage'
import { keyRows } from '../src/lib/keys'
import type { ConsoleKey } from '../src/lib/console-types'
import type { Env } from '../worker/index'
import type { ApiTokenMinted } from '../shared/types'

// The daily look on Cloudflare, through the real Worker and a real D1. Cloudflare is a stub of `fetch`: its settings
// answers per Worker and its project answers per Pages project. Every name, value and token is made up.
const BASE = 'http://keystore.test'
const CF = 'https://api.cloudflare.com/client/v4/accounts/a'
const VALUE = 'sk-made-up-LOOK-VALUE-123456'
const CF_TOKEN = 'made-up-cloudflare-token'
const live = { ...env, CF_MOCK: undefined, CF_ACCOUNT_ID: 'a', CF_API_TOKEN: CF_TOKEN, CF_STORE_ID: 's' } as unknown as Env

type Answer = Response | Promise<Response>
let answers: Record<string, () => Answer>
let calls: { method: string; path: string }[]
let logged: string[]
let token = ''

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const good = (result: unknown) => () => json({ success: true, result })
const fails = (status: number, code?: number) => () => json({ success: false, errors: code === undefined ? [] : [{ code, message: 'made up' }] }, status)
const holds = (...names: string[]) => good({ bindings: names.map((name) => ({ name, type: 'secrets_store_secret' })) })
const project = (production: string[], preview: string[] = []) => {
  const vars = (names: string[]) => ({ env_vars: Object.fromEntries(names.map((name) => [name, { type: 'secret_text' }])) })
  return good({ deployment_configs: { production: vars(production), preview: vars(preview) } })
}
const noWorker = fails(404, 10007)
const noProject = fails(404, 8000007)
const W = (script: string) => `/workers/scripts/${script}/settings`
const P = (name: string) => `/pages/projects/${name}`
/** An answer the test lets go when it wants. */
function held(answer: () => Answer) {
  let go = () => {}
  const gate = new Promise<void>((resolve) => (go = resolve))
  return { answer: async () => (await gate, answer()), go }
}

beforeEach(async () => {
  listing.waitMs = 0
  looking.limitMs = 10_000
  answers = {}
  calls = []
  logged = []
  for (const level of ['log', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => void logged.push(line.join(' ')))
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = url.slice(CF.length)
    calls.push({ method: init.method ?? 'GET', path })
    const answer = answers[path]
    if (!answer) throw new Error('no answer made up for ' + path)
    return answer()
  })
  token = ((await (await send('/api/tokens', 'POST', { name: 'daily' }, { origin: BASE })).json()) as ApiTokenMinted).token
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const send = (path: string, method: string, body: unknown, headers: Record<string, string>, on: Env = env, ctx?: ExecutionContext) =>
  worker.fetch(new Request(BASE + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), on, ctx)
const console_ = (path: string, method = 'GET', body?: unknown, on: Env = env) => send(path, method, body, { origin: BASE }, on)
const report = (ctx?: ExecutionContext, body: unknown = { tests: [] }, on = live) => send('/api/agent/keys/tests', 'POST', body, { authorization: 'Bearer ' + token }, on, ctx)

const run = (sql: string, ...binds: unknown[]) => env.DB.prepare(sql).bind(...binds).run()
const all = async (sql: string, ...binds: unknown[]) => (await env.DB.prepare(sql).bind(...binds).all<Record<string, any>>()).results
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const HOUR = 60 * 60_000

/** A report whose look has ended. The one before is taken back by a day, unless `soon`. */
async function look(on: Env = live, soon = false) {
  if (!soon) await run('UPDATE places SET cloudflare_asked_at = ?, on_cloudflare_at = ? WHERE cloudflare_asked_at IS NOT NULL', ago(21 * HOUR), ago(21 * HOUR))
  const ctx = createExecutionContext()
  const response = await report(ctx, undefined, on)
  expect([response.status, await response.json()]).toEqual([200, { taken: 0, left: [] }])
  await waitOnExecutionContext(ctx)
}

interface Made {
  id?: string
  app?: string
  where_kind?: 'cloudflare' | 'file'
  binding?: string | null
  /** The environment of its `secret_envs` row; null for none. */
  row?: string | null
}
async function app(id: string, target: string, kind = 'worker') {
  await run('INSERT INTO apps (id, name, slug, kind, worker, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, 'Shop', id, kind, target, ago(0))
}
async function key(name: string, { id = name, app: of = 'shop', where_kind = 'cloudflare', binding = name, row = 'prod' }: Made = {}) {
  await run(
    `INSERT INTO secrets (id, app_id, name, preview, fingerprint, length, state, created_at, updated_at, where_kind)
     VALUES (?, ?, ?, '', 'aaaaaaaa', 9, 'in_cloudflare', ?, ?, ?)`,
    id, of, name, ago(0), ago(0), where_kind,
  )
  if (row) await run("INSERT INTO secret_envs (secret_id, env, state, binding) VALUES (?, ?, 'in_cloudflare', ?)", id, row, binding)
}
async function place(id: string, of: string, where_at: string, { kind = 'worker', machine = 'cloudflare', envName = 'prod' } = {}) {
  await run('INSERT INTO places (id, secret_id, kind, where_at, machine, env, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, of, kind, where_at, machine, envName, ago(0))
}
const outcome = async (id: string) => (await all('SELECT on_cloudflare AS o FROM places WHERE id = ?', id))[0]?.o
const outcomes = async () => Object.fromEntries((await all('SELECT id, on_cloudflare AS o FROM places')).map((row) => [row.id, row.o]))
const lines = () => all("SELECT name, app_name, env, action, state, detail, actor FROM pushes WHERE action = 'check' ORDER BY id")
const until = async (done: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 200; i++) {
    if (await done()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('it never came')
}

/** SHOP_KEY on the Worker shop-old, and nothing else. */
async function shop() {
  await app('shop', 'shop-old')
  await key('SHOP_KEY')
  await place('w', 'SHOP_KEY', 'shop-old')
}
/** File key shop-webhook with a hand-written Pages place. */
async function webhook(over: Parameters<typeof place>[3] = {}) {
  await app('files', '')
  await key('shop-webhook', { app: 'files', where_kind: 'file', row: null })
  await place('p', 'shop-webhook', 'shop-site (Pages secret)', { kind: 'pages', ...over })
}

describe('when it looks', () => {
  it('leaves an outcome and a time on each Cloudflare place, and asks nothing again for 20 hours', async () => {
    await shop()
    await place('f', 'SHOP_KEY', 'C:\\keys\\shop.local', { kind: 'file', machine: 'desktop' })
    answers[W('shop-old')] = holds('SHOP_KEY')
    await look()
    const [f, w] = await all('SELECT id, on_cloudflare, on_cloudflare_at, cloudflare_asked_at, cloudflare_name, cloudflare_delete_at FROM places ORDER BY id')
    expect(w).toEqual({ id: 'w', on_cloudflare: 'there', on_cloudflare_at: expect.any(String), cloudflare_asked_at: expect.any(String), cloudflare_name: 'SHOP_KEY', cloudflare_delete_at: null })
    expect(Object.values(f!).slice(1)).toEqual([null, null, null, null, null])
    expect(calls).toHaveLength(1)

    await look(live, true)
    await run('UPDATE places SET cloudflare_asked_at = ? WHERE id = ?', ago(19 * HOUR), 'w')
    await look(live, true)
    expect(calls).toHaveLength(1)
    await run('UPDATE places SET cloudflare_asked_at = ? WHERE id = ?', ago(21 * HOUR), 'w')
    await look(live, true)
    expect(calls).toHaveLength(2)
  })

  it('looks once for two reports at once', async () => {
    await shop()
    answers[W('shop-old')] = holds('SHOP_KEY')
    await Promise.all([look(live, true), look(live, true)])
    expect(calls).toHaveLength(1)
  })

  it('does not look after a refused report or without a ctx, and an empty list of places is fine', async () => {
    await look()
    await shop()
    const ctx = createExecutionContext()
    expect((await report(ctx, { tests: 'no' })).status).toBe(400)
    await waitOnExecutionContext(ctx)
    expect((await report()).status).toBe(200)
    expect(calls).toEqual([])
    expect(await all('SELECT cloudflare_asked_at AS a FROM places')).toEqual([{ a: null }])
  })

  it('answers the report while Cloudflare is silent, and the same when the look works, fails or throws', async () => {
    await shop()
    const body = { tests: [{ app: 'shop', key: 'SHOP_KEY', env: 'prod', fingerprint: 'aaaaaaaa', state: 'works', at: ago(HOUR) }, 'x'] }
    const said = async (ctx?: ExecutionContext, on = live) => {
      const response = await report(ctx, body, on)
      return [response.status, [...response.headers], await response.text()]
    }
    const plain = await said()
    const silent = held(holds('SHOP_KEY'))
    for (const answer of [silent.answer, holds('SHOP_KEY'), fails(500), () => { throw new Error('down') }]) {
      answers[W('shop-old')] = answer
      await run('UPDATE places SET cloudflare_asked_at = NULL')
      const ctx = createExecutionContext()
      expect(await said(ctx)).toEqual(plain)
      silent.go()
      await waitOnExecutionContext(ctx)
    }
    // The look itself breaks: its first statement does.
    const DB = new Proxy(env.DB, {
      get: (db, name) => (name === 'prepare' ? (sql: string) => { if (sql.includes('SET cloudflare_asked_at')) throw new Error('D1 is away'); return db.prepare(sql) } : (db as any)[name].bind(db)),
    })
    const ctx = createExecutionContext()
    expect(await said(ctx, { ...live, DB } as Env)).toEqual(plain)
    await waitOnExecutionContext(ctx)
    expect(logged.filter((line) => line.includes('D1 is away'))).toHaveLength(1)
  })
})

describe('what it finds', () => {
  it('is gone without the Worker, the project or the name, and there with any entry of the name', async () => {
    await app('shop', 'shop-old')
    await app('site', 'shop-site', 'pages')
    await key('SHOP_KEY')
    await key('SITE_KEY', { app: 'site' })
    await place('w', 'SHOP_KEY', 'shop-old')
    await place('p', 'SITE_KEY', 'shop-site', { kind: 'pages' })
    const vars = (entry: unknown) => good({ deployment_configs: { production: { env_vars: { SITE_KEY: entry } }, preview: { env_vars: {} } } })
    const cases: [() => Answer, () => Answer, string][] = [
      [noWorker, noProject, 'gone'],
      ...['secrets_store_secret', 'secret_text', 'plain_text'].map(
        (type): [() => Answer, () => Answer, string] => [good({ bindings: [null, { name: 'SHOP_KEY', type }] }), vars({ type }), 'there'],
      ),
      [holds('OTHER'), project(['OTHER'], ['SITE_KEY']), 'gone'],
      [holds('SHOP_KEY'), project(['SITE_KEY']), 'there'],
      [holds(), vars(null), 'gone'],
      [holds('SHOP_KEY'), project(['SITE_KEY']), 'there'],
      [holds(), good({ deployment_configs: { production: { env_vars: null }, preview: {} } }), 'gone'],
    ]
    for (const [settings, pages, said] of cases) {
      answers = { [W('shop-old')]: settings, [P('shop-site')]: pages }
      await look()
      expect(await outcomes()).toEqual({ w: said, p: said })
    }
  })

  it('leaves what `listed` means alone', async () => {
    const at = { accountId: 'a', token: CF_TOKEN }
    const store = secretsStore({ ...at, storeId: 's' }, async () => good({ bindings: [{ name: 'K', type: 'secret_text' }] })())
    const pages = pagesProjects(at, 'production', async () => good({ deployment_configs: { production: { env_vars: { K: { type: 'plain_text' } } } } })())
    expect([await store.listed('shop', 'K'), await store.look('shop', 'K')]).toEqual([false, 'there'])
    expect([await pages.listed('shop', 'K'), await pages.look('shop', 'K')]).toEqual([false, 'there'])
    expect(await pages.look('shop', 'constructor')).toBe('no_name')
  })

  it('changes nothing without an answer, and still waits 20 hours', async () => {
    await app('shop', 'shop-old')
    await app('site', 'shop-site', 'pages')
    await key('SHOP_KEY')
    await key('SITE_KEY', { app: 'site' })
    for (const was of ['there', 'gone', null]) {
      await place(`w-${was}`, 'SHOP_KEY', `shop-${was}`)
      await place(`p-${was}`, 'SITE_KEY', `site-${was}`, { kind: 'pages' })
      await run('UPDATE places SET on_cloudflare = ? WHERE id IN (?, ?)', was, `w-${was}`, `p-${was}`)
    }
    const before = await outcomes()
    const silent: (() => Answer)[] = [
      fails(401, 10000), fails(403, 10000), fails(429, 971), fails(500, 10007), fails(404), fails(404, 7003), fails(404, 7000),
      () => new Response('<html>', { status: 404 }), () => new Response('<html>'), () => { throw new Error('network down') },
      good({}), good(null), good([]), good({ bindings: 'no', deployment_configs: null }), good({ deployment_configs: [] }), fails(200, 10007),
    ]
    for (const answer of silent) {
      for (const was of ['there', 'gone', null]) answers[W(`shop-${was}`)] = answers[P(`site-${was}`)] = answer
      calls = []
      await look()
      expect(calls).toHaveLength(6)
      await look(live, true)
      expect(calls).toHaveLength(6)
      expect(await outcomes()).toEqual(before)
    }
    expect(await lines()).toEqual([])
  })

  it('updates the Workers when Pages alone is refused', async () => {
    await shop()
    await webhook()
    await run("UPDATE places SET on_cloudflare = 'there' WHERE id = 'p'")
    answers = { [W('shop-old')]: noWorker, [P('shop-site')]: fails(403, 10000) }
    await look()
    expect(await outcomes()).toEqual({ w: 'gone', p: 'there' })
  })

  it('asks all side by side, and one that hangs is given up alone', async () => {
    looking.limitMs = 700
    await app('shop', 'shop-old')
    await key('SHOP_KEY')
    for (const n of [1, 2, 3, 4, 5]) {
      await place(`w${n}`, 'SHOP_KEY', `shop-${n}`)
      answers[W(`shop-${n}`)] = holds('SHOP_KEY')
    }
    let first = ''
    vi.stubGlobal('fetch', (url: string) => {
      const path = url.slice(CF.length)
      calls.push({ method: 'GET', path })
      first ||= path
      return path === first ? new Promise(() => {}) : Promise.resolve(answers[path]!())
    })
    await run("UPDATE places SET on_cloudflare = 'gone'")
    const ctx = createExecutionContext()
    await report(ctx)
    const count = async (o: string) => (await all('SELECT 1 FROM places WHERE on_cloudflare = ?', o)).length
    await until(async () => (await count('there')) === 4)
    expect(calls).toHaveLength(5)
    expect(logged.filter((line) => line.includes('no answer'))).toEqual([])
    await waitOnExecutionContext(ctx)
    expect(logged.filter((line) => line.includes('no answer'))).toHaveLength(1)
    expect([await count('there'), await count('gone')]).toEqual([4, 1])
    expect(await lines()).toEqual([])
  })
})

describe('what it asks for', () => {
  it('knows the Worker or project a place means', () => {
    const said = (kind: string, where_at: string) => cloudflareTarget({ kind, where_at })
    expect(said('worker', 'shop-old')).toEqual({ kind: 'worker', name: 'shop-old' })
    expect(said('worker', 'shop-old (by hand)')).toEqual({ kind: 'worker', name: 'shop-old' })
    expect(said('pages', 'shop-site')).toEqual({ kind: 'pages', name: 'shop-site' })
    for (const kind of ['pages', 'worker', 'host', 'file']) expect(said(kind, 'shop-site (Pages secret)')).toEqual({ kind: 'pages', name: 'shop-site' })
    expect(said('host', 'shop-old')).toBeNull()
    expect(said('pages', '(Pages secret)')).toBeNull()
  })

  it.each(['pages', 'worker', 'host'])('asks `shop-site (Pages secret)` of kind %s as the project, in its own environment', async (kind) => {
    await webhook({ kind })
    await place('d', 'shop-webhook', 'shop-site (Pages secret)', { kind, envName: 'dev' })
    answers[P('shop-site')] = project(['shop-webhook'])
    await look()
    expect(calls.map((call) => call.path)).toEqual([P('shop-site'), P('shop-site')])
    expect(await outcomes()).toEqual({ p: 'there', d: null })
    answers[P('shop-site')] = project([], ['shop-webhook'])
    await look()
    expect(await outcomes()).toEqual({ p: 'gone', d: 'there' })
    expect(await lines()).toMatchObject([{ env: 'prod', detail: 'the Pages project shop-site' }])
    expect(await all('SELECT DISTINCT where_at, kind FROM places')).toEqual([{ where_at: 'shop-site (Pages secret)', kind }])
  })

  it('does not ask for a place that names neither', async () => {
    await shop()
    await run("UPDATE places SET kind = 'host'")
    await look()
    expect([calls, await outcome('w')]).toEqual([[], null])
  })

  it('asks for the binding, else for a Cloudflare key its own name', async () => {
    await app('shop', 'shop-old')
    await key('SHOP_KEY', { binding: 'SHOP_BINDING' })
    await key('BARE_KEY', { binding: null })
    await place('w', 'SHOP_KEY', 'shop-old')
    await place('b', 'BARE_KEY', 'shop-old')
    answers[W('shop-old')] = holds('SHOP_BINDING', 'BARE_KEY')
    await look()
    expect(await outcomes()).toEqual({ w: 'there', b: 'there' })
    answers[W('shop-old')] = holds('SHOP_KEY')
    await run('UPDATE places SET cloudflare_name = NULL')
    await look()
    expect(await outcomes()).toEqual({ w: 'gone', b: 'gone' })
  })

  it("takes a file key's binding for the Worker it is of, and for no other place", async () => {
    await app('shop', 'shop-old')
    await key('SHOP_KEY', { where_kind: 'file' })
    await place('w', 'SHOP_KEY', 'shop-old')
    await place('p', 'SHOP_KEY', 'shop-site (Pages secret)', { kind: 'pages' })
    answers = { [W('shop-old')]: holds(), [P('shop-site')]: project(['SHOP_WEBHOOK_URL']) }
    await look()
    expect(await outcomes()).toEqual({ w: 'gone', p: null })
  })

  it('does not call a guessed name gone, until it was found there once', async () => {
    await webhook()
    const step = async (answer: () => Answer) => {
      answers[P('shop-site')] = answer
      await look()
      return [await outcome('p'), (await lines()).length]
    }
    expect(await step(project(['SHOP_WEBHOOK_URL']))).toEqual([null, 0])
    expect(await step(noProject)).toEqual(['gone', 1])
    expect(await step(project(['SHOP_WEBHOOK_URL']))).toEqual([null, 1])
    expect(await step(project(['shop-webhook']))).toEqual(['there', 1])
    expect(await step(project(['SHOP_WEBHOOK_URL']))).toEqual(['gone', 2])
    expect(await step(project(['SHOP_WEBHOOK_URL']))).toEqual(['gone', 2])
  })

  it('works on the stand-in too', async () => {
    const at = { appId: 'app_shop_api', name: 'MOCK_KEY', envs: ['prod'], value: VALUE }
    expect((await console_('/api/secrets', 'POST', at)).status).toBe(201)
    await look(env)
    expect(Object.values(await outcomes())).toEqual(['there'])
    await run('DELETE FROM mock_bindings')
    await look(env)
    expect(Object.values(await outcomes())).toEqual(['gone'])
  })
})

describe('History', () => {
  it('has one line each time a key goes missing, and none for a repeat', async () => {
    await shop()
    const counts: number[] = []
    for (const answer of [noWorker, noWorker, holds(), holds('SHOP_KEY'), holds(), noWorker]) {
      answers[W('shop-old')] = answer
      await look()
      counts.push((await lines()).length)
    }
    expect(counts).toEqual([1, 1, 1, 1, 2, 2])
    expect((await lines())[0]).toEqual({ name: 'SHOP_KEY', app_name: 'Shop', env: 'prod', action: 'check', state: 'failed', detail: 'the Worker shop-old', actor: 'Keystore' })
  })
})

describe('a save or a delete beside the look', () => {
  const made = async (envs = ['prod']) => {
    const response = await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'SAVED_KEY', envs, value: VALUE })
    return ((await response.json()) as { secret: { id: string } }).secret.id
  }
  const replace = (id: string) => console_('/api/secrets/' + id, 'PUT', { value: VALUE + 'x' })
  /** A look that is asking, its answer held back. */
  const asking = async (answer: () => Answer) => {
    const stopped = held(answer)
    answers[W('shop-api')] = stopped.answer
    const ctx = createExecutionContext()
    await report(ctx)
    await until(() => calls.length > 0)
    return async () => {
      stopped.go()
      await waitOnExecutionContext(ctx)
    }
  }

  it.each(['there', null, 'gone'])('keeps a replace that began before the look and landed during it, from %s', async (was) => {
    const id = await made()
    await run('UPDATE places SET on_cloudflare = ?, on_cloudflare_at = NULL', was)
    // Holds the replace between its start and its value on Cloudflare.
    let go = () => {}
    let sending = false
    const gate = new Promise<void>((resolve) => (go = resolve))
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        if (name !== 'prepare') return (db as any)[name].bind(db)
        return (sql: string) => {
          const statement = db.prepare(sql)
          if (!sql.startsWith('UPDATE mock_store')) return statement
          return { bind: (...binds: unknown[]) => ({ run: async () => (sending = true, await gate, statement.bind(...binds).run()) }) }
        }
      },
    })
    const replacing = console_('/api/secrets/' + id, 'PUT', { value: VALUE + 'x' }, { ...env, DB } as Env)
    await until(() => sending)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const finish = await asking(holds())
    go()
    expect((await replacing).status).toBe(200)
    await finish()
    const [row] = await all('SELECT on_cloudflare, on_cloudflare_at, checked_at, cloudflare_asked_at FROM places')
    expect(row!.on_cloudflare).toBe('there')
    expect(row!.checked_at < row!.cloudflare_asked_at).toBe(true)
    expect(await lines()).toEqual([])
  })

  it('turns gone into there at once when a replace is confirmed, on an old uat place that says dev too', async () => {
    const id = await made(['uat'])
    await run("UPDATE places SET env = 'dev', on_cloudflare = 'gone'")
    await replace(id)
    expect((await all('SELECT env, where_at, on_cloudflare AS o, cloudflare_name AS n FROM places ORDER BY env')).map((row) => Object.values(row))).toEqual([
      ['dev', 'shop-api-uat', 'there', 'SAVED_KEY'],
      ['uat', 'shop-api-uat', 'there', 'SAVED_KEY'],
    ])
  })

  it('clears only the environment of a Pages project that was saved, however its place is written', async () => {
    await app('site', 'shop-site', 'pages')
    const response = await console_('/api/secrets', 'POST', { appId: 'site', name: 'SITE_KEY', envs: ['prod'], value: VALUE })
    const id = ((await response.json()) as { secret: { id: string } }).secret.id
    await place('p', id, 'shop-site (Pages secret)', { kind: 'host' })
    await place('d', id, 'shop-site (Pages secret)', { kind: 'pages', envName: 'dev' })
    await place('o', id, 'shop-other (Pages secret)', { kind: 'pages' })
    await run("UPDATE places SET on_cloudflare = 'gone'")
    await replace(id)
    expect(await outcomes()).toMatchObject({ p: 'there', d: 'gone', o: 'gone' })
  })

  it('stays gone after a save Cloudflare did not list, and after a facts report', async () => {
    await shop()
    await run("UPDATE places SET on_cloudflare = 'gone', on_cloudflare_at = ?", ago(HOUR))
    answers = { [W('shop-old')]: holds(), '/secrets_store/stores/s/secrets': good([{ id: 'x', name: 'y' }]) }
    const response = await console_('/api/secrets/SHOP_KEY', 'PUT', { value: VALUE }, live)
    expect(((await response.json()) as { results: unknown }).results).toMatchObject([{ ok: false }])
    expect(await outcome('w')).toBe('gone')

    await webhook()
    await run("UPDATE places SET on_cloudflare = 'gone', on_cloudflare_at = ?", ago(HOUR))
    for (const checked_at of [undefined, '2020-01-01T00:00:00Z', '2030-01-01T00:00:00Z']) {
      const facts = await send('/api/agent/keys/facts', 'POST', {
        app: 'files', key: 'shop-webhook', env: 'prod', fingerprint: 'bbbbbbbb',
        details: 'A made-up webhook | the shop reads it | example.com | never | keystore',
        places: [{ kind: 'pages', where_at: 'shop-site (Pages secret)', machine: 'cloudflare', env: 'prod', fingerprint: 'bbbbbbbb', checked_at }],
      }, { authorization: 'Bearer ' + token })
      expect(facts.status, await facts.clone().text()).toBe(201)
      expect(await outcome('p')).toBe('gone')
    }
  })

  it('says nothing of a key deleted while Cloudflare was answering', async () => {
    const id = await made()
    await run('UPDATE places SET on_cloudflare = NULL, on_cloudflare_at = NULL')
    const finish = await asking(holds())
    // Its place too may stay behind.
    await run("UPDATE secrets SET deleted_at = ?, state = 'deleted' WHERE id = ?", ago(0), id)
    await finish()
    expect([Object.values(await outcomes()), await lines()]).toEqual([[null], []])
  })

  it('says nothing while a delete has the name off Cloudflare and the key still here', async () => {
    const id = await made()
    let removed = false
    let go = () => {}
    const gate = new Promise<void>((resolve) => (go = resolve))
    const DB = new Proxy(env.DB, {
      get: (db, name) => {
        if (name === 'batch') return async (statements: D1PreparedStatement[]) => ((removed = true), await gate, db.batch(statements))
        return (db as any)[name].bind(db)
      },
    })
    const deleting = console_('/api/secrets/' + id, 'DELETE', { confirm: 'SAVED_KEY' }, { ...env, DB } as Env)
    await until(async () => removed || !(await all('SELECT 1 FROM mock_bindings')).length)
    // The save is long ago, so only the delete holds the look back.
    await run('UPDATE places SET on_cloudflare_at = ?', ago(HOUR))
    answers[W('shop-api')] = holds()
    await look(live, true)
    expect(calls).toHaveLength(1)
    expect([Object.values(await outcomes()), await lines()]).toEqual([['there'], []])
    go()
    expect(await (await deleting).json()).toMatchObject({ deleted: true })
    expect([await all('SELECT * FROM places'), await lines()]).toEqual([[], []])
  })

  it('counts again 5 minutes after a delete that was refused', async () => {
    await shop()
    answers[W('shop-old')] = fails(403, 10000)
    await console_('/api/secrets/SHOP_KEY', 'DELETE', { confirm: 'SHOP_KEY' }, live)
    answers[W('shop-old')] = noWorker
    await look()
    expect(await outcome('w')).toBeNull()
    await run('UPDATE places SET cloudflare_delete_at = ?', ago(6 * 60_000))
    await look()
    expect(await outcome('w')).toBe('gone')
  })
})

describe('what leaves Keystore', () => {
  it('only reads on Cloudflare, and keeps the value and the token out of D1, replies and logs', async () => {
    await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'SAVED_KEY', envs: ['prod', 'dev'], value: VALUE })
    await webhook()
    answers = { [W('shop-api')]: () => { throw new Error(`refused Bearer ${CF_TOKEN}`) }, [W('shop-api-dev')]: noWorker, [P('shop-site')]: fails(403, 10000) }
    await look()
    expect(calls).toHaveLength(3)
    expect(calls.every((call) => call.method === 'GET')).toBe(true)
    const tables = (await all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'")).map((row) => row.name)
    const everything = [...logged, await (await console_('/api/keys')).text(), await (await console_('/api/bootstrap')).text()]
    for (const table of tables) everything.push(JSON.stringify(await all(`SELECT * FROM ${table}`)))
    for (const text of everything) for (const kept of [VALUE, CF_TOKEN]) expect(text).not.toContain(kept)
  })

  it('gives the console the outcome of a Cloudflare place, and no other new column of any place', async () => {
    await shop()
    await place('f', 'SHOP_KEY', 'C:\\keys\\shop.local', { kind: 'file', machine: 'desktop' })
    const read = async () => {
      const list = ((await (await console_('/api/keys')).json()) as any).keys[0].places
      const one = ((await (await console_('/api/keys/SHOP_KEY')).json()) as any).key.places
      expect(one).toEqual(list)
      return Object.fromEntries(list.map((entry: any) => [entry.id, entry]))
    }
    expect((await read()).w.on_cloudflare).toBeNull()
    answers[W('shop-old')] = noWorker
    await look()
    const { w, f } = await read()
    expect(w.on_cloudflare).toBe('gone')
    expect(f).not.toHaveProperty('on_cloudflare')
    for (const column of ['on_cloudflare_at', 'cloudflare_asked_at', 'cloudflare_name', 'cloudflare_delete_at']) for (const entry of [w, f]) expect(entry).not.toHaveProperty(column)
  })
})

describe('the whole way', () => {
  /** What he and an agent see of each key: its row's warnings, its page's sentences, the agent door's word per Cloudflare place, its History lines. */
  const seen = async () => {
    const { keys } = (await (await console_('/api/keys')).json()) as { keys: ConsoleKey[] }
    const door = (await (await send('/api/agent/keys', 'GET', undefined, { authorization: 'Bearer ' + token })).json()) as { keys: { name: string; places: { on_cloudflare?: string | null }[] }[] }
    const history = await lines()
    return Object.fromEntries(
      keyRows(keys, []).map(({ key: one, warnings }) => [
        one.key,
        [warnings, problems(one, null), door.keys.find((k) => k.name === one.key)!.places.map((p) => p.on_cloudflare), history.filter((line) => line.name === one.key).map((line) => line.detail)],
      ]),
    )
  }
  const gone = (script: string) => [['Not found on Cloudflare'], [`The Worker ${script} on Cloudflare no longer has this key.`], ['gone'], [`the Worker ${script}`]]
  const back = (script: string) => [[], [], ['there'], [`the Worker ${script}`]]
  const quiet = [[], [], [null], []]

  /** A report came in while Cloudflare had no Worker shop-old, and shop-new without its key's name. */
  beforeEach(async () => {
    await shop()
    await app('new', 'shop-new')
    await key('NEW_KEY', { app: 'new' })
    await place('n', 'NEW_KEY', 'shop-new')
    await webhook()
    answers = { [W('shop-old')]: noWorker, [W('shop-new')]: holds('OTHER'), [P('shop-site')]: project(['SHOP_WEBHOOK_URL']) }
    await look()
    expect(await seen()).toEqual({ SHOP_KEY: gone('shop-old'), NEW_KEY: gone('shop-new'), 'shop-webhook': quiet })
  })

  it('shows a key gone from Cloudflare everywhere, until the next look finds it', async () => {
    answers[W('shop-old')] = holds('SHOP_KEY')
    answers[W('shop-new')] = holds('OTHER', 'NEW_KEY')
    await look()
    expect(await seen()).toEqual({ SHOP_KEY: back('shop-old'), NEW_KEY: back('shop-new'), 'shop-webhook': quiet })
  })

  describe('a place an agent puts right', () => {
    const old = { kind: 'pages', where_at: 'shop-site (Pages secret)', machine: 'cloudflare', env: 'prod' }
    const right = { ...old, where_at: 'new-site' }
    const facts = async (over: Record<string, unknown>) => {
      const response = await send('/api/agent/keys/facts', 'POST', { app: 'files', key: 'shop-webhook', env: 'prod', details: 'A made-up webhook | the shop reads it | example.com | never | keystore', ...over }, { authorization: 'Bearer ' + token })
      return [response.status, (await response.json()) as Record<string, unknown>] as const
    }
    const listed = () => all("SELECT where_at, env, on_cloudflare AS o FROM places WHERE secret_id = 'shop-webhook' ORDER BY where_at, env")
    beforeEach(async () => {
      answers[P('shop-site')] = noProject
      answers[P('new-site')] = project(['shop-webhook'])
      await look()
      expect((await seen())['shop-webhook']).toEqual([['Not found on Cloudflare'], ['The Pages project shop-site in Live on Cloudflare no longer has this key.'], ['gone'], ['the Pages project shop-site']])
    })

    it('loses its warning and its sentence at once, and the next look asks for the right one only', async () => {
      // As an agent does it: the entry it read at the door goes back as it is.
      const door = (await (await send('/api/agent/keys?q=webhook', 'GET', undefined, { authorization: 'Bearer ' + token })).json()) as { keys: { places: unknown[] }[] }
      const report = { places: [right], remove: door.keys[0]!.places }
      expect(await facts(report)).toEqual([201, { id: 'shop-webhook', places: 1, removed: 1 }])
      expect((await seen())['shop-webhook']).toEqual([[], [], [null], ['the Pages project shop-site']])
      calls = []
      await look()
      expect(calls.map((call) => call.path)).not.toContain(P('shop-site'))
      expect((await seen())['shop-webhook']).toEqual([[], [], ['there'], ['the Pages project shop-site']])
      // Sent twice, it does no harm.
      expect(await facts(report)).toMatchObject([201, { removed: 0 }])
      expect(await listed()).toEqual([{ where_at: 'new-site', env: 'prod', o: 'there' }])
    })

    it('may be recorded first and the wrong one removed later, in its own environment only', async () => {
      expect(await facts({ places: [right, { ...old, env: 'dev' }] })).toMatchObject([201, { places: 2 }])
      await look()
      expect(await facts({ remove: [old] })).toMatchObject([201, { removed: 1 }])
      expect(await listed()).toEqual([{ where_at: 'new-site', env: 'prod', o: 'there' }, { where_at: old.where_at, env: 'dev', o: 'gone' }])
      await run("UPDATE places SET env = 'uat' WHERE env = 'dev'")
      expect(await facts({ remove: [{ ...old, env: 'dev' }] })).toMatchObject([201, { removed: 0 }])
      expect(await facts({ remove: [{ ...old, env: 'uat' }] })).toMatchObject([201, { removed: 1 }])
    })

    it('goes only when Cloudflare said it is gone, and a refused report changes nothing', async () => {
      await facts({ places: [right] })
      await place('file', 'shop-webhook', 'C:\\keys\\hook.local', { kind: 'file', machine: 'desktop' })
      await look()
      const before = await all('SELECT * FROM places ORDER BY id')
      const refused = async (over: Record<string, unknown>, why: string) => {
        const [status, { error }] = await facts({ places: [{ ...right, where_at: 'other-site' }], ...over })
        expect([status, error]).toEqual([400, expect.stringContaining(why)])
        expect(await all('SELECT * FROM places ORDER BY id')).toEqual(before)
      }
      await refused({ remove: [old, right] }, 'gone from new-site')
      await refused({ remove: [{ kind: 'file', where_at: 'C:\\keys\\hook.local', machine: 'desktop', env: 'prod' }] }, 'on cloudflare')
      await refused({ remove: [{ ...old, env: undefined }] }, 'environment')
      await refused({ remove: 'all' }, 'list')
      await refused({ places: [old], remove: [old] }, 'recorded and removed')
      // Another key's place is not this one's, and a key Keystore saves on Cloudflare is not corrected here.
      expect(await facts({ remove: [{ kind: 'worker', where_at: 'shop-old', machine: 'cloudflare', env: 'prod' }] })).toMatchObject([201, { removed: 0 }])
      expect((await facts({ app: 'shop', key: 'SHOP_KEY', remove: [{ kind: 'worker', where_at: 'shop-old', machine: 'cloudflare', env: 'prod' }] }))[0]).toBe(400)
      expect(await outcome('w')).toBe('gone')
    })

    it('stays when it is the only one, or when Keystore saves the key there', async () => {
      expect(await facts({ remove: [old] })).toEqual([400, { error: expect.stringContaining('only place') }])
      await run("UPDATE apps SET kind = 'pages', worker = 'shop-site' WHERE id = 'files'")
      await run("INSERT INTO secret_envs (secret_id, env, state, binding) VALUES ('shop-webhook', 'prod', 'in_cloudflare', 'shop-webhook')")
      expect(await facts({ places: [right], remove: [old] })).toEqual([400, { error: expect.stringContaining('itself saves') }])
      expect(await listed()).toEqual([{ where_at: old.where_at, env: 'prod', o: 'gone' }])
      await run("UPDATE secret_envs SET env = 'dev' WHERE secret_id = 'shop-webhook'")
      expect(await facts({ places: [right], remove: [old] })).toMatchObject([201, { removed: 1 }])
    })
  })

  it('or until a replace there is confirmed, for that key alone', async () => {
    const response = await console_('/api/secrets/SHOP_KEY', 'PUT', { value: VALUE })
    expect(((await response.json()) as { results: unknown }).results).toMatchObject([{ ok: true }])
    expect(await seen()).toEqual({ SHOP_KEY: back('shop-old'), NEW_KEY: gone('shop-new'), 'shop-webhook': quiet })
  })
})
