import { describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker from '../worker/index'
import type { ApiTokenMinted } from '../shared/types'
import { BadRequest, cleanDescription } from '../worker/core'

// A key born at the agent door says what it is. One already recorded keeps working without it.
const BASE = 'http://keystore.test'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const VALUE = 'sk-described-1234567890'

const send = (path: string, body: unknown, headers: Record<string, string> = HEADERS, method = 'POST') =>
  worker.fetch(new Request(BASE + path, { method, headers, body: JSON.stringify(body) }), env)

async function agent() {
  const { token } = (await (await send('/api/tokens', { name: 'ask' })).json()) as ApiTokenMinted
  return (path: string, body: unknown, method = 'POST') =>
    send(path, body, { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, method)
}

const facts = (over: Record<string, unknown> = {}) => ({
  app: 'brand-new', key: 'openai-key', env: 'dev', length: 40,
  places: [{ kind: 'file', where_at: 'C:\\keys\\dev\\openai-key.local', machine: 'laptop', env: 'dev', fingerprint: 'abcd1234' }],
  ...over,
})
const secret = (over: Record<string, unknown> = {}) => ({ appId: 'app_shop_api', name: 'TEST_KEY', envs: ['prod'], value: VALUE, ...over })

const EXAMPLE = "OpenRouter key for the shop's search | Worker shop reads it | openrouter.ai account Anna | never | shop"
const FORMED = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const form = (...parts: string[]) => parts.join(' | ')
const PARTS = ['a key', 'a Worker', 'a site', 'never', 'keystore']
const swap = (at: number, part: string) => form(...PARTS.map((old, i) => (i === at ? part : old)))
const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())!.n
const details = async (name: string) => (await env.DB.prepare('SELECT details FROM secrets WHERE name = ?').bind(name).first<{ details: string | null }>())?.details
const error = async (response: Response) => ((await response.json()) as { error: string }).error
async function noValueAnywhere(reply: string) {
  let all = reply
  for (const table of ['apps', 'secrets', 'secret_envs', 'pushes', 'requests', 'places', 'failures', 'mock_store', 'mock_bindings']) {
    all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
  }
  expect(all).not.toContain(VALUE)
}

describe("the form of a key's description", () => {
  it('takes the five parts, trimmed and joined again', () => {
    expect(cleanDescription(EXAMPLE)).toBe(EXAMPLE)
    expect(cleanDescription('  a key|a Worker  |a site| never |keystore\n')).toBe(form(...PARTS))
    expect(cleanDescription(swap(3, '3 Nov 2027'))).toBe(swap(3, '3 Nov 2027'))
    expect(cleanDescription(swap(4, 'open_here-2'))).toBe(swap(4, 'open_here-2'))
  })

  it('makes any run of whitespace one space, a line break included', () => {
    expect(cleanDescription(swap(0, 'a\r\n \t key'))).toBe(form(...PARTS))
  })

  it('refuses control and invisible format characters', () => {
    for (const code of [0x00, 0x1b, 0x85, 0x200b, 0x202e, 0xfeff]) {
      expect(() => cleanDescription(swap(0, 'a ' + String.fromCharCode(code) + 'key')), code.toString(16)).toThrow(BadRequest)
    }
  })

  it('takes a year only as a whole word', () => {
    for (const expires of ['not known, checked 22 Dec 2026', '2027-05-10', 'Dec 2027']) {
      expect(cleanDescription(swap(3, expires))).toBe(swap(3, expires))
    }
    expect(() => cleanDescription(swap(3, '12024'))).toThrow(BadRequest)
  })

  it('takes 300 characters and refuses 301, without cutting', () => {
    const long = (length: number) => swap(0, 'k'.repeat(length - swap(0, '').length))
    expect(cleanDescription(long(300))).toHaveLength(300)
    expect(() => cleanDescription(long(301))).toThrow(BadRequest)
  })

  it('refuses every other form in one sentence that names the form, ends with the example and repeats nothing', () => {
    const bad: unknown[] = [undefined, 7, '', 'SECRETWORD', form(...PARTS.slice(0, 4)), form(...PARTS, 'extra'),
      ...[0, 1, 2, 3, 4].flatMap((at) => [swap(at, ''), swap(at, ' ? ')]),
      swap(3, 'soon'), swap(3, 'Never ever'), swap(3, '3 Nov 27'), swap(4, 'two words'), swap(4, 'shop/keystore')]
    const said = bad.map((text) => {
      try {
        cleanDescription(text)
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequest)
        return (error as Error).message
      }
      throw new Error('taken: ' + String(text))
    })
    expect(new Set(said).size).toBe(1)
    expect(said[0]).toContain('<what it is> | <who reads it> | <where it was made> | <expires: date or never> | <owner: project folder name>')
    expect(said[0].endsWith(EXAMPLE)).toBe(true)
    expect(said[0]).not.toContain('SECRETWORD')
  })
})

type Door = Awaited<ReturnType<typeof agent>>
const asking = (over: Record<string, unknown> = {}) => ({ key: 'openai-key', app: 'brand-new', env: 'dev', where: 'file', why: 'For the smoke test', details: FORMED, ...over })
const open = async (door: Door, over: Record<string, unknown> = {}) => {
  const response = await door('/api/agent/requests', asking(over))
  expect(response.status).toBe(201)
  return ((await response.json()) as { id: string }).id
}
const result = (door: Door, id: string) =>
  door('/api/agent/requests/' + id + '/result', { state: 'saved', result: { length: 40, fingerprint: 'abcd1234', tested: 'no test' }, places: facts().places })
const OTHER = form(...PARTS)

describe('the facts door and the form', () => {
  const refused = async (response: Response) => {
    expect(response.status).toBe(400)
    expect(await error(response)).toContain(EXAMPLE)
  }

  it('refuses another form for a new key and leaves nothing behind', async () => {
    const door = await agent()
    await refused(await door('/api/agent/keys/facts', facts({ details: 'The smoke test key' })))
    await refused(await door('/api/agent/keys/facts', facts({ details: FORMED + 'x'.repeat(300) })))
    expect(await count('SELECT COUNT(*) AS n FROM secrets')).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM apps WHERE slug = 'brand-new'")).toBe(0)
  })

  it('refuses another form for a recorded key, which keeps its description, and stores a good one cleaned', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED.replaceAll(' | ', '|') }))).status).toBe(201)
    await refused(await door('/api/agent/keys/facts', facts({ details: 'routing for Ben' })))
    expect(await details('openai-key')).toBe(FORMED)
  })

  const why = 'OpenAI key for the smoke test'

  // Only the team's form becomes a description; the why of a request is what Anna's card says, nothing more.
  it('refuses the why of a file request as a description, named or not', async () => {
    const door = await agent()
    const id = await open(door, { why })
    await refused(await door('/api/agent/keys/facts', facts({ details: why })))
    await refused(await door('/api/agent/keys/facts', facts({ details: why, request: id })))
    expect(await count('SELECT COUNT(*) AS n FROM secrets')).toBe(0)
  })

  it('takes the unchanged old description of a recorded key, and no other text', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED }))).status).toBe(201)
    await env.DB.prepare('UPDATE secrets SET details = ?').bind(why).run()
    expect((await door('/api/agent/keys/facts', facts({ details: why }))).status).toBe(201)
    await refused(await door('/api/agent/keys/facts', facts({ details: why + '!' })))
    expect(await details('openai-key')).toBe(why)
  })

  it('names the form when a new key has no description', async () => {
    const door = await agent()
    const response = await door('/api/agent/keys/facts', facts())
    expect(await error(response)).toContain('<what it is> | <who reads it>')
  })
})

describe('a file key reported by an agent', () => {
  it('is refused when new and undescribed, in a sentence that says what to send, and leaves nothing behind', async () => {
    const door = await agent()
    for (const over of [{}, { details: '   ' }, { details: 7 }]) {
      const response = await door('/api/agent/keys/facts', facts(over))
      expect(response.status).toBe(400)
      expect(await error(response)).toMatch(/send details as/)
    }
    expect(await count('SELECT COUNT(*) AS n FROM secrets')).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM apps WHERE slug = 'brand-new'")).toBe(0)
  })

  it('needs no description once it is recorded, and keeps the one it has', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED }))).status).toBe(201)
    expect((await door('/api/agent/keys/facts', facts())).status).toBe(201)
    expect(await details('openai-key')).toBe(FORMED)
    await env.DB.prepare('UPDATE secrets SET details = NULL').run()
    expect((await door('/api/agent/keys/facts', facts())).status).toBe(201)
  })

  // The laptop's report after a save sends no details; if its result post was lost this report is what records the key.
  it('takes the description of the file request it names, for a key that request made', async () => {
    const door = await agent()
    const id = await open(door)
    for (const over of [{ request: 'nope' }, { request: id, key: 'other-key' }, { request: id, env: 'prod' }]) {
      expect((await door('/api/agent/keys/facts', facts(over))).status).toBe(400)
    }
    expect((await door('/api/agent/keys/facts', facts({ request: id }))).status).toBe(201)
    expect(await details('openai-key')).toBe(FORMED)
  })

  it('takes none from a request of another app, or from a Cloudflare request', async () => {
    const door = await agent()
    const other = await open(door)
    expect((await door('/api/agent/keys/facts', facts({ app: 'second-app', request: other }))).status).toBe(400)
    const cloud = await open(door, { key: 'TEST_KEY', app: 'shop-api', where: 'cloudflare' })
    expect((await door('/api/agent/keys/facts', facts({ app: 'shop-api', key: 'TEST_KEY', request: cloud }))).status).toBe(400)
    expect(await count('SELECT COUNT(*) AS n FROM secrets')).toBe(0)
  })

  it('gives a recorded key without a description the one of the request it names, and keeps one it has', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED }))).status).toBe(201)
    const id = await open(door, { details: OTHER })
    expect((await door('/api/agent/keys/facts', facts({ request: id }))).status).toBe(201)
    expect(await details('openai-key')).toBe(FORMED)
    await env.DB.prepare('UPDATE secrets SET details = NULL').run()
    const again = await open(door, { details: OTHER })
    expect((await door('/api/agent/keys/facts', facts({ request: again }))).status).toBe(201)
    expect(await details('openai-key')).toBe(OTHER)
  })
})

describe('asking for a key', () => {
  const refusedAsk = async (door: Door, over: Record<string, unknown>) => {
    const response = await door('/api/agent/requests', asking({ details: undefined, ...over }))
    expect(response.status, JSON.stringify(over)).toBe(400)
    return error(response)
  }

  it('needs one again when the key was deleted, for the same name in another app, and for a recorded key without one', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED }))).status).toBe(201)
    expect(await refusedAsk(door, { app: 'second-app' })).toMatch(/needs a description/)
    await env.DB.prepare('UPDATE secrets SET details = NULL').run()
    expect(await refusedAsk(door, {})).toMatch(/needs a description/)
    await env.DB.prepare("UPDATE secrets SET details = ?, deleted_at = '2026-12-22T00:00:00Z'").bind(FORMED).run()
    expect(await refusedAsk(door, {})).toMatch(/needs a description/)
  })

  it('refuses a file request for a key that lives in Cloudflare, with or without a description, and writes nothing', async () => {
    const door = await agent()
    expect((await door('/api/agent/secrets', secret({ details: FORMED }))).status).toBe(201)
    for (const details of [undefined, OTHER]) {
      expect(await refusedAsk(door, { app: 'shop-api', key: 'TEST_KEY', details })).toBe('that key lives in Cloudflare, not in files')
    }
    expect(await count('SELECT COUNT(*) AS n FROM requests')).toBe(0)
  })

  it('needs a description for a key that has none, and leaves nothing behind without it', async () => {
    const door = await agent()
    for (const over of [{ details: undefined }, { details: null }, { details: undefined, key: 'TEST_KEY', app: 'shop-api', where: 'cloudflare' }]) {
      const response = await door('/api/agent/requests', asking(over))
      expect(response.status, JSON.stringify(over)).toBe(400)
      expect(await error(response)).toMatch(/send details as/)
    }
    for (const bad of ['', 'OpenAI key for the smoke test', 7]) {
      const response = await door('/api/agent/requests', asking({ details: bad }))
      expect(response.status, JSON.stringify(bad)).toBe(400)
      expect(await error(response)).toContain(EXAMPLE)
    }
    expect(await count('SELECT COUNT(*) AS n FROM requests')).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM apps WHERE slug = 'brand-new'")).toBe(0)
  })

  it('needs none for a key that has a description', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED }))).status).toBe(201)
    await open(door, { details: undefined })
  })

  it('still needs a why', async () => {
    const door = await agent()
    for (const why of [undefined, null, '  ', 7]) {
      const response = await door('/api/agent/requests', asking({ why }))
      expect(response.status, JSON.stringify(why)).toBe(400)
      expect(await error(response)).toMatch(/why .*sentence.*140.*why the key is needed/)
    }
  })

  it('answers the agent with the description, and the card with the why alone', async () => {
    const door = await agent()
    const id = await open(door, { details: FORMED.replaceAll(' | ', '|'), place: { env: 'dev', copy_desktop: true } })
    const get = (path: string, headers: Record<string, string>) => worker.fetch(new Request(BASE + path, { headers }), env)
    const { token } = (await (await send('/api/tokens', { name: 'read' })).json()) as ApiTokenMinted
    const view = (await (await get('/api/agent/requests/' + id, { authorization: 'Bearer ' + token })).json()) as Record<string, unknown>
    expect(view.details).toBe(FORMED)
    // The desktop is the one home of key files: a sender that still asks for a copy is not refused, and it is dropped.
    expect(view.place).toEqual({ env: 'dev' })
    const card = await (await get('/api/requests', HEADERS)).text()
    expect(card).toContain('For the smoke test')
    expect(card).not.toContain(FORMED)
  })
})

describe('a key born from a request', () => {
  it("takes the request's description when the laptop reports it saved, and a later ask does not rewrite it", async () => {
    const door = await agent()
    expect((await result(door, await open(door))).status).toBe(200)
    expect(await details('openai-key')).toBe(FORMED)
    expect((await result(door, await open(door, { details: OTHER }))).status).toBe(200)
    expect(await details('openai-key')).toBe(FORMED)
  })

  it('gives a recorded key without a description the one of its request', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED }))).status).toBe(201)
    await env.DB.prepare('UPDATE secrets SET details = NULL').run()
    expect((await result(door, await open(door, { details: OTHER }))).status).toBe(200)
    expect(await details('openai-key')).toBe(OTHER)
  })

  it('asked without one, is born with the one the key had then, though the key is deleted before the answer', async () => {
    const door = await agent()
    expect((await door('/api/agent/keys/facts', facts({ details: FORMED }))).status).toBe(201)
    const id = await open(door, { details: undefined })
    await env.DB.prepare("UPDATE secrets SET deleted_at = '2026-12-22T00:00:00Z'").run()
    expect((await result(door, id)).status).toBe(200)
    expect((await env.DB.prepare('SELECT details FROM secrets WHERE deleted_at IS NULL').first<{ details: string }>())!.details).toBe(FORMED)
  })

  // A request opened before this rule may still be answered after the deploy.
  it('opened without a description before this rule, is still saved, and the why does not describe it', async () => {
    const door = await agent()
    const id = await open(door)
    await env.DB.prepare('UPDATE requests SET details = NULL').run()
    expect((await result(door, id)).status).toBe(200)
    expect(await details('openai-key')).toBeNull()
  })

  const save = async (door: Door, value: string, over: Record<string, unknown> = {}) => {
    const id = await open(door, { key: 'TEST_KEY', app: 'shop-api', where: 'cloudflare', ...over })
    const response = await send('/api/requests/' + id + '/save', { values: { TEST_KEY: value } })
    const text = await response.text()
    expect(JSON.parse(text)).toMatchObject({ ok: true })
    await noValueAnywhere(text)
  }

  it('takes it in Cloudflare too, whole at 300 characters, and a replace keeps it', async () => {
    const door = await agent()
    const long = swap(0, 'k'.repeat(300 - swap(0, '').length))
    await save(door, VALUE, { details: long })
    expect(await details('TEST_KEY')).toBe(long)
    await save(door, VALUE + '-2', { details: OTHER })
    expect(await details('TEST_KEY')).toBe(long)
  })

  it('gives a Cloudflare key without a description the one of its request when the value is replaced', async () => {
    const door = await agent()
    expect((await send('/api/secrets', secret())).status).toBe(201)
    await save(door, VALUE + '-2')
    expect(await details('TEST_KEY')).toBe(FORMED)
  })
})

describe('a Cloudflare key created by an agent', () => {
  it('is refused without a description before anything is pushed', async () => {
    const door = await agent()
    const response = await door('/api/agent/secrets', secret())
    expect(response.status).toBe(400)
    const said = await error(response)
    expect(said).toMatch(/details/)
    await noValueAnywhere(said)
    expect(await count('SELECT COUNT(*) AS n FROM secrets')).toBe(0)
    expect(await count('SELECT COUNT(*) AS n FROM mock_store')).toBe(0)
  })

  it('is refused with a description in another form, before anything is pushed', async () => {
    const door = await agent()
    const response = await door('/api/agent/secrets', secret({ details: 'Signs the session cookie' }))
    expect(response.status).toBe(400)
    expect(await error(response)).toContain(EXAMPLE)
    expect(await count('SELECT COUNT(*) AS n FROM mock_store')).toBe(0)
  })

  it('is stored with one, and a replace needs none', async () => {
    const door = await agent()
    const made = await door('/api/agent/secrets', secret({ details: FORMED.replaceAll(' | ', '|') }))
    expect(made.status).toBe(201)
    const reply = await made.text()
    const { secret: row } = JSON.parse(reply) as { secret: { id: string } }
    expect((await door('/api/agent/secrets/' + row.id, { value: VALUE + '-2' }, 'PUT')).status).toBe(200)
    await noValueAnywhere(reply)
    expect(await details('TEST_KEY')).toBe(FORMED)
  })

  it('is refused with the value inside its description, at both create doors, in a sentence that repeats neither', async () => {
    const door = await agent()
    const holding = swap(0, VALUE)
    for (const response of [await door('/api/agent/secrets', secret({ details: holding })), await send('/api/secrets', secret({ details: 'x'.repeat(400) + VALUE }))]) {
      expect(response.status).toBe(400)
      const said = await error(response)
      expect(said).toMatch(/description holds the key/)
      expect(said).not.toContain('a Worker')
      await noValueAnywhere(said)
    }
    expect(await count('SELECT COUNT(*) AS n FROM mock_store')).toBe(0)
  })

  it('finds a value of several lines that the form has flattened, and leaves a value under 8 characters alone', async () => {
    const door = await agent()
    const flat = await door('/api/agent/secrets', secret({ value: 'line-one\nline-two', details: swap(0, 'line-one\nline-two') }))
    expect(await error(flat)).toMatch(/description holds the key/)
    expect((await door('/api/agent/secrets', secret({ value: 'site', details: FORMED.replace('account', 'site') }))).status).toBe(201)
  })

  it("leaves the console's own create as it was", async () => {
    expect((await send('/api/secrets', secret())).status).toBe(201)
  })
})
