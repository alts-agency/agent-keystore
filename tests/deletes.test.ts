import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiTokenMinted } from '../shared/types'

// Anna orders the delete of a file key, the laptop removes the files and reports how it ended.
const BASE = 'http://keystore.test'
const VALUE = 'sk-made-up-value-1234567890'
const DETAILS = 'The smoke test key | nothing yet | openai.com account Anna | never | keystore'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const ME = 'you@localhost'
const file = (envName: string, name = 'discord-bot') => `C:\\Users\\anna\\keys\\${envName}\\${name}.local`
const place = (envName: string, over: Record<string, unknown> = {}) => ({ kind: 'file', machine: 'desktop', where_at: file(envName), env: envName, fingerprint: 'aaaaaaaa', ...over })
const UNLISTED = 'CREATE TRIGGER unlisted AFTER INSERT ON mock_bindings BEGIN DELETE FROM mock_bindings; END;'

const logs: string[] = []
const replies: string[] = []
let token = ''

beforeAll(() => {
  listing.waitMs = 0
})
beforeEach(() => {
  token = ''
  logs.length = replies.length = 0
  for (const name of ['log', 'error', 'warn'] as const) vi.spyOn(console, name).mockImplementation((...args) => void logs.push(args.join(' ')))
})
/** No value anywhere, and no path or fingerprint in a log line. */
afterEach(async () => {
  listing.waitMs = 0
  await env.DB.exec('DROP TRIGGER IF EXISTS unlisted')
  vi.restoreAllMocks()
  const kept = await tables('apps', 'secrets', 'secret_envs', 'pushes', 'requests', 'places', 'deletes', 'failures', 'mock_store', 'mock_bindings')
  expect(JSON.stringify(kept) + logs.join('\n') + replies.join('\n')).not.toContain(VALUE)
  expect(logs.join('\n')).not.toMatch(/\.local|aaaaaaaa|bbbbbbbb/)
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

const all = async (sql: string, ...values: unknown[]) => (await env.DB.prepare(sql).bind(...values).all<Record<string, any>>()).results
async function tables(...names: string[]) {
  const found: Record<string, unknown> = {}
  for (const name of names) found[name] = await all('SELECT * FROM ' + name)
  return found
}
const snapshot = () => tables('secrets', 'places', 'pushes', 'requests', 'secret_envs', 'mock_store')
const orders = () => all('SELECT * FROM deletes')

async function facts(places: unknown[], over: Record<string, unknown> = {}) {
  const made = await agent('/api/agent/keys/facts', 'POST', { app: 'shop', key: 'discord-bot', env: 'prod', details: DETAILS, length: 20, places, ...over })
  expect(made.status).toBe(201)
  return made.body.id as string
}
const press = (id: string) => console_(`/api/keys/${id}/delete`, 'POST')
async function order(id: string) {
  const made = await press(id)
  expect(made.status).toBe(201)
  return made.body.id as string
}
const named = (...envs: string[]) => envs.map((envName) => ({ where_at: file(envName), env: envName }))
const result = (id: string, gone: unknown, error: unknown = null) => agent(`/api/agent/deletes/${id}/result`, 'POST', { gone, error })
const keyOf = async (id: string) => ((await console_('/api/keys')).body.keys as any[]).find((key) => key.id === id)
const agentKeys = async () => (await agent('/api/agent/keys')).body.keys as any[]
const deleteLines = () => all("SELECT name, app_name, env, state, actor FROM pushes WHERE action = 'delete' ORDER BY id")
const ask = async (over: Record<string, unknown> = {}) => {
  const made = await agent('/api/agent/requests', 'POST', { app: 'shop', key: 'discord-bot', env: 'prod', where: 'file', why: 'It is needed.', details: DETAILS, ...over })
  expect(made.status).toBe(201)
  return made.body.id as string
}
const askState = async (id: string) => (await all('SELECT state FROM requests WHERE id = ?', id))[0].state
const progress = (id: string) => agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 0, steps: ['Storing'] })

describe('an order that ends well', () => {
  it('takes the key, its place and its asks away, with one line in History', async () => {
    const id = await facts([place('prod')])
    const waiting = await ask({ env: 'dev' })
    const made = await press(id)
    expect(made.status).toBe(201)
    expect(Object.keys(made.body).sort()).toEqual(['expires_at', 'id'])
    expect(Math.abs(Date.parse(made.body.expires_at) - Date.now() - 5 * 60_000)).toBeLessThan(5000)
    const read = await agent('/api/agent/deletes/' + made.body.id)
    expect(read.status).toBe(200)
    expect(read.body).toEqual({ id: made.body.id, open: true, app: 'shop', key: 'discord-bot', places: [place('prod')] })

    expect(await result(made.body.id, named('prod'))).toEqual({ status: 200, body: { deleted: true } })
    expect(await keyOf(id)).toBeUndefined()
    expect(await agentKeys()).toEqual([])
    expect(await all('SELECT * FROM places')).toEqual([])
    expect((await all('SELECT state, deleted_at FROM secrets WHERE id = ?', id))[0]).toEqual({ state: 'deleted', deleted_at: expect.any(String) })
    const activity = (await console_('/api/bootstrap')).body.activity as any[]
    expect(activity.filter((line) => line.action === 'delete')).toMatchObject([{ name: 'discord-bot', env: 'prod', state: 'ok', actor: ME }])
    expect(await askState(waiting)).toBe('cancelled')
    expect((await agent('/api/agent/deletes/' + made.body.id)).body.open).toBe(false)
    expect(await orders()).toMatchObject([{ state: 'done', error: null, actor: ME }])
    expect((await press(id)).body.error).toBe('This key is not in Keystore any more.')
  })

  it('finds a file named with the other slash', async () => {
    const id = await order(await facts([place('prod')]))
    expect((await result(id, [{ where_at: file('prod').replaceAll('\\', '/'), env: 'prod' }])).body).toEqual({ deleted: true })
  })

  it('does not touch another key, one of the same name in another project too', async () => {
    const id = await facts([place('prod')])
    const made = await order(id)
    const twin = await facts([place('prod')], { app: 'other-shop' })
    const waiting = await ask({ app: 'other-shop' })
    await result(made, named('prod'))
    expect((await keyOf(twin)).places).toHaveLength(1)
    expect(await askState(waiting)).toBe('waiting')
  })

  it('frees the name for a new key, whose delete is its own', async () => {
    const id = await facts([place('prod')])
    const first = await order(id)
    await result(first, named('prod'))
    const again = await facts([place('prod')])
    expect(again).not.toBe(id)
    expect((await result(first, named('prod'))).status).toBe(400)
    expect((await keyOf(again)).places).toHaveLength(1)
    expect((await result(await order(again), named('prod'))).body.deleted).toBe(true)
  })
})

describe('an order that leaves something', () => {
  for (const last of ['dev', 'prod']) {
    it(`keeps the key with the file that is left, reported last for ${last}`, async () => {
      const id = await facts([place('dev'), place('prod')], { env: last })
      const [dev, prod] = [await ask({ env: 'dev' }), await ask({ env: 'prod' })]
      const made = await order(id)
      expect((await result(made, named('dev'), '  The prod file is open in another program. ')).body).toEqual({ deleted: false })
      const key = await keyOf(id)
      expect(key.places.map((one: any) => one.where_at)).toEqual([file('prod')])
      expect(key.envs).toEqual(['prod'])
      expect((await agentKeys())[0].envs).toEqual(['prod'])
      expect(await deleteLines()).toMatchObject([{ env: 'dev', state: 'ok', actor: ME }])
      expect([await askState(dev), await askState(prod)]).toEqual(['cancelled', 'waiting'])
      expect(await orders()).toMatchObject([{ state: 'failed', error: 'The prod file is open in another program.' }])
    })
  }

  it('changes nothing but the order when no file went, and leaves an ask for a new environment', async () => {
    const id = await facts([place('prod')])
    const waiting = await ask({ env: 'dev' })
    const made = await order(id)
    const before = await snapshot()
    expect((await result(made, [], 'x'.repeat(500))).body).toEqual({ deleted: false })
    expect(await snapshot()).toEqual(before)
    expect(await askState(waiting)).toBe('waiting')
    expect((await orders())[0].error).toHaveLength(200)
  })

  it('keeps a file that was replaced after the press', async () => {
    const id = await facts([place('prod')])
    const made = await order(id)
    await facts([place('prod', { fingerprint: 'bbbbbbbb' })])
    expect((await result(made, named('prod'))).body).toEqual({ deleted: false })
    expect((await keyOf(id)).places).toMatchObject([{ where_at: file('prod'), fingerprint: 'bbbbbbbb' }])
    expect(await deleteLines()).toEqual([])
  })

  it('ignores a file that is not in the order, on this key or of another environment', async () => {
    const id = await facts([place('prod')])
    const made = await order(id)
    await facts([place('dev')], { env: 'dev' })
    const before = await snapshot()
    expect((await result(made, [...named('dev'), { where_at: file('prod'), env: 'dev' }])).body).toEqual({ deleted: false })
    expect(await snapshot()).toEqual(before)
  })

  it('keeps the key when a place was added after the press', async () => {
    const id = await facts([place('prod')])
    const made = await order(id)
    await facts([place('dev')], { env: 'dev' })
    expect((await result(made, named('prod'))).body).toEqual({ deleted: false })
    expect(await keyOf(id)).toMatchObject({ envs: ['dev'], places: [{ where_at: file('dev') }] })
  })
})

describe('one order at a time', () => {
  it('gives two presses the same one, in a row and at once', async () => {
    const id = await facts([place('prod')])
    const both = await Promise.all([press(id), press(id)])
    const third = await press(id)
    expect(both.map((one) => one.status).sort()).toEqual([200, 201])
    expect(third).toEqual({ status: 200, body: both[0].body })
    expect(both[1].body).toEqual(both[0].body)
    expect(await orders()).toHaveLength(1)
  })

  it('makes a new one after a failed result, and after 5 minutes', async () => {
    const id = await facts([place('prod')])
    const first = await order(id)
    await result(first, [], 'The desktop is off.')
    const second = await order(id)
    await env.DB.prepare('UPDATE deletes SET expires_at = ? WHERE id = ?').bind(new Date(Date.now() - 1).toISOString(), second).run()
    const third = await order(id)
    expect(new Set([first, second, third]).size).toBe(3)
  })

  it('takes one of two equal results at once', async () => {
    const id = await facts([place('dev'), place('prod')])
    const made = await order(id)
    const both = await Promise.all([result(made, named('dev', 'prod')), result(made, named('dev', 'prod'))])
    expect(both.map((one) => one.status).sort()).toEqual([200, 400])
    expect(await deleteLines()).toHaveLength(2)
  })

  it('refuses a result for an unknown, finished or late order, and a malformed one, and changes nothing', async () => {
    const id = await facts([place('prod')])
    const finished = await order(id)
    await result(finished, [], 'The desktop is off.')
    const late = await order(id)
    await env.DB.prepare('UPDATE deletes SET expires_at = ? WHERE id = ?').bind(new Date(Date.now() - 1).toISOString(), late).run()
    const open = await order(id)
    const before = { ...(await snapshot()), orders: await orders() }
    expect((await agent('/api/agent/deletes/del_none')).status).toBe(404)
    expect((await result('del_none', named('prod'))).status).toBe(404)
    for (const ended of [finished, late]) {
      expect((await agent('/api/agent/deletes/' + ended)).body.open).toBe(false)
      expect((await result(ended, named('prod'))).status).toBe(400)
    }
    for (const gone of [undefined, null, 'all', [null], ['x'], [{ where_at: file('prod') }], [{ where_at: '', env: 'prod' }], [{ where_at: file('prod'), env: 'PROD' }]]) {
      expect((await result(open, gone)).status).toBe(400)
    }
    expect((await result(open, [], 5)).status).toBe(400)
    expect((await agent(`/api/agent/deletes/${open}/result`, 'POST')).status).toBe(400)
    expect({ ...(await snapshot()), orders: await orders() }).toEqual(before)
    expect((await agent('/api/agent/deletes/' + open)).body.open).toBe(true)
  })
})

describe('a file key that Cloudflare holds too', () => {
  const NAME = 'DISCORD_BOT'
  const at = place('prod', { where_at: file('prod', NAME) })
  const gone = [{ where_at: at.where_at, env: 'prod' }]
  const key = () => facts([at], { app: 'shop-api', key: NAME })
  const cloudAsk = () => ask({ app: 'shop-api', key: NAME, where: 'cloudflare' })
  const save = (id: string) => console_(`/api/requests/${id}/save`, 'POST', { values: { [NAME]: VALUE } })
  const stored = () => all('SELECT id FROM mock_store')
  async function saveUnlisted() {
    await env.DB.exec(UNLISTED)
    await save(await cloudAsk())
    await env.DB.exec('DROP TRIGGER unlisted')
  }
  /** Runs `act` while a save has its value in the store and nothing on record. */
  async function during(act: () => Promise<void>) {
    listing.waitMs = 1500
    await env.DB.exec(UNLISTED)
    const id = await cloudAsk()
    const running = save(id)
    await vi.waitFor(async () => expect(await stored()).toHaveLength(1), { timeout: 1200, interval: 10 })
    expect(await all('SELECT * FROM secret_envs')).toEqual([])
    expect(await askState(id)).toBe('saving')
    await act()
    expect(await askState(id)).toBe('saving')
    await running
    return id
  }

  it('is refused when only the record of the push says so', async () => {
    const id = await key()
    await saveUnlisted()
    expect(await keyOf(id)).toMatchObject({ pushFailed: true, places: [{ where_at: at.where_at }] })
    const before = await snapshot()
    const refused = await press(id)
    expect(refused.status).toBe(400)
    expect(refused.body.error).toMatch(/Cloudflare may hold/)
    expect(await orders()).toEqual([])
    expect(await snapshot()).toEqual(before)
    expect(await stored()).toHaveLength(1)

    expect((await console_('/api/secrets/' + id, 'DELETE', { confirm: NAME })).status).toBe(400)
    expect(await snapshot()).toEqual(before)
  })

  it('is refused when it has a worker place', async () => {
    const id = await key()
    await save(await cloudAsk())
    expect((await keyOf(id)).places).toHaveLength(2)
    expect((await press(id)).status).toBe(400)
    expect(await orders()).toEqual([])
  })

  it('stays when that save came after the press', async () => {
    const id = await key()
    const made = await order(id)
    await saveUnlisted()
    expect((await result(made, gone)).body).toEqual({ deleted: false })
    expect(await keyOf(id)).toMatchObject({ places: [], pushFailed: true, envs: ['prod'] })
    expect(await deleteLines()).toHaveLength(1)
    expect(await all('SELECT state FROM secret_envs')).toEqual([{ state: 'push_failed' }])
    expect(await stored()).toHaveLength(1)
  })

  it('is refused while that save runs', async () => {
    const id = await key()
    await during(async () => {
      expect((await press(id)).body.error).toMatch(/being saved right now/)
    })
    expect(await orders()).toEqual([])
  })

  it('stays when the result comes while that save runs, and the save is recorded', async () => {
    const id = await key()
    const made = await order(id)
    const saving = await during(async () => {
      // Refused, though an order is open.
      expect((await press(id)).status).toBe(400)
      expect((await result(made, gone)).body).toEqual({ deleted: false })
    })
    expect(await askState(saving)).toBe('failed')
    expect(await keyOf(id)).toMatchObject({ places: [], pushFailed: true })
    const [row] = await all('SELECT e.store_secret_id, s.deleted_at FROM secret_envs e JOIN secrets s ON s.id = e.secret_id')
    expect(row).toEqual({ store_secret_id: (await stored())[0].id, deleted_at: null })
  })
})

describe('a file save that runs', () => {
  it('holds the press back, and is not cut off by a result', async () => {
    const id = await facts([place('prod')])
    const made = await order(id)
    const saving = await ask()
    expect((await progress(saving)).status).toBe(200)
    expect((await press(id)).status).toBe(400)
    expect(await orders()).toHaveLength(1)
    expect((await result(made, named('prod'))).body).toEqual({ deleted: false })
    expect(await askState(saving)).toBe('saving')
    const saved = { state: 'saved', result: { length: 20, fingerprint: 'bbbbbbbb', tested: 'no test' }, places: [place('prod', { fingerprint: 'bbbbbbbb' })] }
    expect((await agent(`/api/agent/requests/${saving}/result`, 'POST', saved)).status).toBe(200)
    expect((await keyOf(id)).places).toMatchObject([{ where_at: file('prod'), fingerprint: 'bbbbbbbb' }])
  })

  it('of another environment keeps the key and goes on, while the asks of the one that went end', async () => {
    const id = await facts([place('prod')])
    const made = await order(id)
    const [dev, prod] = [await ask({ env: 'dev' }), await ask({ env: 'prod' })]
    await progress(dev)
    expect((await result(made, named('prod'))).body).toEqual({ deleted: false })
    expect([await askState(dev), await askState(prod)]).toEqual(['saving', 'cancelled'])
    expect(await keyOf(id)).toBeDefined()
  })

  it('does not hold it back after 5 minutes, at the press or at the result', async () => {
    const id = await facts([place('prod')])
    const hang = async () => {
      const hung = await ask()
      await progress(hung)
      await env.DB.prepare('UPDATE requests SET updated_at = ? WHERE id = ?').bind(new Date(Date.now() - 6 * 60_000).toISOString(), hung).run()
      return hung
    }
    await hang()
    const made = await order(id)
    const hung = await hang()
    expect((await result(made, named('prod'))).body).toEqual({ deleted: true })
    expect(await askState(hung)).toBe('cancelled')
  })
})

describe('a file that another key is in', () => {
  const STAYS = 'Blog has its key in the same file, so the file stays.'
  const blog = (places: unknown[] = [place('prod')], over: Record<string, unknown> = {}) =>
    facts(places, { app: 'blog', details: 'Discord bot | the blog server, every day | Discord | never | blog', ...over })
  const isOpen = async (id: string) => (await agent('/api/agent/deletes/' + id)).body.open

  it.each<[string, unknown[]]>([
    ['at the same path', [place('prod')]],
    ['in other letters', [place('prod', { where_at: 'c:\\users\\Anna\\KEYS\\prod\\Discord-Bot.local' })]],
    ['with the other slash', [place('prod', { where_at: file('prod').replaceAll('\\', '/') })]],
    ['on both machines', [place('prod', { machine: 'both' })]],
    ["from the user's folder", [place('prod', { where_at: '~/keys/prod/discord-bot.local' })]],
    ['as Git Bash writes it', [place('prod', { where_at: '/c/Users/anna/keys/prod/discord-bot.local' })]],
    ['as Linux on Windows writes it', [place('prod', { where_at: '/mnt/c/Users/anna/keys/prod/discord-bot.local' })]],
    ['with a dot in it', [place('prod', { where_at: 'C:/Users/anna/./keys/prod/discord-bot.local' })]],
    ['by way of another folder', [place('prod', { where_at: 'C:/Users/anna/keys/dev/../prod/discord-bot.local' })]],
    ['with a doubled slash', [place('prod', { where_at: '/c/Users/anna//keys/prod/discord-bot.local' })]],
    ['with a doubled backslash', [place('prod', { where_at: 'C:\\Users\\anna\\\\keys\\prod\\discord-bot.local' })]],
    ['on the machine in other letters', [place('prod', { machine: 'Desktop' })]],
    ['as another kind of file', [place('prod', { kind: 'env_file' })]],
    ['with another fingerprint', [place('prod', { fingerprint: 'bbbbbbbb' })]],
    ['as one of two', [place('prod', { where_at: file('prod', 'other') }), place('dev', { where_at: file('prod') })]],
  ])('is not deleted: %s', async (_, places) => {
    const id = await facts([place('prod')])
    await blog(places)
    const before = await snapshot()
    expect(await press(id)).toEqual({ status: 400, body: { error: STAYS } })
    expect(await orders()).toEqual([])
    expect(await snapshot()).toEqual(before)
  })

  it.each([
    ['~/keys/prod/k.local', 'C:/Users/anna/keys/prod/k.local'],
    ['~/keys/prod/k.local', 'D:/Users/anna/keys/prod/k.local'],
    ['~/keys/prod/k.local', '/Users/anna/keys/prod/k.local'],
    ['~/keys/prod/k.local', '/home/anna/keys/prod/k.local'],
    ['~\\keys\\prod\\k.local', '~/keys/dev/../prod//k.local'],
    ['~/../anna/keys/prod/k.local', 'C:/Users/anna/keys/prod/k.local'],
    ['C:/keys/prod/k.local', '/keys/prod/k.local'],
    ['C:/keys/prod/k.local', '\\\\?\\C:\\keys\\prod\\k.local'],
    ['C:/../../keys/prod/k.local', 'C:/keys/prod/k.local'],
  ])('is one file, whichever key has which path: %s and %s', async (one, other) => {
    const shop = await facts([place('prod', { where_at: one })])
    const blogs = await blog([place('prod', { where_at: other })])
    expect((await press(shop)).body.error).toBe(STAYS)
    expect((await press(blogs)).body.error).toBe('Shop has its key in the same file, so the file stays.')
  })

  it.each(['dev', 'prod'])('refuses the whole key when only its %s file is shared', async (shared) => {
    const id = await facts([place('dev'), place('prod')])
    await blog([place(shared)], { env: shared })
    expect(await press(id)).toEqual({ status: 400, body: { error: STAYS } })
    expect(await orders()).toEqual([])
  })

  it('names no other project when the other key is in the same one', async () => {
    const id = await facts([place('prod')])
    await facts([place('prod')], { key: 'discord-bot-2' })
    expect((await press(id)).body.error).toBe('Shop has another key in the same file, so the file stays.')
  })

  it('is not open to the laptop when the other key was reported after the press', async () => {
    const id = await facts([place('prod')])
    const made = await order(id)
    expect(await isOpen(made)).toBe(true)
    await blog([place('prod', { where_at: '~/KEYS/prod/discord-bot.local' })])
    expect(await isOpen(made)).toBe(false)
    expect((await press(id)).status).toBe(400)
    expect((await result(made, [], 'That delete is no longer open.')).body).toEqual({ deleted: false })
    expect((await agentKeys()).map((key) => key.places.length)).toEqual([1, 1])
  })

  it.each<[string, unknown[]]>([
    ['on another machine', [place('prod', { machine: 'laptop' })]],
    ['in another folder', [place('dev')]],
    ["in another folder of the user's", [place('prod', { where_at: '~/keys/dev/discord-bot.local' })]],
    ["in another user's folder", [place('prod', { where_at: '/c/Users/ben/keys/prod/discord-bot.local' })]],
    ['on another drive', [place('prod', { where_at: '/d/Users/anna/keys/prod/discord-bot.local' })]],
  ])('goes when the other key has one of the same name %s', async (_, places) => {
    const id = await facts([place('prod')])
    await blog(places)
    const made = await order(id)
    expect(await isOpen(made)).toBe(true)
    expect((await result(made, named('prod'))).body).toEqual({ deleted: true })
  })

  it('goes when the other key was deleted before, also one whose place is still kept', async () => {
    const id = await facts([place('prod')])
    const other = await blog()
    await env.DB.prepare("UPDATE secrets SET state = 'deleted', deleted_at = ? WHERE id = ?").bind(new Date().toISOString(), other).run()
    expect(await all('SELECT id FROM places WHERE secret_id = ?', other)).toHaveLength(1)
    const made = await order(id)
    expect(await isOpen(made)).toBe(true)
    expect((await result(made, named('prod'))).body).toEqual({ deleted: true })
  })
})

describe('who and what is refused', () => {
  it('lets only the console make an order', async () => {
    const id = await facts([place('prod')])
    const made = `/api/keys/${id}/delete`
    expect((await agent(made, 'POST')).status).toBe(401)
    expect((await agent('/api/agent/deletes', 'POST', { id })).status).toBe(404)
    expect((await agent(`/api/agent/keys/${id}/delete`, 'POST')).status).toBe(404)
    expect((await agent('/api/agent/deletes/' + id, 'POST')).status).toBe(404)
    expect((await send(made, 'POST', undefined, { origin: 'https://elsewhere.test' })).status).toBe(403)
    const app = ((await console_('/api/tokens', 'POST', { name: 'app', appId: 'app_shop_api' })).body as ApiTokenMinted).token
    expect((await send('/api/agent/deletes/del_none', 'GET', undefined, { authorization: 'Bearer ' + app })).status).toBe(401)
    expect((await console_(made)).status).toBe(404)
    expect(await orders()).toEqual([])
  })

  it.each([
    ['a file on the laptop', [place('prod'), place('dev', { machine: 'laptop' })]],
    ['a file on both machines', [place('prod', { machine: 'both' })]],
    ['a .env', [place('prod', { kind: 'env_file' })]],
    ['a host', [place('prod', { kind: 'host', machine: 'vps' })]],
    ['a file without a fingerprint', [place('prod', { fingerprint: undefined })]],
    ['no place', []],
  ])('refuses a key with %s', async (_, places) => {
    const refused = await press(await facts(places))
    expect(refused.status).toBe(400)
    expect(refused.body.error).toMatch(/^[^.]+\.$/)
    expect(await orders()).toEqual([])
  })

  it('refuses a Cloudflare key, whose own delete works as before', async () => {
    const made = await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'TEST_KEY', envs: ['prod'], value: VALUE })
    const id = made.body.secret.id
    expect((await press(id)).status).toBe(400)
    expect(await orders()).toEqual([])
    expect((await console_('/api/secrets/' + id, 'DELETE', { confirm: 'TEST_KEY' })).body.deleted).toBe(true)
    expect(await all('SELECT * FROM mock_store')).toEqual([])
  })

  it('refuses the Cloudflare delete for a file key and changes nothing', async () => {
    const id = await facts([place('prod')])
    await ask()
    const before = await snapshot()
    const refused = await console_('/api/secrets/' + id, 'DELETE', { confirm: 'discord-bot' })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toMatch(/kept in files/)
    expect(await snapshot()).toEqual(before)
  })
})
