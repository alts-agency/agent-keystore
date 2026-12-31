import { beforeEach, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiActivity, ApiTokenMinted } from '../shared/types'
import type { ConsoleKey } from '../src/lib/console-types'

// The daily test's report: it writes the test of files on record and nothing else. Through the real Worker and a real D1.
const BASE = 'http://keystore.test'
const ROUTE = '/api/agent/keys/tests'
const VALUE = 'sk-made-up-1234567890abcdef'
const DETAILS = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const DEC = (day: string) => `2026-12-${day}T00:00:00.000Z`

let token = ''
beforeEach(async () => {
  listing.waitMs = 0
  token = await mint({ name: 'daily' })
})

const call = (path: string, method: string, body: unknown, headers: Record<string, string>, db = env.DB) =>
  worker.fetch(
    new Request(BASE + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
    { ...env, DB: db },
  )
async function good(response: Response) {
  const text = await response.text()
  expect(response.status, text).toBeLessThan(300)
  return JSON.parse(text) as any
}
const console_ = async (path: string, method = 'GET', body?: unknown) => good(await call(path, method, body, { origin: BASE }))
const agent = (path: string, body: unknown, db?: D1Database, by = token) => call(path, 'POST', body, { authorization: 'Bearer ' + by }, db)
async function mint(body: Record<string, unknown>) {
  return ((await console_('/api/tokens', 'POST', body)) as ApiTokenMinted).token
}

const facts = async (key: string, envName: string, fingerprint: string, over: Record<string, unknown> = {}) =>
  good(await agent('/api/agent/keys/facts', {
    app: 'shop', key, env: envName, provider: 'openrouter', details: DETAILS, length: 20,
    places: [{ kind: 'file', where_at: `C:\\Users\\anna\\keys\\${envName}\\${key}.local`, machine: 'desktop', env: envName, fingerprint }], ...over,
  }))
const both = async () => {
  await facts('two', 'dev', 'aaaaaaaa')
  await facts('two', 'prod', 'bbbbbbbb')
}
const report = (envName: string, fingerprint: string, state: string, at: string, over: Record<string, unknown> = {}) =>
  ({ app: 'shop', key: 'two', env: envName, fingerprint, state, at, ...over })
const send = async (...tests: unknown[]) => good(await agent(ROUTE, { tests }))
const verdicts = async (name = 'two') =>
  Object.fromEntries(((await console_('/api/keys')).keys as ConsoleKey[]).find((k) => k.key === name)!.places.map((p) => [p.env, [p.test!.state, p.test!.at]]))
const lines = async () => ((await console_('/api/bootstrap')).activity as ApiActivity[]).filter((a) => a.action === 'test')
const table = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, unknown>>()).results

describe('the daily test reports', () => {
  it('turns the refused file red with one line, and works again with one', async () => {
    await both()
    expect(await send(report('prod', 'bbbbbbbb', 'refused', DEC('10')))).toEqual({ taken: 1, left: [] })
    expect(await verdicts()).toEqual({ dev: ['unverified', null], prod: ['refused', DEC('10')] })
    expect(await lines()).toEqual([
      expect.objectContaining({ name: 'two', appName: 'Shop', env: 'prod', state: 'failed', detail: 'Refused by OpenRouter', actor: 'agent:daily' }),
    ])
    expect((await send(report('prod', 'bbbbbbbb', 'refused', DEC('10')))).taken).toBe(1)
    expect((await send(report('prod', 'bbbbbbbb', 'refused', DEC('11')))).taken).toBe(1)
    expect((await verdicts()).prod).toEqual(['refused', DEC('11')])
    await send(report('dev', 'aaaaaaaa', 'works', DEC('12')))
    expect(await verdicts()).toEqual({ dev: ['works', DEC('12')], prod: ['refused', DEC('11')] })
    expect(await lines()).toHaveLength(1)
    await send(report('prod', 'bbbbbbbb', 'works', DEC('13')))
    expect((await verdicts()).prod).toEqual(['works', DEC('13')])
    expect((await lines()).map((l) => [l.state, l.detail])).toEqual([['ok', 'Works again'], ['failed', 'Refused by OpenRouter']])
  })

  it('says the provider when none is recorded', async () => {
    await facts('plain', 'dev', 'aaaaaaaa', { provider: undefined })
    await send(report('dev', 'aaaaaaaa', 'refused', DEC('10'), { key: 'plain' }))
    expect((await lines())[0].detail).toBe('Refused by the provider')
  })

  it('names each report it leaves out, and changes nothing but the good one', async () => {
    await both()
    await facts('gone', 'dev', 'cccccccc')
    await env.DB.prepare("UPDATE secrets SET deleted_at = '2026-12-01T00:00:00Z' WHERE name = 'gone'").run()
    await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'CLOUD', envs: ['prod'], value: VALUE, details: DETAILS })
    await send(report('dev', 'aaaaaaaa', 'works', DEC('10')))
    const state = async () => [
      await table('SELECT * FROM apps ORDER BY id'),
      await table('SELECT * FROM secrets ORDER BY id'),
      await table('SELECT id, secret_id, kind, where_at, machine, env, fingerprint, checked_at FROM places ORDER BY id'),
      await table('SELECT * FROM secret_envs'),
    ]
    const before = await state()
    const answer = await send(
      report('prod', '99999999', 'refused', DEC('11')),
      report('dev', 'aaaaaaaa', 'refused', DEC('11'), { key: 'nobody' }),
      report('dev', 'aaaaaaaa', 'refused', DEC('11'), { app: 'nowhere' }),
      report('dev', 'cccccccc', 'refused', DEC('11'), { key: 'gone' }),
      report('prod', 'aaaaaaaa', 'refused', DEC('11'), { app: 'shop-api', key: 'CLOUD' }),
      report('dev', 'aaaaaaaa', 'no_answer', DEC('11')),
      report('dev', 'aaaaaaaa', 'refused', DEC('09')),
      report('qa', 'aaaaaaaa', 'refused', DEC('11')),
      report('prod', 'bbbbbbbb', 'works', DEC('11')),
    )
    expect(answer).toEqual({
      taken: 1,
      left: [
        { app: 'shop', key: 'two', env: 'prod', reason: 'the test was of another value than the file holds' },
        { app: 'shop', key: 'nobody', env: 'dev', reason: 'no such key in that app' },
        { app: 'nowhere', key: 'two', env: 'dev', reason: 'no such key in that app' },
        { app: 'shop', key: 'gone', env: 'dev', reason: 'no such key in that app' },
        { app: 'shop-api', key: 'CLOUD', env: 'prod', reason: 'that key lives in Cloudflare, not in files' },
        { app: 'shop', key: 'two', env: 'dev', reason: 'no answer does not replace works or refused' },
        { app: 'shop', key: 'two', env: 'dev', reason: 'it is older than the test held' },
        { app: 'shop', key: 'two', env: 'qa', reason: 'an environment is dev or prod' },
      ],
    })
    expect(await state()).toEqual(before)
    expect(await verdicts()).toEqual({ dev: ['works', DEC('10')], prod: ['works', DEC('11')] })
    expect(await lines()).toEqual([])
  })

  it('leaves out what is malformed or ahead of the clock without repeating it, and never touches a Cloudflare copy', async () => {
    await facts('two', 'dev', 'aaaaaaaa', { places: [
      { kind: 'file', where_at: 'C:\\two', machine: 'desktop', env: 'dev', fingerprint: 'aaaaaaaa' },
      { kind: 'worker', where_at: 'shop', machine: 'cloudflare', env: 'prod', fingerprint: 'aaaaaaaa' },
    ] })
    const answer = await send(
      null, 'text', [], {},
      report('dev', VALUE, 'works', DEC('10')),
      report('dev', 'aaaaaaaa', VALUE, DEC('10')),
      report('dev', 'aaaaaaaa', 'unverified', DEC('10')),
      report('dev', 'aaaaaaaa', 'works', VALUE),
      report('dev', 'aaaaaaaa', 'works', '2026-12-10T00:00:00'),
      report('dev', 'aaaaaaaa', 'works', '2026-13-40T00:00:00Z'),
      report('dev', 'aaaaaaaa', 'works', new Date(Date.now() + 11 * 60_000).toISOString()),
      report('prod', 'aaaaaaaa', 'refused', DEC('10')),
    )
    expect(answer.taken).toBe(0)
    expect(answer.left).toHaveLength(12)
    expect(answer.left[0]).toEqual({ app: null, key: null, env: null, reason: 'a report is an object' })
    expect(answer.left[10].reason).toBe('that time is in the future')
    expect(answer.left[11].reason).toBe('that key has no file of that environment')
    expect(JSON.stringify(answer)).not.toMatch(new RegExp(VALUE + '|aaaaaaaa'))
    expect(await table('SELECT * FROM places WHERE test_state IS NOT NULL')).toEqual([])
    expect(JSON.stringify([await table('SELECT * FROM pushes'), await table('SELECT * FROM places'), await table('SELECT * FROM failures')])).not.toContain(VALUE)
    // A clock a little ahead and Python's way to write a time are fine.
    const soon = new Date(Date.now() + 5 * 60_000).toISOString().replace('Z', '123+00:00')
    expect((await send(report('dev', 'aaaaaaaa', 'works', soon))).taken).toBe(1)
  })

  it('counts the newer of two in one call, in any order, and works before no answer', async () => {
    await both()
    const older = report('prod', 'bbbbbbbb', 'works', DEC('10'))
    const newer = report('prod', 'bbbbbbbb', 'refused', DEC('11'))
    const answer = await send(newer, older, report('dev', 'aaaaaaaa', 'works', DEC('10')), report('dev', 'aaaaaaaa', 'no_answer', DEC('11')))
    expect(answer.taken).toBe(2)
    expect(answer.left.map((l: any) => [l.env, l.reason])).toEqual([
      ['prod', 'another report in this call is as new or newer'],
      ['dev', 'no answer does not replace works or refused'],
    ])
    expect(await verdicts()).toEqual({ dev: ['works', DEC('10')], prod: ['refused', DEC('11')] })
    expect(await lines()).toHaveLength(1)
  })

  it('is for every file of the environment that holds the value, with one line', async () => {
    await facts('two', 'dev', 'aaaaaaaa', { places: [
      { kind: 'file', where_at: 'C:\\two', machine: 'desktop', env: 'dev', fingerprint: 'aaaaaaaa' },
      { kind: 'env_file', where_at: 'C:\\shop\\.env', machine: 'laptop', env: 'dev', fingerprint: 'aaaaaaaa' },
      { kind: 'env_file', where_at: 'C:\\old\\.env', machine: 'laptop', env: 'dev', fingerprint: 'dddddddd' },
    ] })
    await send(report('dev', 'aaaaaaaa', 'refused', DEC('10')))
    expect((await table('SELECT fingerprint, test_state FROM places ORDER BY fingerprint')).map((p) => p.test_state)).toEqual(['refused', 'refused', null])
    expect(await lines()).toHaveLength(1)
  })

  it('takes 200 with as many statements as 5, and refuses 201, no list and a list that is none', async () => {
    const app = (await facts('k0', 'dev', 'aaaaaaaa')).id
    await env.DB.batch(Array.from({ length: 199 }, (_, i) => [
      env.DB.prepare(
        `INSERT INTO secrets (id, app_id, name, preview, fingerprint, length, state, created_at, updated_at, where_kind)
         SELECT ?1, app_id, ?1, preview, fingerprint, length, state, created_at, updated_at, where_kind FROM secrets WHERE id = ?2`,
      ).bind('k' + (i + 1), app),
      env.DB.prepare("INSERT INTO places (id, secret_id, kind, where_at, machine, env, fingerprint) VALUES (?1, ?1, 'file', ?1, 'desktop', 'dev', 'aaaaaaaa')").bind('k' + (i + 1)),
    ]).flat())
    const many = (n: number, at: string) => Array.from({ length: n }, (_, i) => report('dev', 'aaaaaaaa', 'refused', at, { key: 'k' + i }))
    let statements = 0
    const counted = new Proxy(env.DB, {
      get(db, name) {
        if (name === 'prepare') return (sql: string) => (statements++, db.prepare(sql))
        const own = Reflect.get(db, name)
        return typeof own === 'function' ? own.bind(db) : own
      },
    })
    const cost = async (n: number, at: string) => {
      statements = 0
      expect(await good(await agent(ROUTE, { tests: many(n, at) }, counted))).toEqual({ taken: n, left: [] })
      return statements
    }
    const few = await cost(5, DEC('10'))
    expect(few).toBeGreaterThan(0)
    expect(await cost(200, DEC('11'))).toBe(few)
    expect(await table("SELECT COUNT(*) AS n FROM places WHERE test_state = 'refused'")).toEqual([{ n: 200 }])
    const before = await table('SELECT * FROM places')
    for (const body of [{ tests: many(201, DEC('12')) }, {}, { tests: {} }, { tests: 'works' }]) {
      const response = await agent(ROUTE, body)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'tests are a list of at most 200' })
    }
    expect(await table('SELECT * FROM places')).toEqual(before)
    expect(await send()).toEqual({ taken: 0, left: [] })
  })

  it('leaves one line of two equal calls at the same moment', async () => {
    await both()
    const same = report('prod', 'bbbbbbbb', 'refused', DEC('10'))
    expect((await Promise.all([send(same), send(same)])).map((a) => a.taken)).toEqual([1, 1])
    expect(await lines()).toHaveLength(1)
  })

  it('opens to an agent token only', async () => {
    await both()
    const body = { tests: [report('prod', 'bbbbbbbb', 'refused', DEC('10'))] }
    const app = await mint({ name: 'probe', appId: 'app_shop_api' })
    expect((await call(ROUTE, 'POST', body, { origin: BASE })).status).toBe(401)
    expect((await agent(ROUTE, body, undefined, 'ks_' + '0'.repeat(48))).status).toBe(401)
    expect((await agent(ROUTE, body, undefined, app)).status).toBe(401)
    expect((await verdicts()).prod).toEqual(['unverified', null])
  })
})
