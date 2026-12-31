import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import { recordFailure, routeOf, whyOf } from '../worker/failures'
import source from '../worker/index.ts?raw'
import type { ApiTokenMinted } from '../shared/types'

// Keystore keeps a short record of its own failures, without a key, a place or a person in it.
const BASE = 'http://keystore.test'
const VALUE = 'sk-made-up-value-1234567890'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const SENTENCE = { error: 'something failed on our side' }
const ID = 'req_0b9f6c1e-77aa-4a51-9d3e-5f2f3c1d2e4b'

const logged: string[] = []
beforeEach(() => {
  logged.length = 0
  listing.waitMs = 0
  for (const kind of ['log', 'error'] as const) vi.spyOn(console, kind).mockImplementation((...said) => void logged.push(said.join(' ')))
})
afterEach(() => {
  vi.restoreAllMocks()
})

const all = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, any>>()).results
const rows = () => all('SELECT place, why FROM failures ORDER BY rowid')
/** The real database, but a statement that matches fails with this message. */
const broken = (match: RegExp, message = 'the database is away') =>
  ({
    ...env,
    DB: {
      prepare: (sql: string) => {
        if (match.test(sql)) throw new Error(message)
        return env.DB.prepare(sql)
      },
      batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
    } as unknown as D1Database,
  }) as typeof env
const send = (path: string, method = 'GET', body?: unknown, on = env, headers: Record<string, string> = HEADERS) =>
  worker.fetch(new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), on)
async function bearer(appId?: string) {
  const { token } = (await (await send('/api/tokens', 'POST', { name: 'ask', appId })).json()) as ApiTokenMinted
  return { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
}
const ANY = /^(?!.*(agent_tokens|failures))/s

describe('a failure on our side', () => {
  it('answers as before and leaves one row, with the route without its id', async () => {
    const answer = await send(`/api/requests/${ID}/save`, 'POST', { values: { SHOP_KEY: VALUE } }, broken(/requests/, `no row "${VALUE}" of SHOP_KEY`))
    expect([answer.status, await answer.json()]).toEqual([500, SENTENCE])
    expect(await all('SELECT * FROM failures')).toEqual([
      { at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), place: 'POST /api/requests/<id>/save', why: 'Error: no row … of …' },
    ])
    expect(logged.filter((line) => line.includes('"event":"error"'))).toHaveLength(1)
    expect(logged.join()).toContain(`/api/requests/${ID}/save`)
  })

  it('records a save of a request, a claim not released and the daily look by their short names', async () => {
    const agent = await bearer()
    const asked = await send('/api/agent/requests', 'POST', {
      app: 'shop-api', key: 'SHOP_KEY', env: 'prod', where: 'cloudflare', why: 'The shop needs it.', steps: ['Create an API key'], paid: false,
      provider: 'xAI', provider_page: 'https://console.x.ai/keys', asked_by: { machine: 'desktop', agent: 'Claude', session: '01a1f873' },
      details: 'The shop key | the shop reads it | x.ai account Anna | never | keystore',
    }, env, agent)
    const made = (await asked.json()) as any
    expect(asked.status, JSON.stringify(made)).toBe(201)
    const saved = await send(`/api/requests/${made.id}/save`, 'POST', { values: { SHOP_KEY: VALUE } }, broken(/INTO name_claims/))
    expect(await saved.json()).toMatchObject({ ok: false, ...SENTENCE })
    expect((await send('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'SHOP_KEY', envs: ['prod'], value: VALUE }, broken(/^DELETE FROM name_claims/))).status).toBe(201)
    const later: Promise<unknown>[] = []
    const ctx = { waitUntil: (work: Promise<unknown>) => void later.push(work), passThroughOnException() {} } as unknown as ExecutionContext
    const look = (on: typeof env) => worker.fetch(new Request(BASE + '/api/agent/keys/tests', { method: 'POST', headers: agent, body: '{"tests":[]}' }), on, ctx)
    expect((await look(broken(/SET cloudflare_asked_at/))).status).toBe(200)
    // And one place of the look, whose own write fails.
    expect((await look(broken(/SET on_cloudflare = \?4/))).status).toBe(200)
    await Promise.all(later)
    expect(await rows()).toEqual(['request-save', 'claim-release', 'on-cloudflare', 'on-cloudflare'].map((place) => ({ place, why: 'Error: the database is away' })))
  })

  it('writes nothing for a BadRequest, a 401, a 403 and a 404', async () => {
    const agent = await bearer()
    const statuses = [
      await send('/api/secrets', 'POST', {}),
      await send(`/api/requests/${ID}/save`, 'POST', {}),
      await send('/api/agent/keys', 'GET', undefined, env, {}),
      await send('/api/secrets', 'POST', {}, env, { origin: 'http://elsewhere.test' }),
      await send('/api/nothing/' + ID),
      await send('/api/agent/deletes/' + ID, 'GET', undefined, env, agent),
    ].map((answer) => answer.status)
    expect(statuses).toEqual([400, 400, 401, 403, 404, 404])
    expect(await rows()).toEqual([])
  })

  it('answers the same when the record cannot be written, and the log line stays', async () => {
    for (const on of [broken(/requests/), broken(/requests|failures/), broken(/requests|INSERT INTO failures/)]) {
      const answer = await send('/api/requests', 'GET', undefined, on)
      expect([answer.status, await answer.json()]).toEqual([500, SENTENCE])
    }
    expect(await rows()).toHaveLength(1)
    expect(logged.filter((line) => line.includes('"event":"error"'))).toHaveLength(3)
    await expect(recordFailure(undefined as unknown as D1Database, 'on-cloudflare', new Error('x'))).resolves.toBeUndefined()
  })

  it('drops the rows older than 30 days as a new one is written', async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    await env.DB.prepare("INSERT INTO failures (at, place, why) VALUES (?, 'old', ''), (?, 'kept', '')").bind(ago(30.01), ago(29.99)).run()
    await recordFailure(env.DB, 'on-cloudflare', new Error('late'))
    expect((await rows()).map((row) => row.place)).toEqual(['kept', 'on-cloudflare'])
  })
})

describe('the place', () => {
  it('is the route for every route there is', async () => {
    const agent = await bearer()
    const app = await bearer('app_shop_api')
    const literal = [...source.matchAll(/method === '([A-Z]+)' && url\.pathname === '([^']+)'/g)].map(([, method, path]) => `${method} ${path}`)
    expect(literal.length).toBeGreaterThan(15)
    for (const route of literal) expect(routeOf(...(route.split(' ') as [string, string]))).toBe(route)
    const withId = [
      'PUT /api/agent/secrets/<id>', 'GET /api/agent/requests/<id>', 'POST /api/agent/requests/<id>/progress', 'POST /api/agent/requests/<id>/result',
      'GET /api/agent/deletes/<id>', 'POST /api/agent/deletes/<id>/result', 'POST /api/secrets/<id>/clone', 'PUT /api/secrets/<id>', 'PATCH /api/secrets/<id>',
      'DELETE /api/secrets/<id>', 'POST /api/requests/<id>/save', 'POST /api/requests/<id>/cancel', 'POST /api/requests/<id>/dismiss',
      'POST /api/requests/groups/<id>/choose', 'POST /api/requests/groups/<id>/cancel', 'POST /api/requests/groups/<id>/dismiss', 'GET /api/keys/<id>',
      'POST /api/keys/<id>/replace', 'POST /api/keys/<id>/delete', 'DELETE /api/tokens/<id>', 'GET /api/app/recipes',
    ]
    const body = { label: 'x', value: VALUE, state: 'saved', tested: 'x', gone: [], env: 'prod', done: 1, steps: ['a'], envs: ['prod'] }
    for (const route of withId) {
      const [method, path] = route.split(' ')
      const headers = path.startsWith('/api/agent/') ? agent : path.startsWith('/api/app/') ? app : HEADERS
      await env.DB.exec('DELETE FROM failures')
      const answer = await send(path.replace('<id>', ID), method, method === 'GET' ? undefined : body, broken(route.includes('tokens') ? /FROM agent_tokens/ : ANY), headers)
      expect([route, answer.status, (await rows()).map((row) => row.place)]).toEqual([route, 500, [route]])
    }
  })

  it('is `other route` for a path it does not know, never the path', () => {
    for (const path of ['/api/requests/SHOP_KEY', '/api/keys/a/b', '/api/keys/shop%20key', '/api/keys/', '/api/', '']) expect(routeOf('GET', path)).toBe('other route')
    expect(routeOf('PURGE', '/api/keys')).toBe('other route')
  })
})

describe('why', () => {
  const why = (message: string) => whyOf(new Error(message))

  it('names no key, place, id or value', async () => {
    const message = `could not save "shop key" as SHOP_LIVE_KEY for ${ID} with '${VALUE}' at C:\\Users\\anna\\my keys\\shop.local`
    const answer = await send('/api/keys', 'GET', undefined, broken(ANY, message))
    expect(answer.status).toBe(500)
    const [row] = await rows()
    for (const kept of ['shop', 'SHOP', 'req_', '0b9f', 'sk-', 'made-up', VALUE, 'anna', 'keys\\', '.local']) expect(row.why).not.toContain(kept)
    expect(row).toEqual({ place: 'GET /api/keys', why: 'Error: could not save … at …' })
  })

  it.each([
    ['the key SHOP_LIVE_KEY and TOKEN are taken', 'the key … and … are taken'],
    ['refused Bearer abc123DEF456 from 10.0.0.1 after 3 tries', 'refused Bearer … from … after … tries'],
    ['mail anna@example.com or see https://shop.example.com/a?b=c now', 'mail … or see …'],
    ['cannot open /home/anna/my old keys/shop file', 'cannot open …'],
    ['`shop`, “shop” and ‘shop’ are gone', '… are gone'],
    ['never closed "shop key', 'never closed …'],
    ['one "shop" and "two shop', 'one … and …'],
    ['Unexpected token \'s\', "say "shop" it\'s" is not valid JSON', 'Unexpected token … is not valid …'],
    ['token=shop secret:shop shop-api shop.dev', '…'],
    ['Cloudflare has no Pages project called shop', 'Cloudflare has no Pages project called …'],
    ["Cloudflare's store already has an entry called SHOP__KEY__PROD, and Keystore cannot tell whether it is this key's. Check it", "Cloudflare's store already has an entry called … and Keystore cannot tell whether it is this key's. Check it"],
    ['D1_ERROR: no such table: requests: SQLITE_ERROR', '… no such table: requests: …'],
    ['Cloudflare could not be reached: fetch failed', 'Cloudflare could not be reached: fetch failed'],
  ])('%s', (message, words) => {
    expect(why(message)).toBe(`Error: ${words}`.slice(0, 120).trim())
  })

  it('has the kind first, is the same for the same fault, and is 120 characters at most', () => {
    expect(whyOf(new TypeError('x is not a function'))).toBe('TypeError: x is not a function')
    expect(whyOf('a thrown "shop"')).toBe('unknown:')
    expect(whyOf(null)).toBe('unknown:')
    expect(whyOf(Object.assign(new Error('late'), { name: 'SHOP_KEY' }))).toBe('Error: late')
    expect(why('no answer for "a" in 12 ms')).toBe(why('no answer for "b c" in 3456 ms'))
    expect(why('so many words '.repeat(50))).toHaveLength(120)
  })
})
