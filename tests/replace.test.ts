import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiSecretResult, ApiTokenMinted } from '../shared/types'
import oneSpelling from '../worker/migrations/0011_one_spelling.sql?raw'

// Replacing a key is a group of requests, one per environment that holds it.
const BASE = 'http://keystore.test'
const OLD = 'sk-old-value-1234567890'
const NEW = 'sk-new-value-0987654321-longer'
const DETAILS = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const ME = 'you@localhost'
const WHY = 'The key expires soon.'
const file = (envName: string, name = 'benkey') => `C:\\Users\\anna\\keys\\${envName}\\${name}.local`

const logs: string[] = []
const replies: string[] = []
beforeAll(() => {
  listing.waitMs = 0
})

let token = ''
beforeEach(() => {
  token = ''
  logs.length = replies.length = 0
  for (const name of ['log', 'error', 'warn'] as const) vi.spyOn(console, name).mockImplementation((...args) => void logs.push(args.join(' ')))
})

/** No value, old or new, in D1, in any reply or in any log line. */
afterEach(async () => {
  let all = logs.join('\n') + replies.join('\n')
  for (const table of ['apps', 'secrets', 'secret_envs', 'pushes', 'requests', 'places', 'name_claims', 'deletes', 'failures']) {
    all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
  }
  vi.restoreAllMocks()
  expect(all).not.toContain(OLD)
  expect(all).not.toContain(NEW)
})

async function send(path: string, method: string, body: unknown, headers: Record<string, string>) {
  const response = await worker.fetch(new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
  const text = await response.text()
  replies.push(text)
  return { status: response.status, body: JSON.parse(text) as any }
}
const console_ = (path: string, method = 'GET', body?: unknown) => send(path, method, body, HEADERS)
async function agent(path: string, method = 'GET', body?: unknown) {
  if (!token) token = ((await console_('/api/tokens', 'POST', { name: 'ask' })).body as ApiTokenMinted).token
  return send(path, method, body, { authorization: 'Bearer ' + token, 'content-type': 'application/json' })
}

async function cloudKey(envs = ['prod', 'uat']) {
  const made = await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'TEST_KEY', envs, value: OLD, provider: 'xAI', details: DETAILS })
  return (made.body as ApiSecretResult).secret.id
}

/** A file key with a key file per environment on the desktop, and one more place that is changed elsewhere. */
async function fileKey() {
  const at = (envName: string, where_at: string, machine = 'desktop') => ({ kind: 'file', where_at, machine, env: envName, fingerprint: 'aaaaaaaa' })
  for (const envName of ['dev', 'prod']) {
    const places = [at(envName, file(envName))]
    if (envName === 'dev') places.push(at('dev', 'C:/Users/anna/code/radio/.env', 'laptop'))
    const made = await agent('/api/agent/keys/facts', 'POST', { app: 'ben-local', key: 'benkey', env: envName, details: DETAILS, length: 20, places, provider: 'OpenAI' })
    expect(made.status).toBe(201)
  }
  return (await env.DB.prepare("SELECT id FROM secrets WHERE name = 'benkey'").first<{ id: string }>())!.id
}

const askReplace = (over: Record<string, unknown> = {}) =>
  agent('/api/agent/requests', 'POST', {
    kind: 'replace',
    app: 'shop-api',
    key: 'TEST_KEY',
    why: WHY,
    asked_by: { machine: 'desktop', agent: 'Claude' },
    ...over,
  })
const askNew = (over: Record<string, unknown> = {}) =>
  agent('/api/agent/requests', 'POST', { app: 'shop-api', key: 'TEST_KEY', env: 'prod', where: 'cloudflare', why: WHY, details: DETAILS, ...over })

const rows = async () => (await console_('/api/requests')).body.requests as Array<Record<string, any>>
const rowOf = async (group: string, envName: string) =>
  (await env.DB.prepare('SELECT id FROM requests WHERE group_id = ? AND env = ?').bind(group, envName).first<{ id: string }>())!.id
const stateOf = async (id: string) => (await agent('/api/agent/requests/' + id)).body
const save = async (id: string, value = NEW) => console_(`/api/requests/${id}/save`, 'POST', { values: { TEST_KEY: value } })
const choose = (group: string, envs: string[]) => console_(`/api/requests/groups/${group}/choose`, 'POST', { envs })
const cancel = (group: string) => console_(`/api/requests/groups/${group}/cancel`, 'POST')
const lines = async () =>
  (await env.DB.prepare("SELECT env, action, state, actor, detail FROM pushes WHERE action IN ('replace', 'ask') ORDER BY id").all<Record<string, any>>()).results
const late = () => env.DB.prepare("UPDATE requests SET expires_at = '2000-01-01T00:00:00Z' WHERE state = 'waiting'").run()
const report = (id: string, path: 'progress' | 'result', body: unknown) => agent(`/api/agent/requests/${id}/${path}`, 'POST', body)
const saved = (envName: string) => ({
  state: 'saved',
  result: { length: NEW.length, fingerprint: 'bbbbbbbb', tested: 'works' },
  places: [{ kind: 'file', where_at: file(envName), machine: 'desktop', env: envName, fingerprint: 'bbbbbbbb' }],
})

describe('the migration', () => {
  it('gives an old insert, which names neither column, kind new and no group', async () => {
    await env.DB.prepare(
      "INSERT INTO requests (id, app_id, key, env, where_to, asked_at, expires_at, state, updated_at) VALUES ('old', 'app_shop_api', 'K', 'dev', 'file', 'a', 'b', 'saved', 'c')",
    ).run()
    expect(await env.DB.prepare("SELECT kind, group_id, ticked FROM requests WHERE id = 'old'").first()).toEqual({ kind: 'new', group_id: null, ticked: 1 })
  })
})

describe('an agent asks for a replace', () => {
  it('makes one row per environment the Cloudflare key is held in, answered by one id', async () => {
    await cloudKey()
    const made = await askReplace()
    expect(made.status).toBe(201)
    const listed = await rows()
    expect(listed.map((r) => [r.env, r.kind, r.group_id, r.where, r.ticked, r.provider, r.why])).toEqual([
      ['PROD', 'replace', made.body.id, 'cloudflare', true, 'xAI', WHY],
      ['UAT', 'replace', made.body.id, 'cloudflare', true, 'xAI', WHY],
    ])
    expect(await stateOf(made.body.id)).toMatchObject({
      state: 'waiting',
      kind: 'replace',
      key: 'TEST_KEY',
      app: 'shop-api',
      why: WHY,
      details: DETAILS,
      envs: [
        { env: 'prod', state: 'waiting', result: null, error: null, chosen: true },
        { env: 'uat', state: 'waiting', result: null, error: null, chosen: true },
      ],
    })
  })

  it('ticks only the places asked for, and reads uat among them', async () => {
    await cloudKey()
    await askReplace({ envs: ['prod'] })
    expect((await rows()).map((r) => [r.env, r.ticked])).toEqual([['PROD', true], ['UAT', false]])
  })

  it('makes a row per key file in the desktop keys folder and names every other place as changed elsewhere', async () => {
    await fileKey()
    const made = await askReplace({ app: 'ben-local', key: 'benkey' })
    expect(made.status).toBe(201)
    const listed = (await console_('/api/requests')).body
    expect(listed.requests.map((r: any) => [r.env, r.where])).toEqual([['PROD', 'file'], ['DEV', 'file']])
    expect(listed.groups).toHaveLength(1)
    expect(listed.groups[0]).toMatchObject({ id: made.body.id, short: null, details: DETAILS, provider: 'OpenAI' })
    expect(listed.groups[0].places.map((p: any) => [p.env, p.machine, p.elsewhere])).toEqual(
      expect.arrayContaining([['dev', 'desktop', false], ['prod', 'desktop', false], ['dev', 'laptop', true]]),
    )
    // The laptop reads the row it saves in today's shape.
    const row = await rowOf(made.body.id, 'dev')
    expect(await stateOf(row)).toMatchObject({ state: 'waiting', where: 'file', key: 'benkey', env: 'dev', place: { env: 'dev' } })
  })

  it('refuses in one sentence what cannot be replaced', async () => {
    await cloudKey()
    await agent('/api/agent/keys/facts', 'POST', {
      app: 'ben-local', key: 'token', env: 'dev', details: DETAILS, length: 20,
      places: [{ kind: 'file', where_at: 'C:/Users/anna/other/token.txt', machine: 'desktop', env: 'dev', fingerprint: 'aaaaaaaa' }],
    })
    for (const [over, words] of [
      [{ key: 'NOPE' }, /no such key/],
      [{ app: 'ben-local', key: 'token' }, /no place of that key can be replaced/],
      [{ envs: ['dev'] }, /that key is not in dev/],
      [{ envs: ['prod', 'dev'] }, /that key is not in dev/],
      [{ kind: 'swap' }, /kind is new or replace/],
      [{ why: '' }, /why is needed/],
    ] as const) {
      const response = await askReplace(over)
      expect(response.status, JSON.stringify(over)).toBe(400)
      expect(response.body.error).toMatch(words)
    }
    expect(await rows()).toEqual([])
  })
})

describe('Anna starts a replace', () => {
  it('opens the same group for 60 minutes, asked by nobody, and a second press returns it', async () => {
    const id = await cloudKey()
    const made = await console_(`/api/keys/${id}/replace`, 'POST')
    expect(made.status).toBe(201)
    const again = await console_(`/api/keys/${id}/replace`, 'POST')
    expect(again.status).toBe(200)
    expect(again.body.id).toBe(made.body.id)
    const listed = await rows()
    expect(listed).toHaveLength(2)
    expect(listed[0]).toMatchObject({ kind: 'replace', why: null, asked_by: { machine: '', agent: '', session: '' } })
    expect(listed[0].expires_at - listed[0].asked_at).toBe(3600)
  })

  it('refuses a key that is not there, at the console door only', async () => {
    expect((await console_('/api/keys/sec_none/replace', 'POST')).status).toBe(400)
    expect((await agent('/api/keys/sec_none/replace', 'POST')).status).toBe(401)
  })
})

describe('ticks and cancel', () => {
  it('keeps the current key where a row is left out, and needs one that stays', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    expect((await choose(made, [])).status).toBe(400)
    expect((await choose(made, ['dev'])).status).toBe(400)
    expect((await choose(made, ['prod'])).status).toBe(200)
    expect((await rows()).map((r) => [r.env, r.state, r.ticked])).toEqual([['PROD', 'waiting', true], ['UAT', 'cancelled', false]])
    // Ticked again before saving.
    expect((await choose(made, ['prod', 'uat'])).status).toBe(200)
    expect((await rows()).map((r) => [r.env, r.state, r.ticked])).toEqual([['PROD', 'waiting', true], ['UAT', 'waiting', true]])
  })

  it('cancel ends every open row, and a second one is refused', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    expect((await cancel(made)).status).toBe(200)
    expect((await stateOf(made)).state).toBe('cancelled')
    expect((await cancel(made)).status).toBe(400)
    expect((await cancel('nope')).status).toBe(400)
  })
})

describe('each place has its own state', () => {
  it('is saving while one is left and saved when every chosen place took it', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    expect((await stateOf(made)).state).toBe('saving')
    // The whole group stays listed until it has ended.
    await env.DB.prepare("UPDATE requests SET updated_at = '2000-01-01T00:00:00Z' WHERE state = 'saved'").run()
    expect((await rows()).map((r) => r.state)).toEqual(['saved', 'waiting'])
    await save(await rowOf(made, 'uat'))
    const done = await stateOf(made)
    expect(done.state).toBe('saved')
    expect(done.envs.map((e: any) => [e.env, e.state, e.result.length])).toEqual([['prod', 'saved', NEW.length], ['uat', 'saved', NEW.length]])
  })

  it('is failed when one place did not take it, and that place can be saved again', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    await env.DB.exec("CREATE TRIGGER refuse BEFORE UPDATE ON mock_store BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
    await save(await rowOf(made, 'uat'))
    await env.DB.exec('DROP TRIGGER refuse')
    const failed = await stateOf(made)
    expect(failed.state).toBe('failed')
    expect(failed.envs[1]).toMatchObject({ env: 'uat', state: 'failed', error: expect.any(String) })
    await save(await rowOf(made, 'uat'))
    expect((await stateOf(made)).state).toBe('saved')
  })

  it('does not make a key that was deleted after the ask', async () => {
    const id = await cloudKey()
    const made = (await askReplace()).body.id
    await env.DB.prepare("UPDATE secrets SET deleted_at = '2026-12-01T00:00:00Z' WHERE id = ?").bind(id).run()
    const answered = await save(await rowOf(made, 'prod'))
    expect(answered.body).toMatchObject({ ok: false, error: expect.stringMatching(/no such key/) })
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM secrets').first<{ n: number }>())!.n).toBe(1)
  })
})

describe('asked again', () => {
  const states = async () => (await env.DB.prepare('SELECT kind, env, state FROM requests ORDER BY rowid').all()).results.map((r: any) => `${r.kind} ${r.env} ${r.state}`)

  it('a newer ask of either kind ends the older open group as a whole, and rows of one group stand', async () => {
    await cloudKey()
    await askReplace()
    expect(await states()).toEqual(['replace prod waiting', 'replace uat waiting'])
    await askNew()
    expect(await states()).toEqual(['replace prod cancelled', 'replace uat cancelled', 'new prod waiting'])
    await askReplace()
    expect((await states()).slice(2)).toEqual(['new prod cancelled', 'replace prod waiting', 'replace uat waiting'])
  })

  it('ends a group with a failed place too', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await env.DB.prepare("UPDATE requests SET state = 'failed' WHERE id = ?").bind(await rowOf(made, 'uat')).run()
    await askReplace()
    expect((await stateOf(made)).envs.map((e: any) => e.state)).toEqual(['cancelled', 'cancelled'])
  })
})

describe('History', () => {
  it('writes a Replaced line per place that took it, by the agent', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await choose(made, ['prod'])
    await save(await rowOf(made, 'prod'))
    await late()
    await console_('/api/requests')
    expect((await lines()).map((l) => [l.env, l.action, l.state, l.actor])).toEqual([['prod', 'replace', 'ok', 'Claude on the desktop']])
  })

  it('writes Anna’s email for their own, in Cloudflare and in files', async () => {
    const id = await cloudKey()
    const made = (await console_(`/api/keys/${id}/replace`, 'POST')).body.id
    await save(await rowOf(made, 'prod'))
    await fileKey()
    const fileId = (await env.DB.prepare("SELECT id FROM secrets WHERE name = 'benkey'").first<{ id: string }>())!.id
    const own = (await console_(`/api/keys/${fileId}/replace`, 'POST')).body.id
    await env.DB.prepare("DELETE FROM pushes").run()
    await report(await rowOf(own, 'dev'), 'result', saved('dev'))
    expect((await lines()).map((l) => [l.env, l.action, l.actor])).toEqual([['dev', 'replace', ME]])
    expect((await env.DB.prepare("SELECT actor FROM pushes WHERE name = 'TEST_KEY'").all()).results).toEqual([])
  })

  it('writes Anna’s email on the line of their own Cloudflare replace', async () => {
    const id = await cloudKey(['prod'])
    const made = (await console_(`/api/keys/${id}/replace`, 'POST')).body.id
    await save(await rowOf(made, 'prod'))
    expect((await lines()).map((l) => [l.action, l.actor])).toEqual([['replace', ME]])
  })

  it('writes one line for a group nobody answered, one for a cancelled one, none for his own that he left', async () => {
    const id = await cloudKey()
    await askReplace()
    await late()
    await console_('/api/requests')
    expect((await lines()).map((l) => [l.env, l.action, l.state, l.detail])).toEqual([[null, 'ask', 'expired', WHY]])

    await env.DB.prepare('DELETE FROM pushes').run()
    await cancel((await askReplace()).body.id)
    expect((await lines()).map((l) => [l.action, l.state])).toEqual([['ask', 'cancelled']])

    await env.DB.prepare('DELETE FROM pushes').run()
    await console_(`/api/keys/${id}/replace`, 'POST')
    await late()
    await console_('/api/requests')
    expect(await lines()).toEqual([])
  })

  it('writes no ask line at all for a group Anna started, however it ends', async () => {
    const id = await cloudKey()
    const start = async () => (await console_(`/api/keys/${id}/replace`, 'POST')).body.id as string

    await cancel(await start())
    const byRow = await start()
    for (const envName of ['prod', 'uat']) await console_(`/api/requests/${await rowOf(byRow, envName)}/cancel`, 'POST')
    const failed = await start()
    await env.DB.prepare("UPDATE requests SET state = 'failed', error = 'no' WHERE group_id = ?").bind(failed).run()
    await console_(`/api/requests/${await rowOf(failed, 'prod')}/dismiss`, 'POST')
    await env.DB.prepare("UPDATE requests SET updated_at = '2000-01-01T00:00:00Z' WHERE state = 'failed'").run()
    await console_('/api/requests')
    expect(await lines()).toEqual([])
  })

  it('writes one line when a group is cancelled row by row, as today’s console does', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await console_(`/api/requests/${await rowOf(made, 'prod')}/cancel`, 'POST')
    expect(await lines()).toEqual([])
    await console_(`/api/requests/${await rowOf(made, 'uat')}/cancel`, 'POST')
    expect((await lines()).map((l) => [l.action, l.state])).toEqual([['ask', 'cancelled']])
  })
})

describe('deleting a key', () => {
  const drop = (id: string, name: string) => console_('/api/secrets/' + id, 'DELETE', { confirm: name })
  const open = async () => (await env.DB.prepare('SELECT kind, state FROM requests ORDER BY rowid').all()).results.map((r: any) => `${r.kind} ${r.state}`)

  it('ends its open asks and groups as cancelled, with no line of their own', async () => {
    const id = await cloudKey()
    await askNew({ env: 'dev' })
    const made = (await askReplace()).body.id
    await env.DB.prepare("UPDATE requests SET state = 'failed' WHERE id = ?").bind(await rowOf(made, 'uat')).run()
    expect((await drop(id, 'TEST_KEY')).body.deleted).toBe(true)
    expect(await open()).toEqual(['new cancelled', 'replace cancelled', 'replace cancelled'])
    expect((await stateOf(made)).state).toBe('cancelled')
    expect(await lines()).toEqual([])
  })

  it('ends a file key’s group, so the laptop’s next report is refused', async () => {
    const id = await fileKey()
    const made = (await askReplace({ app: 'ben-local', key: 'benkey' })).body.id
    const dev = await rowOf(made, 'dev')
    await report(dev, 'progress', { done: 0, steps: ['Storing'] })
    await report(dev, 'result', { state: 'failed', error: 'The desktop is off.' })
    // Only a key whose every place is a file on the desktop can be ordered.
    await env.DB.prepare("DELETE FROM places WHERE machine = 'laptop'").run()
    const order = (await console_(`/api/keys/${id}/delete`, 'POST')).body.id
    const gone = ['dev', 'prod'].map((envName) => ({ where_at: file(envName), env: envName }))
    expect((await agent(`/api/agent/deletes/${order}/result`, 'POST', { gone, error: null })).body.deleted).toBe(true)
    expect(await open()).toEqual(['replace cancelled', 'replace cancelled'])
    expect((await report(dev, 'progress', { done: 1, steps: ['Storing'] })).status).toBe(400)
  })

  it('leaves them open when Cloudflare did not delete it', async () => {
    const id = await cloudKey(['prod'])
    await askReplace()
    await env.DB.exec("CREATE TRIGGER refuse BEFORE DELETE ON mock_bindings BEGIN SELECT RAISE(ABORT, 'no'); END;")
    const answered = await drop(id, 'TEST_KEY')
    await env.DB.exec('DROP TRIGGER refuse')
    expect(answered.body.deleted).toBe(false)
    expect(await open()).toEqual(['replace waiting'])
  })
})

describe('a file key', () => {
  it('can be saved again after it failed, and not after it was dismissed or cancelled', async () => {
    await fileKey()
    const made = (await askReplace({ app: 'ben-local', key: 'benkey' })).body.id
    const [dev, prod] = [await rowOf(made, 'dev'), await rowOf(made, 'prod')]
    const step = { done: 1, steps: ['Storing'] }
    await report(dev, 'result', { state: 'failed', error: 'the desktop is off' })
    expect((await report(dev, 'progress', step)).status).toBe(200)
    expect(await stateOf(dev)).toMatchObject({ state: 'saving', error: null })
    expect((await report(dev, 'result', saved('dev'))).status).toBe(200)
    expect((await stateOf(made)).envs.find((e: any) => e.env === 'dev').state).toBe('saved')

    await report(prod, 'result', { state: 'failed', error: 'no' })
    await console_(`/api/requests/${prod}/dismiss`, 'POST')
    expect((await report(prod, 'progress', step)).status).toBe(400)
    await cancel((await askReplace({ app: 'ben-local', key: 'benkey' })).body.id)
    const cancelled = (await env.DB.prepare("SELECT id FROM requests WHERE state = 'cancelled' LIMIT 1").first<{ id: string }>())!.id
    expect((await report(cancelled, 'progress', step)).status).toBe(400)
  })

  it('is not recorded while a create sends that name to Cloudflare', async () => {
    await env.DB.prepare("INSERT INTO name_claims (app_id, name, at) VALUES ('app_shop_api', 'TEST_KEY', ?)").bind(new Date().toISOString()).run()
    const response = await agent('/api/agent/keys/facts', 'POST', { app: 'shop-api', key: 'TEST_KEY', env: 'dev', details: DETAILS, length: 20 })
    expect(response.status).toBe(400)
    expect(response.body.error).toMatch(/being saved to Cloudflare/)
    for (const table of ['secrets', 'places', 'pushes']) expect((await env.DB.prepare('SELECT * FROM ' + table).all()).results).toEqual([])
  })
})

// Each of these failed on the first version of replacing a key.
describe('review', () => {
  const states = async (group: string) =>
    (await env.DB.prepare('SELECT env, state FROM requests WHERE group_id = ? ORDER BY env').bind(group).all<Record<string, string>>()).results.map((r) => `${r.env} ${r.state}`)
  const fileGroup = async () => (await askReplace({ app: 'ben-local', key: 'benkey' })).body.id as string
  const newFileAsk = () => askNew({ app: 'ben-local', key: 'benkey', where: 'file' })

  it('R1a a new ask ends the whole group when its own place is already saved', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    await askNew()
    expect(await states(made)).toEqual(['prod saved', 'uat cancelled'])
  })

  it('R1b a new ask ends the rest of the group while its own place saves', async () => {
    await fileKey()
    const made = await fileGroup()
    await report(await rowOf(made, 'prod'), 'progress', { done: 0, steps: ['Storing'] })
    await newFileAsk()
    expect(await states(made)).toEqual(['dev cancelled', 'prod saving'])
  })

  it('R1c a group that a newer one ended does not open again when its running save fails', async () => {
    await fileKey()
    const made = await fileGroup()
    const prod = await rowOf(made, 'prod')
    await report(prod, 'progress', { done: 0, steps: ['Storing'] })
    await fileGroup()
    await report(prod, 'result', { state: 'failed', error: 'the desktop is off' })
    expect((await choose(made, ['prod'])).status).toBe(400)
  })

  it('R2 the agent still reads the place that took the key after old rows are cleared', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    await late()
    const before = await stateOf(made)
    await env.DB.prepare("UPDATE requests SET updated_at = ? WHERE state = 'saved'").bind(new Date(Date.now() - 61 * 60_000).toISOString()).run()
    await askNew({ key: 'OTHER' })
    const after = await stateOf(made)
    expect([after.state, after.envs.map((e: any) => e.env)]).toEqual([before.state, ['prod', 'uat']])
  })

  it('R3 a file in another user’s folder, or behind .., is changed elsewhere', async () => {
    for (const [key, home] of [['one', 'C:/Users/other'], ['two', 'C:/Users/..']]) {
      await agent('/api/agent/keys/facts', 'POST', {
        app: 'ben-local', key, env: 'dev', details: DETAILS, length: 20,
        places: [{ kind: 'file', where_at: `${home}/keys/dev/${key}.local`, machine: 'desktop', env: 'dev', fingerprint: 'aaaaaaaa' }],
      })
      expect((await askReplace({ app: 'ben-local', key })).status, home).toBe(400)
    }
  })

  it('R4 the page gets every place’s result when the last one ends', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    await env.DB.prepare("UPDATE requests SET updated_at = ? WHERE state = 'saved'").bind(new Date(Date.now() - 11_000).toISOString()).run()
    await save(await rowOf(made, 'uat'))
    expect((await rows()).map((r) => [r.env, r.state])).toEqual([['PROD', 'saved'], ['UAT', 'saved']])
  })

  it('R5 a place can be left out after another was saved, and the group is then saved', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    expect((await choose(made, ['prod'])).status).toBe(200)
    expect((await stateOf(made)).state).toBe('saved')
  })

  it('R6 the same file, recorded with forward slashes, stays one place with the new fingerprint', async () => {
    const place = { kind: 'file', where_at: file('dev').replaceAll('\\', '/'), machine: 'desktop', env: 'dev', fingerprint: 'aaaaaaaa' }
    await agent('/api/agent/keys/facts', 'POST', { app: 'ben-local', key: 'benkey', env: 'dev', details: DETAILS, length: 20, places: [place] })
    await report(await rowOf(await fileGroup(), 'dev'), 'result', saved('dev'))
    expect((await env.DB.prepare('SELECT fingerprint FROM places').all()).results).toEqual([{ fingerprint: 'bbbbbbbb' }])
  })
})

describe('after the review', () => {
  it('leaves out what is left with an empty list once a place is saved, and needs one before', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    expect((await choose(made, [])).status).toBe(400)
    await save(await rowOf(made, 'prod'))
    expect((await choose(made, [])).status).toBe(200)
    expect((await stateOf(made)).state).toBe('saved')
    expect((await rows()).map((r) => [r.env, r.state, r.ticked])).toEqual([['PROD', 'saved', true], ['UAT', 'cancelled', false]])
  })

  it('refuses a choice after the time is up', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await env.DB.prepare("UPDATE requests SET state = 'failed' WHERE env = 'uat'").run()
    await late()
    await env.DB.prepare("UPDATE requests SET expires_at = '2000-01-01T00:00:00Z'").run()
    const answered = await choose(made, ['uat'])
    expect(answered.body.error).toMatch(/run out/)
  })

  it('a save that was superseded cannot be tried again in Cloudflare', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    const uat = await rowOf(made, 'uat')
    await env.DB.prepare("UPDATE requests SET state = 'saving' WHERE id = ?").bind(uat).run()
    await askNew()
    await env.DB.prepare("UPDATE requests SET state = 'failed' WHERE id = ?").bind(uat).run()
    expect((await save(uat)).status).toBe(400)
    expect((await console_(`/api/keys/${(await env.DB.prepare('SELECT id FROM secrets').first<{ id: string }>())!.id}/replace`, 'POST')).body.id).not.toBe(made)
  })

  it('keeps an ended group listed for a minute, then drops it', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    await save(await rowOf(made, 'uat'))
    const ago = (seconds: number) => env.DB.prepare('UPDATE requests SET updated_at = ?').bind(new Date(Date.now() - seconds * 1000).toISOString()).run()
    await ago(50)
    expect(await rows()).toHaveLength(2)
    await ago(61)
    expect(await rows()).toEqual([])
  })

  it('a delete ends the rows of the environments it did delete, when another one refused', async () => {
    const id = await cloudKey()
    await askReplace()
    await env.DB.exec("CREATE TRIGGER refuse BEFORE DELETE ON mock_bindings WHEN old.script LIKE '%uat%' BEGIN SELECT RAISE(ABORT, 'no'); END;")
    const answered = await console_('/api/secrets/' + id, 'DELETE', { confirm: 'TEST_KEY' })
    await env.DB.exec('DROP TRIGGER refuse')
    expect(answered.body.deleted).toBe(false)
    expect((await rows()).map((r) => [r.env, r.state])).toEqual([['PROD', 'cancelled'], ['UAT', 'waiting']])
  })

  it('leaves a row as it is when its save ends after the key was deleted', async () => {
    await cloudKey(['prod'])
    const made = (await askReplace()).body.id
    // Stands in for a delete that lands while the value is on its way.
    await env.DB.exec("CREATE TRIGGER deleted AFTER UPDATE ON mock_store BEGIN UPDATE requests SET state = 'cancelled'; END;")
    await save(await rowOf(made, 'prod'))
    await env.DB.exec('DROP TRIGGER deleted')
    expect((await stateOf(made)).state).toBe('cancelled')
  })

  it('finds a path in the key search with either slash', async () => {
    await fileKey()
    for (const q of ['keys/dev/benkey', 'keys\\dev\\benkey']) {
      expect((await agent('/api/agent/keys?q=' + encodeURIComponent(q))).body.keys, q).toHaveLength(1)
    }
  })

  it('replaces no file place without the DESKTOP_KEYS setting', async () => {
    const id = await fileKey()
    const bare = await worker.fetch(new Request(`${BASE}/api/keys/${id}/replace`, { method: 'POST', headers: HEADERS }), { ...env, DESKTOP_KEYS: undefined })
    expect(bare.status).toBe(400)
  })

  it('the migration makes one spelling of the rows that exist, keeping the newer of two', async () => {
    await fileKey()
    const { id } = (await env.DB.prepare('SELECT id FROM secrets').first<{ id: string }>())!
    await env.DB.prepare('DELETE FROM places').run()
    const place = (name: string, kind: string, where_at: string, fingerprint: string, checked: string | null) =>
      env.DB.prepare("INSERT INTO places (id, secret_id, kind, where_at, machine, env, fingerprint, checked_at) VALUES (?, ?, ?, ?, 'desktop', 'dev', ?, ?)")
        .bind(name, id, kind, where_at, fingerprint, checked)
        .run()
    await place('old', 'file', 'C:\\k\\a.local', 'aaaaaaaa', '2026-12-01T00:00:00Z')
    await place('new', 'file', 'C:/k/a.local', 'bbbbbbbb', '2026-12-02T00:00:00Z')
    await place('mixed', 'file', 'd:/k\\b.local', 'cccccccc', null)
    await place('env', 'env_file', 'C:/k/.env', 'dddddddd', null)
    await place('unix', 'file', '/home/x/keys/a', 'eeeeeeee', null)
    await place('host', 'host', 'ws', 'ffffffff', null)
    for (const statement of oneSpelling.replace(/^--.*$/gm, '').split(';')) if (statement.trim()) await env.DB.prepare(statement).run()
    expect((await env.DB.prepare('SELECT id, where_at FROM places ORDER BY id').all()).results).toEqual([
      { id: 'env', where_at: 'C:\\k\\.env' },
      { id: 'host', where_at: 'ws' },
      { id: 'mixed', where_at: 'd:\\k\\b.local' },
      { id: 'new', where_at: 'C:\\k\\a.local' },
      { id: 'unix', where_at: '/home/x/keys/a' },
    ])
  })
})

// Two saves of one place at once, and the record can name the key that lost.
it('a place is not saved for a newer ask while the older one still saves it', async () => {
  await cloudKey(['prod'])
  const older = (await askReplace()).body.id
  await env.DB.prepare("UPDATE requests SET state = 'saving' WHERE group_id = ?").bind(older).run()
  const newer = (await askReplace()).body.id
  const refused = await save(await rowOf(newer, 'prod'))
  expect([refused.status, refused.body.error]).toEqual([400, 'that key is still being saved there: try again in a few minutes'])
  // The older save never finished: after 5 minutes it fails, and the newer one goes through.
  await env.DB.prepare("UPDATE requests SET updated_at = '2000-01-01T00:00:00Z' WHERE state = 'saving'").run()
  expect((await save(await rowOf(newer, 'prod'))).body.ok).toBe(true)
})

describe('how long an ask runs, and when it goes', () => {
  it('a file row does not start while another of the same place is saving, and a running one reports on', async () => {
    await fileKey()
    const ask = async () => (await askReplace({ app: 'ben-local', key: 'benkey' })).body.id as string
    const older = await rowOf(await ask(), 'dev')
    const step = { done: 0, steps: ['Storing'] }
    expect((await report(older, 'progress', step)).status).toBe(200)
    const group = await ask()
    const refused = await report(await rowOf(group, 'dev'), 'progress', step)
    expect([refused.status, refused.body.error]).toEqual([400, 'that key is still being saved there: try again in a few minutes'])
    expect((await report(await rowOf(group, 'prod'), 'progress', step)).status).toBe(200)
    expect((await report(older, 'progress', { done: 1, steps: ['Storing'] })).status).toBe(200)
    await report(older, 'result', saved('dev'))
    expect((await report(await rowOf(group, 'dev'), 'progress', step)).status).toBe(200)
  })

  it('tells the agent whether Anna can still save it, for a row and for a group', async () => {
    await fileKey()
    const group = (await askReplace({ app: 'ben-local', key: 'benkey' })).body.id as string
    const [dev, prod] = [await rowOf(group, 'dev'), await rowOf(group, 'prod')]
    const open = async () => [(await stateOf(dev)).open, (await stateOf(group)).open]
    const set = (sql: string) => env.DB.prepare('UPDATE requests SET ' + sql).run()
    expect(await open()).toEqual([true, true])
    for (const state of ['saving', 'failed']) {
      await set(`state = '${state}'`)
      expect(await open(), state).toEqual([true, true])
    }
    // One dismissed or superseded failed row is closed; the group is open while another is not.
    for (const mark of ["dismissed_at = '2026-12-01T00:00:00Z'", 'superseded = 1']) {
      await set(`${mark} WHERE id = '${dev}'`)
      expect(await open(), mark).toEqual([false, true])
      await set(`${mark} WHERE id = '${prod}'`)
      expect(await open(), mark).toEqual([false, false])
      await set('dismissed_at = NULL, superseded = 0')
    }
    for (const state of ['saved', 'cancelled', 'expired']) {
      await set(`state = '${state}'`)
      expect(await open(), state).toEqual([false, false])
    }
  })

  it('gives up a failed place after the hour too', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    await save(await rowOf(made, 'prod'))
    await env.DB.prepare("UPDATE requests SET state = 'failed' WHERE env = 'uat'").run()
    await env.DB.prepare("UPDATE requests SET expires_at = '2000-01-01T00:00:00Z'").run()
    expect((await choose(made, [])).status).toBe(200)
    expect((await stateOf(made)).state).toBe('saved')
  })

  const ago = (ms: number) => env.DB.prepare('UPDATE requests SET updated_at = ?').bind(new Date(Date.now() - ms).toISOString()).run()
  const dismiss = (group: string) => console_(`/api/requests/groups/${group}/dismiss`, 'POST')

  it('keeps an agent’s group that ran out for a day, until it is dismissed', async () => {
    await cloudKey()
    const made = (await askReplace()).body.id
    expect((await dismiss(made)).status).toBe(400)
    await late()
    await rows()
    await ago(23 * 60 * 60_000)
    expect((await rows()).map((r) => r.state)).toEqual(['expired', 'expired'])
    expect((await dismiss(made)).status).toBe(200)
    expect(await rows()).toEqual([])
    expect((await stateOf(made)).state).toBe('expired')
    expect((await dismiss('nope')).status).toBe(400)
  })

  it('drops an agent’s group after a day, and Anna’s own after a minute', async () => {
    const id = await cloudKey()
    await askReplace()
    await late()
    await rows()
    await ago(25 * 60 * 60_000)
    expect(await rows()).toEqual([])
    await env.DB.prepare('DELETE FROM requests').run()
    await console_(`/api/keys/${id}/replace`, 'POST')
    await late()
    await rows()
    await ago(61_000)
    expect(await rows()).toEqual([])
  })

  it('takes DESKTOP_KEYS with a slash at its end', async () => {
    const id = await fileKey()
    for (const folder of ['C:\\Users\\anna\\keys\\', 'C:/Users/anna/keys/']) {
      const made = await worker.fetch(new Request(`${BASE}/api/keys/${id}/replace`, { method: 'POST', headers: HEADERS }), { ...env, DESKTOP_KEYS: folder })
      expect(made.ok, folder).toBe(true)
      await env.DB.prepare('DELETE FROM requests').run()
    }
  })
})
