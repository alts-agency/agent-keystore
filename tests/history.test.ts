import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiBootstrap, ApiTokenMinted } from '../shared/types'

// History gets one line for every file key and every ask that ended, and reads do not write.
const BASE = 'http://keystore.test'
const VALUE = 'sk-history-1234567890abcdef'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const ASKER = 'Claude on the desktop'
const WHY = 'Ben makes images.'
const DETAILS = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'

beforeAll(() => {
  listing.waitMs = 0
})

const console_ = (path: string, method = 'GET', body?: unknown, on: typeof env = env) =>
  worker.fetch(new Request(BASE + path, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) }), on)

let token = ''
async function agent(path: string, method = 'GET', body?: unknown, on: typeof env = env) {
  if (!token) token = ((await (await console_('/api/tokens', 'POST', { name: 'ask' })).json()) as ApiTokenMinted).token
  return worker.fetch(
    new Request(BASE + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    on,
  )
}
// setup.ts wipes the tokens before each test.
beforeEach(() => {
  token = ''
})

const ask = async (over: Record<string, unknown> = {}) => {
  const response = await agent('/api/agent/requests', 'POST', {
    key: 'benkey',
    app: 'ben-local',
    env: 'dev',
    where: 'file',
    why: WHY,
    details: DETAILS,
    asked_by: { machine: 'desktop', agent: 'Claude' },
    ...over,
  })
  expect(response.status).toBe(201)
  return ((await response.json()) as { id: string }).id
}

const at = (where_at: string, fingerprint: string) => ({ kind: 'file', where_at, machine: 'desktop', env: 'dev', fingerprint })
const facts = async (over: Record<string, unknown> = {}) => {
  const response = await agent('/api/agent/keys/facts', 'POST', {
    app: 'ben-local',
    key: 'benkey',
    env: 'dev',
    details: DETAILS,
    length: 20,
    places: [at('C:/a', 'aaaaaaaa')],
    ...over,
  })
  expect(response.status).toBe(201)
}
const result = async (id: string, over: Record<string, unknown> = {}) => {
  const response = await agent(`/api/agent/requests/${id}/result`, 'POST', {
    state: 'saved',
    result: { length: 20, fingerprint: 'aaaaaaaa', tested: 'no test' },
    places: [at('C:/a', 'aaaaaaaa')],
    ...over,
  })
  expect(response.status).toBe(200)
}

interface Line {
  secret_id: string | null
  name: string
  app_name: string
  env: string | null
  action: string
  state: string
  detail: string | null
  actor: string
}
const lines = async () =>
  (await env.DB.prepare("SELECT secret_id, name, app_name, env, action, state, detail, actor FROM pushes WHERE action <> 'app' ORDER BY id").all<Line>()).results
const short = async () => (await lines()).map((l) => [l.action, l.state, l.detail, l.actor])

const past = (ms: number) => new Date(Date.now() - ms).toISOString()
const overdue = () => env.DB.prepare("UPDATE requests SET expires_at = ? WHERE state = 'waiting'").bind(past(1000)).run()
const HOUR = 3_600_000

describe('a file key leaves a line', () => {
  it('is added once, and a report that changes nothing adds none', async () => {
    await facts()
    await facts()
    await facts({ details: DETAILS.replace('smoke', 'other'), test: { state: 'works' }, places: [at('C:/a', 'aaaaaaaa'), at('C:/b', 'aaaaaaaa')] })
    expect(await lines()).toEqual([
      expect.objectContaining({ name: 'benkey', app_name: 'Ben Local', env: 'dev', action: 'create', state: 'ok', detail: null, actor: 'agent:ask' }),
    ])
  })

  it('is replaced when a place takes another fingerprint', async () => {
    await facts()
    await facts({ places: [at('C:/a', 'bbbbbbbb')] })
    await facts({ places: [at('C:/a', 'bbbbbbbb')] })
    expect((await lines()).map((l) => l.action)).toEqual(['create', 'replace'])
  })

  it('leaves one line for one save, though the result is followed by the facts', async () => {
    const id = await ask()
    await result(id)
    await facts({ request: id, places: [at('C:/a', 'aaaaaaaa'), at('C:/b', 'aaaaaaaa')] })
    expect(await short()).toEqual([['create', 'ok', WHY, ASKER]])

    const again = await ask()
    await result(again, { result: { length: 20, fingerprint: 'bbbbbbbb' }, places: [at('C:/a', 'bbbbbbbb')] })
    await facts({ request: again, places: [at('C:/a', 'bbbbbbbb'), at('C:/b', 'bbbbbbbb')] })
    expect((await short()).slice(1)).toEqual([['replace', 'ok', WHY, ASKER]])
  })

  it('leaves the line when the result was lost and the facts end the ask', async () => {
    const id = await ask()
    await facts({ request: id })
    expect(await short()).toEqual([['create', 'ok', WHY, ASKER]])
    expect(await (await agent('/api/agent/requests/' + id)).json()).toMatchObject({ state: 'saved' })
  })

  it('leaves one line when two results arrive at once', async () => {
    await facts()
    const id = await ask()
    const body = { state: 'saved', result: { length: 20 }, places: [at('C:/a', 'bbbbbbbb')] }
    const path = `/api/agent/requests/${id}/result`
    await Promise.all([agent(path, 'POST', body), agent(path, 'POST', body)])
    expect((await lines()).map((l) => l.action)).toEqual(['create', 'replace'])
  })

  it('names the asker on the line of a project the ask added', async () => {
    await ask()
    expect(await env.DB.prepare("SELECT actor FROM pushes WHERE action = 'app'").first()).toEqual({ actor: ASKER })
  })
})

describe('an ask that ended without a key leaves a line', () => {
  const dismiss = (id: string) => console_(`/api/requests/${id}/dismiss`, 'POST', {})
  const cancel = (id: string) => console_(`/api/requests/${id}/cancel`, 'POST', {})
  const fail = (id: string) => agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed', error: 'xAI refused the key' })

  it('expired: one line however many calls find it, and dismissing adds none', async () => {
    const id = await ask()
    await overdue()
    await Promise.all([console_('/api/requests'), console_('/api/requests'), agent('/api/agent/requests/' + id)])
    await dismiss(id)
    expect(await lines()).toEqual([
      { secret_id: null, name: 'benkey', app_name: 'Ben Local', env: 'dev', action: 'ask', state: 'expired', detail: WHY, actor: ASKER },
    ])
  })

  it('expired shows in History with no console poll before it', async () => {
    await ask()
    await overdue()
    const data = (await (await console_('/api/bootstrap')).json()) as ApiBootstrap
    expect(data.activity.filter((a) => a.action === 'ask')).toHaveLength(1)
  })

  it('cancelled: one line from two cancels at once', async () => {
    const id = await ask()
    await Promise.all([cancel(id), cancel(id)])
    expect(await short()).toEqual([['ask', 'cancelled', WHY, ASKER]])
  })

  it('failed: one line with the reason when dismissed, none from a second dismiss or a later cancel', async () => {
    const id = await ask()
    await fail(id)
    expect(await lines()).toEqual([])
    await Promise.all([dismiss(id), dismiss(id)])
    await cancel(id)
    expect(await short()).toEqual([['ask', 'failed', 'xAI refused the key', ASKER]])
  })

  it('failed: one line when it runs out, then none from a dismiss', async () => {
    const id = await ask()
    await fail(id)
    await env.DB.prepare('UPDATE requests SET updated_at = ?').bind(past(25 * HOUR)).run()
    const listed = (await (await console_('/api/requests')).json()) as { requests: unknown[] }
    expect(listed.requests).toEqual([])
    await console_('/api/requests')
    await dismiss(id)
    expect(await short()).toEqual([['ask', 'failed', 'xAI refused the key', ASKER]])
  })

  it('replaced by the same ask: none', async () => {
    await ask()
    await ask()
    expect(await lines()).toEqual([])
  })

  it('a Cloudflare ask that was saved leaves only the key line, by the asker', async () => {
    const id = await ask({ app: 'shop-api', key: 'CF_KEY', where: 'cloudflare' })
    await console_(`/api/requests/${id}/save`, 'POST', { values: { CF_KEY: VALUE } })
    const made = await lines()
    expect(made.map((l) => [l.action, l.state, l.actor])).toEqual([['create', 'ok', ASKER]])
    expect(JSON.stringify(made)).not.toContain(VALUE)
  })

  it('a refused Cloudflare push leaves the key line and no second one', async () => {
    const id = await ask({ app: 'shop-api', key: 'CF_KEY', where: 'cloudflare' })
    await env.DB.exec("CREATE TRIGGER refuse BEFORE INSERT ON mock_bindings BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
    try {
      await console_(`/api/requests/${id}/save`, 'POST', { values: { CF_KEY: VALUE } })
    } finally {
      await env.DB.exec('DROP TRIGGER refuse')
    }
    await dismiss(id)
    expect((await lines()).map((l) => [l.action, l.state, l.actor])).toEqual([['create', 'failed', ASKER]])
  })
})

describe('a value new to its environment', () => {
  const inEnv = (fingerprint: string, envName: string, where_at = 'C:/' + envName) => ({ env: envName, places: [{ ...at(where_at, fingerprint), env: envName }] })
  const actions = async () => (await lines()).map((l) => `${l.action} ${l.env} by ${l.actor}`)

  it('registering the prod file of a key known in dev is an add', async () => {
    await facts()
    await facts(inEnv('bbbbbbbb', 'prod'))
    expect(await actions()).toEqual(['create dev by agent:ask', 'create prod by agent:ask'])
  })

  it('another value for the same environment at a new path is a replace', async () => {
    await facts()
    await facts(inEnv('cccccccc', 'dev', 'D:/moved'))
    expect(await actions()).toEqual(['create dev by agent:ask', 'replace dev by agent:ask'])
  })

  it('a place that gets its first fingerprint is no replace', async () => {
    const bare = { places: [{ kind: 'file', where_at: 'C:/a', machine: 'desktop', env: 'dev' }] }
    await facts(bare)
    await facts()
    expect(await actions()).toEqual(['create dev by agent:ask'])
  })

  it('a Cloudflare ask for a key pushed before rows had a binding is a replace', async () => {
    const save = async () => {
      const id = await ask({ app: 'shop-api', key: 'CF_KEY', where: 'cloudflare' })
      await console_(`/api/requests/${id}/save`, 'POST', { values: { CF_KEY: VALUE } })
    }
    await save()
    await env.DB.prepare('UPDATE secret_envs SET binding = NULL').run()
    await save()
    expect((await lines()).map((l) => l.action)).toEqual(['create', 'replace'])
  })

  it('a first prod value from a file ask is added, not replaced', async () => {
    await result(await ask())
    await result(await ask({ env: 'prod' }), inEnv('bbbbbbbb', 'prod'))
    expect(await actions()).toEqual([`create dev by ${ASKER}`, `create prod by ${ASKER}`])
  })

  it('a first prod value from a Cloudflare ask is added, also after a push that failed', async () => {
    const save = async (envName: string) => {
      const id = await ask({ app: 'shop-api', key: 'CF_KEY', where: 'cloudflare', env: envName })
      await console_(`/api/requests/${id}/save`, 'POST', { values: { CF_KEY: VALUE } })
      return id
    }
    await save('dev')
    await env.DB.exec("CREATE TRIGGER refuse BEFORE INSERT ON mock_bindings BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
    let id = ''
    try {
      id = await save('prod')
    } finally {
      await env.DB.exec('DROP TRIGGER refuse')
    }
    await console_(`/api/requests/${id}/save`, 'POST', { values: { CF_KEY: VALUE } })
    await save('prod')
    expect((await lines()).map((l) => `${l.action} ${l.state} ${l.env}`)).toEqual(['create ok dev', 'create failed prod', 'create ok prod', 'replace ok prod'])
  })
})

describe('an ask that ended while the laptop saved', () => {
  const list = () => console_('/api/requests')

  it('expired: the key line is by who asked, once', async () => {
    const id = await ask()
    await overdue()
    await list()
    await facts({ request: id })
    await facts({ request: id })
    expect((await short()).slice(1)).toEqual([['create', 'ok', WHY, ASKER]])
  })

  it('the laptop slept in a save: the ask ends saved, and no line says it was not', async () => {
    const id = await ask()
    await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking', 'Storing'] })
    await env.DB.prepare('UPDATE requests SET updated_at = ?').bind(past(HOUR)).run()
    await list()
    await facts({ request: id })
    await console_(`/api/requests/${id}/dismiss`, 'POST', {})
    expect(await short()).toEqual([['create', 'ok', WHY, ASKER]])
    expect(await env.DB.prepare('SELECT state FROM requests').first()).toEqual({ state: 'saved' })
  })
})

describe('one line each, however two calls cross', () => {
  const dismiss = (id: string) => console_(`/api/requests/${id}/dismiss`, 'POST', {})
  const progress = (id: string, on: typeof env = env) => agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking', 'Storing'] }, on)
  const hang = (id: string) =>
    env.DB.prepare('UPDATE requests SET asked_at = ?, updated_at = ? WHERE id = ?').bind(past(HOUR + 60_000), past(HOUR), id).run()

  it('a file ask that hung keeps its line though a second ask for the key was saved meanwhile', async () => {
    const first = await ask()
    await progress(first)
    await result(await ask())
    await hang(first)
    await console_('/api/requests')
    await dismiss(first)
    expect((await lines()).map((l) => `${l.action} ${l.state}`)).toEqual(['create ok', 'ask failed'])
  })

  it('a Cloudflare ask that hung keeps its line though a second ask for the key was saved meanwhile', async () => {
    const over = { app: 'shop-api', key: 'CF_KEY', where: 'cloudflare' }
    const first = await ask(over)
    // Claimed by a save that never came back.
    await env.DB.prepare("UPDATE requests SET state = 'saving', progress = ? WHERE id = ?")
      .bind(JSON.stringify({ done: 1, steps: ['Checking'], at: past(1000) }), first)
      .run()
    // The second save waits until the first is given up (one save of a place at a time).
    await hang(first)
    await console_('/api/requests')
    await console_(`/api/requests/${await ask(over)}/save`, 'POST', { values: { CF_KEY: VALUE } })
    // The second ask ended the first, and left its line.
    expect((await lines()).map((l) => `${l.action} ${l.state}`)).toEqual(['ask failed', 'create ok'])
  })

  it('a cancel that lands inside the first progress report stands', async () => {
    const id = await ask()
    let done = false
    const DB = new Proxy(env.DB, {
      get(db, key) {
        if (key === 'prepare') {
          return (text: string) => {
            const statement = db.prepare(text)
            if (!text.startsWith('UPDATE requests SET state = ?')) return statement
            return {
              bind: (...values: unknown[]) => ({
                run: async () => {
                  if (!done) await console_(`/api/requests/${id}/cancel`, 'POST', {})
                  done = true
                  return statement.bind(...values).run()
                },
              }),
            }
          }
        }
        const value = Reflect.get(db, key)
        return typeof value === 'function' ? value.bind(db) : value
      },
    })
    // The laptop stops only on a 400: told nothing, it would write the key file Anna just refused.
    expect((await progress(id, { ...env, DB })).status).toBe(400)
    expect(done).toBe(true)
    expect((await lines()).map((l) => `${l.action} ${l.state}`)).toEqual(['ask cancelled'])
    expect(await env.DB.prepare('SELECT state FROM requests').first()).toEqual({ state: 'cancelled' })
  })

  it('a failure dismissed later is dated when it failed', async () => {
    const id = await ask()
    await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed', error: 'xAI refused the key' })
    const failedAt = past(HOUR)
    await env.DB.prepare('UPDATE requests SET updated_at = ?').bind(failedAt).run()
    await dismiss(id)
    expect(await env.DB.prepare("SELECT at FROM pushes WHERE action = 'ask'").first()).toEqual({ at: failedAt })
  })
})

describe('History', () => {
  it('shows the last 100 lines', async () => {
    const line = env.DB.prepare("INSERT INTO pushes (name, app_name, action, state, actor, at) VALUES ('K', 'A', 'create', 'ok', 'x', ?)")
    await env.DB.batch(Array.from({ length: 105 }, (_, i) => line.bind(past(i * 1000))))
    expect(((await (await console_('/api/bootstrap')).json()) as ApiBootstrap).activity).toHaveLength(100)
  })
})

describe('reads do not write', () => {
  /** Every statement the Worker runs, through `batch` or alone. */
  function counted() {
    const sql: string[] = []
    const DB = new Proxy(env.DB, {
      get(db, key) {
        if (key === 'prepare') {
          return (text: string) => {
            sql.push(text.trim())
            return db.prepare(text)
          }
        }
        const value = Reflect.get(db, key)
        return typeof value === 'function' ? value.bind(db) : value
      },
    })
    return { sql, on: { ...env, DB } }
  }

  it('asks the database twice and writes nothing while nothing is overdue', async () => {
    await ask()
    await env.DB.prepare("UPDATE requests SET state = 'saved', updated_at = ?").bind(past(2 * HOUR)).run()
    const { sql, on } = counted()
    await console_('/api/requests', 'GET', undefined, on)
    expect(sql.filter((s) => !s.startsWith('SELECT'))).toEqual([])
    expect(sql).toHaveLength(2)
  })

  it('clears old finished asks when a new ask is made', async () => {
    await ask({ key: 'old' })
    await env.DB.prepare("UPDATE requests SET state = 'saved', updated_at = ?").bind(past(2 * HOUR)).run()
    await ask()
    expect((await env.DB.prepare('SELECT key FROM requests').all()).results).toEqual([{ key: 'benkey' }])
  })

  it('does not show an expired ask older than a day, though it is still on record', async () => {
    await ask()
    await env.DB.prepare("UPDATE requests SET state = 'expired', updated_at = ?").bind(past(25 * HOUR)).run()
    expect(((await (await console_('/api/requests')).json()) as { requests: unknown[] }).requests).toEqual([])
  })
})

describe('a newer ask for the same key and environment', () => {
  it('ends an older one that failed, so its card cannot overwrite the newer key', async () => {
    const first = await ask()
    await agent(`/api/agent/requests/${first}/result`, 'POST', { state: 'failed', error: 'The desktop did not confirm the save.' })
    const second = await ask()
    const steps = { done: 1, steps: ['Checking'] }
    expect((await agent(`/api/agent/requests/${first}/progress`, 'POST', steps)).status).toBe(400)
    expect((await agent(`/api/agent/requests/${second}/progress`, 'POST', steps)).status).toBe(200)
    expect(((await (await agent(`/api/agent/requests/${first}`)).json()) as { state: string; open: boolean })).toMatchObject({ state: 'cancelled', open: false })
    expect(await short()).toEqual([['ask', 'failed', 'The desktop did not confirm the save.', ASKER]])
  })
})

describe("a project an agent's first file key makes", () => {
  it('is named in readable words and keeps its slug', async () => {
    await facts({ app: 'tv-guide' })
    expect(await env.DB.prepare("SELECT name, slug FROM apps WHERE slug = 'tv-guide'").first()).toEqual({ name: 'Tv Guide', slug: 'tv-guide' })
  })
})
