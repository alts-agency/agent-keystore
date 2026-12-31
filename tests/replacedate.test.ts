import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiSecretResult, ApiTokenMinted } from '../shared/types'
import { dayText } from '../shared/expiry'

// A replace that reached every place takes the old key's end date out of the description.
const BASE = 'http://keystore.test'
const OLD = 'sk-old-value-1234567890'
const NEW = 'sk-new-value-0987654321-longer'
const THIRD = 'sk-third-value-1122334455'
const HEADERS = { 'content-type': 'application/json', origin: BASE }
const DATE = '2027-01-10'
const text = (expires: string) => `Mail key | the shop | resend.com | ${expires} | shop`
const file = (envName: string) => `C:\\Users\\anna\\keys\\${envName}\\benkey.local`
const BINDING = 'INSERT ON mock_bindings'
/** Today in the time zone the Worker's code runs in: here the machine's, live UTC. */
const gone = () => `not known, replaced ${dayText(new Date())}`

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
/** No value in D1, in any reply or in any log line. */
afterEach(async () => {
  let all = logs.join('\n') + replies.join('\n')
  for (const table of ['apps', 'secrets', 'secret_envs', 'pushes', 'requests', 'places', 'name_claims', 'failures', 'mock_store', 'mock_bindings']) {
    all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
  }
  vi.restoreAllMocks()
  for (const value of [OLD, NEW, THIRD]) expect(all).not.toContain(value)
})

async function send(path: string, method: string, body: unknown, headers: Record<string, string>) {
  const response = await worker.fetch(new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
  const reply = await response.text()
  replies.push(reply)
  return { status: response.status, body: JSON.parse(reply) as any }
}
const console_ = (path: string, method = 'GET', body?: unknown) => send(path, method, body, HEADERS)
async function agent(path: string, method = 'GET', body?: unknown) {
  if (!token) token = ((await console_('/api/tokens', 'POST', { name: 'ask' })).body as ApiTokenMinted).token
  return send(path, method, body, { authorization: 'Bearer ' + token, 'content-type': 'application/json' })
}
async function refusing<T>(when: string, run: () => Promise<T>): Promise<T> {
  await env.DB.exec(`CREATE TRIGGER refuse BEFORE ${when} BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;`)
  try {
    return await run()
  } finally {
    await env.DB.exec('DROP TRIGGER refuse')
  }
}
const sql = (query: string, ...values: unknown[]) => env.DB.prepare(query).bind(...values).run()

async function cloudKey(envs = ['prod'], over: Record<string, unknown> = {}) {
  const made = await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'TEST_KEY', envs, value: OLD, details: text(DATE), ...over })
  expect(made.status).toBe(201)
  return (made.body as ApiSecretResult).secret.id
}
const replace = async (id: string, value = NEW) => {
  const answer = await console_('/api/secrets/' + id, 'PUT', { value })
  expect(answer.status).toBe(200)
  return answer.body as ApiSecretResult
}
/** The same description at the console's door and at the agent's. */
async function details() {
  const mine = (await console_('/api/keys')).body.keys as { details: string }[]
  const theirs = (await agent('/api/agent/keys')).body.keys as { what: string }[]
  expect(mine).toHaveLength(1)
  expect(theirs[0]!.what).toBe(mine[0]!.details)
  return mine[0]!.details
}
const rowOf = async (group: string, envName: string) =>
  (await env.DB.prepare('SELECT id FROM requests WHERE group_id = ? AND env = ?').bind(group, envName).first<{ id: string }>())!.id
const save = async (group: string, envName: string, value = NEW) =>
  (await console_(`/api/requests/${await rowOf(group, envName)}/save`, 'POST', { values: { TEST_KEY: value } })).body.ok as boolean
const mine = async (id: string) => (await console_(`/api/keys/${id}/replace`, 'POST')).body.id as string
const asked = async () =>
  (await agent('/api/agent/requests', 'POST', { kind: 'replace', app: 'shop-api', key: 'TEST_KEY', why: 'It ends soon.', asked_by: { machine: 'desktop', agent: 'Claude' } })).body.id as string
/** Prod or dev, new or not, through an ask for that place alone: an agent's ask knows no uat. */
async function saveOne(envName: string, value: string) {
  const ask = await agent('/api/agent/requests', 'POST', { app: 'shop-api', key: 'TEST_KEY', env: envName, where: 'cloudflare', why: 'It needs it.', details: text(DATE) })
  expect(ask.status).toBe(201)
  return (await console_(`/api/requests/${ask.body.id}/save`, 'POST', { values: { TEST_KEY: value } })).body.ok as boolean
}

describe('a Cloudflare key', () => {
  it('loses the old date when its one place is replaced, at his door and at the agent\'s', async () => {
    const id = await cloudKey()
    expect((await replace(id)).secret.details).toBe(text(gone()))
    expect(await details()).toBe(text(gone()))
    await sql('UPDATE secrets SET details = ? WHERE id = ?', text(DATE), id)
    expect((await agent('/api/agent/secrets/' + id, 'PUT', { value: THIRD })).status).toBe(200)
    expect(await details()).toBe(text(gone()))
  })

  it.each(['never', 'not known, checked 22 Dec 2026'])('keeps "%s"', async (expires) => {
    await replace(await cloudKey(['prod'], { details: text(expires) }))
    expect(await details()).toBe(text(expires))
  })

  it.each([['his own', mine], ['an agent\'s', asked]] as const)('in two places waits for the second: %s replace', async (_name, open) => {
    const group = await open(await cloudKey(['prod', 'uat']))
    expect(await save(group, 'prod')).toBe(true)
    expect(await details()).toBe(text(DATE))
    expect(await save(group, 'uat')).toBe(true)
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the date when a place is left out', async () => {
    const group = await mine(await cloudKey(['prod', 'uat']))
    await console_(`/api/requests/groups/${group}/choose`, 'POST', { envs: ['prod'] })
    expect(await save(group, 'prod')).toBe(true)
    expect(await details()).toBe(text(DATE))
  })

  it('keeps the date while a place failed, until its second try', async () => {
    const group = await mine(await cloudKey(['prod', 'uat']))
    await save(group, 'prod')
    expect(await refusing('UPDATE ON mock_store', () => save(group, 'uat'))).toBe(false)
    expect(await details()).toBe(text(DATE))
    expect(await save(group, 'uat')).toBe(true)
    expect(await details()).toBe(text(gone()))
  })

  it('counts the second try of a replace that took hold unconfirmed', async () => {
    const id = await cloudKey(['prod', 'uat'])
    const first = await refusing(BINDING, () => replace(id))
    expect(first.results.map((r) => r.ok)).toEqual([false, false])
    expect(await details()).toBe(text(DATE))
    await replace(id)
    expect(await details()).toBe(text(gone()))
  })

  it('keeps a correct new date when a new environment gets the same value at the second try', async () => {
    const id = await cloudKey()
    await replace(id)
    await sql('UPDATE secrets SET details = ? WHERE id = ?', text('2028-01-10'), id)
    expect(await refusing('INSERT ON mock_store', () => saveOne('dev', NEW))).toBe(false)
    expect(await saveOne('dev', NEW)).toBe(true)
    expect(await details()).toBe(text('2028-01-10'))
  })

  it('keeps a correct new date when the same value is saved after a refused delete', async () => {
    const id = await cloudKey()
    await replace(id)
    await sql('UPDATE secrets SET details = ? WHERE id = ?', text('2028-01-10'), id)
    const answer = await refusing('DELETE ON mock_bindings', () => console_('/api/secrets/' + id, 'DELETE', { confirm: 'TEST_KEY' }))
    expect(answer.body.deleted).toBe(false)
    expect((await replace(id)).secret.state).toBe('in_cloudflare')
    expect(await details()).toBe(text('2028-01-10'))
  })

  it('keeps the date when the same value is saved again', async () => {
    await replace(await cloudKey(['prod', 'uat']), OLD)
    expect(await details()).toBe(text(DATE))
  })

  it('keeps the date when a create that landed in one of two places is finished', async () => {
    const id = await refusing(`${BINDING} WHEN NEW.script = 'shop-api-uat'`, () => cloudKey(['prod', 'uat']))
    expect((await replace(id, OLD)).secret.state).toBe('in_cloudflare')
    expect(await details()).toBe(text(DATE))
  })

  it('tells a create that landed nowhere and is saved again from one that gets another value', async () => {
    const id = await refusing(BINDING, () => cloudKey())
    await replace(id, OLD)
    expect(await details()).toBe(text(DATE))
    await sql("DELETE FROM places WHERE secret_id = ?", id)
    await replace(id)
    expect(await details()).toBe(text(gone()))
  })

  it('is not held back by a uat place on record as dev', async () => {
    const id = await cloudKey(['prod', 'uat'])
    await sql("UPDATE places SET env = 'dev' WHERE where_at = 'shop-api-uat'")
    const group = await mine(id)
    await save(group, 'prod')
    expect(await details()).toBe(text(DATE))
    await save(group, 'uat')
    expect(await details()).toBe(text(gone()))
  })

  it('reads the old value from the place when History names none, also for a uat place on record as dev', async () => {
    const id = await cloudKey(['uat'])
    await sql("UPDATE places SET env = 'dev'")
    await sql("UPDATE pushes SET detail = 'copied from Shop Web'")
    await replace(id)
    expect(await details()).toBe(text(gone()))
  })

  it.each([
    [['prod', 'uat']], [['uat', 'prod']],
  ])('replaced in the order %s loses the date though uat was refused at its creation', async (order) => {
    const id = await refusing(`${BINDING} WHEN NEW.script = 'shop-api-uat'`, () => cloudKey(['prod', 'uat']))
    const group = await mine(id)
    expect(await save(group, order[0]!)).toBe(true)
    expect(await details()).toBe(text(DATE))
    expect(await save(group, order[1]!)).toBe(true)
    expect(await details()).toBe(text(gone()))
  })

  it.each([
    [['prod', 'uat', 'dev']], [['dev', 'uat', 'prod']],
  ])('replaced in the order %s loses the date though its creation landed nowhere', async (order) => {
    const group = await mine(await refusing(BINDING, () => cloudKey(['prod', 'uat', 'dev'])))
    for (const envName of order) {
      expect(await details()).toBe(text(DATE))
      expect(await save(group, envName)).toBe(true)
    }
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the date when a creation that landed nowhere is finished place by place with its own value', async () => {
    const group = await mine(await refusing(BINDING, () => cloudKey(['prod', 'uat', 'dev'])))
    for (const envName of ['prod', 'uat', 'dev']) expect(await save(group, envName, OLD)).toBe(true)
    expect(await details()).toBe(text(DATE))
  })

  it('loses the date when the last place only had a refused delete to make good', async () => {
    const id = await cloudKey(['prod', 'dev'])
    const group = await mine(id)
    await save(group, 'dev')
    await refusing('DELETE ON mock_bindings', () => console_('/api/secrets/' + id, 'DELETE', { confirm: 'TEST_KEY' }))
    await save(group, 'prod')
    expect(await details()).toBe(text(DATE))
    expect(await saveOne('dev', NEW)).toBe(true)
    expect(await details()).toBe(text(gone()))
  })

  it('of a Pages project keeps the date when only prod was replaced', async () => {
    await sql("UPDATE apps SET kind = 'pages' WHERE id = 'app_shop_api'")
    const group = await mine(await cloudKey(['prod', 'dev']))
    expect(await save(group, 'prod')).toBe(true)
    expect(await details()).toBe(text(DATE))
    expect(await save(group, 'dev')).toBe(true)
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the date when prod and dev got different new values, until one value reaches both', async () => {
    const id = await cloudKey(['prod', 'dev'])
    const group = await mine(id)
    await save(group, 'prod', NEW)
    await save(group, 'dev', THIRD)
    expect(await details()).toBe(text(DATE))
    await replace(id, NEW)
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the date while a file still has the old value', async () => {
    const id = await cloudKey()
    await sql("INSERT INTO places (id, secret_id, kind, where_at, machine, env, fingerprint) VALUES ('plc_x', ?, 'env_file', '/x/.env', 'laptop', 'prod', NULL)", id)
    await replace(id)
    expect(await details()).toBe(text(DATE))
  })

  it('leaves a description that changed while the value was on its way', async () => {
    const id = await cloudKey()
    await env.DB.exec(`CREATE TRIGGER meanwhile AFTER UPDATE ON mock_store BEGIN UPDATE secrets SET details = '${text('2029-05-05')}'; END;`)
    await replace(id).finally(() => env.DB.exec('DROP TRIGGER meanwhile'))
    expect(await details()).toBe(text('2029-05-05'))
  })

  it.each([['at once', false], ['place by place', true]])('keeps the date when the old value is put back %s after one of two places took the new one', async (_name, apart) => {
    const id = await cloudKey(['prod', 'dev'])
    const group = await mine(id)
    await save(group, 'prod')
    expect(await refusing('UPDATE ON mock_store', () => save(group, 'dev'))).toBe(false)
    if (apart) {
      expect(await saveOne('prod', OLD)).toBe(true)
      expect(await details()).toBe(text(DATE))
      expect(await saveOne('dev', OLD)).toBe(true)
    } else await replace(id, OLD)
    expect(await details()).toBe(text(DATE))
    // The replace that then reaches both still counts, and so does going back after it.
    await replace(id)
    expect(await details()).toBe(text(gone()))
    await sql('UPDATE secrets SET details = ? WHERE id = ?', text('2028-01-10'), id)
    await replace(id, OLD)
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the date when the old value is put back and History never named it', async () => {
    const id = await cloudKey(['prod', 'uat'])
    await sql("UPDATE pushes SET detail = 'copied from Shop Web'")
    const group = await mine(id)
    await save(group, 'prod')
    await replace(id, OLD)
    expect(await details()).toBe(text(DATE))
    await replace(id)
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the date when the old value is put back and a file held it all along', async () => {
    const id = await cloudKey()
    await sql("INSERT INTO places (id, secret_id, kind, where_at, machine, env, fingerprint) SELECT 'plc_x', id, 'env_file', '/x/.env', 'laptop', 'prod', fingerprint FROM secrets WHERE id = ?", id)
    await replace(id)
    expect(await details()).toBe(text(DATE))
    await replace(id, OLD)
    expect(await details()).toBe(text(DATE))
  })

  it('takes its own long description back in an ask, and stores it whole when the key went meanwhile', async () => {
    const tail = ' | the shop | resend.com | 2027-01-10 | shop'
    const long = 'k'.repeat(300 - tail.length) + tail
    const id = await cloudKey(['prod'], { details: long })
    await replace(id)
    const stored = await details()
    // Its length is another one on a day of one digit.
    expect(stored).toBe(long.replace(DATE, gone()))
    expect(stored.length).toBeGreaterThan(300)
    const send = (sent: string) => agent('/api/agent/requests', 'POST', { app: 'shop-api', key: 'TEST_KEY', env: 'dev', where: 'cloudflare', why: 'It needs it.', details: sent })
    expect((await send('k' + stored)).status).toBe(400)
    const ask = await send(stored)
    expect(ask.status).toBe(201)
    await sql('DELETE FROM places')
    await sql('DELETE FROM secret_envs')
    await sql('DELETE FROM secrets')
    expect((await console_(`/api/requests/${ask.body.id}/save`, 'POST', { values: { TEST_KEY: NEW } })).body.ok).toBe(true)
    expect(await details()).toBe(stored)
  })

  it('stores a description of 300 characters whole', async () => {
    const tail = ' | the shop | resend.com | 2027-01-10 | shop'
    const long = 'k'.repeat(300 - tail.length) + tail
    await replace(await cloudKey(['prod'], { details: long }))
    expect(await details()).toBe(long.replace(DATE, gone()))
    expect((await details()).length).toBeGreaterThan(300)
  })
})

describe('a file key', () => {
  const at = (envName: string, fingerprint: string, over = {}) => ({ kind: 'file', where_at: file(envName), machine: 'desktop', env: envName, fingerprint, ...over })
  const dotenv = (fingerprint: string) => at('dev', fingerprint, { kind: 'env_file', where_at: 'C:/Users/anna/code/radio/.env', machine: 'laptop' })
  const facts = async (envName: string, places: unknown[], over: Record<string, unknown> = {}) => {
    const answer = await agent('/api/agent/keys/facts', 'POST', { app: 'ben-local', key: 'benkey', env: envName, length: 20, places, ...over })
    expect(answer.status).toBe(201)
  }
  const ask = async () =>
    (await agent('/api/agent/requests', 'POST', { kind: 'replace', app: 'ben-local', key: 'benkey', why: 'It ends soon.' })).body.id as string
  const result = async (group: string, envName: string) =>
    expect((await agent(`/api/agent/requests/${await rowOf(group, envName)}/result`, 'POST', {
      state: 'saved', result: { length: 30, fingerprint: 'bbbbbbbb', tested: 'works' }, places: [at(envName, 'bbbbbbbb')],
    })).status).toBe(200)

  it('waits for the last of its two files', async () => {
    await facts('prod', [at('prod', 'aaaaaaaa'), at('dev', 'aaaaaaaa')], { details: text(DATE) })
    const group = await ask()
    await result(group, 'prod')
    expect(await details()).toBe(text(DATE))
    await result(group, 'dev')
    expect(await details()).toBe(text(gone()))
  })

  it('waits for a file on another machine, which a facts report brings up to date', async () => {
    await facts('prod', [at('prod', 'aaaaaaaa'), at('dev', 'aaaaaaaa'), dotenv('aaaaaaaa')], { details: text(DATE) })
    const group = await ask()
    await result(group, 'prod')
    await result(group, 'dev')
    expect(await details()).toBe(text(DATE))
    await facts('dev', [dotenv('bbbbbbbb')])
    expect(await details()).toBe(text(gone()))
  })

  it('counts a save whose result post was lost', async () => {
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    const request = await rowOf(await ask(), 'prod')
    await facts('prod', [at('prod', 'aaaaaaaa')])
    expect(await details()).toBe(text(DATE))
    await facts('prod', [at('prod', 'bbbbbbbb')], { request })
    expect(await details()).toBe(text(gone()))
    expect((await agent('/api/agent/requests/' + request)).body.state).toBe('saved')
  })

  it.each([
    ['none', undefined, gone],
    ['the stored text', text(DATE), gone],
    ['the stored text, spaced otherwise', text(DATE).replaceAll(' | ', '|  '), gone],
    ['its own new date', text('2028-01-10'), () => '2028-01-10'],
  ])('a new value reported with %s for a description', async (_name, sent, expires) => {
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: sent })
    expect(await details()).toBe(text(expires()))
  })

  it('keeps the date when the same value is reported with one more file', async () => {
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    await facts('prod', [at('prod', 'aaaaaaaa'), dotenv('aaaaaaaa')], { details: text(DATE) })
    expect(await details()).toBe(text(DATE))
  })

  const NEXT = text('2028-01-10')
  const both = () => facts('prod', [at('prod', 'aaaaaaaa'), at('dev', 'aaaaaaaa')], { details: text(DATE) })

  it('keeps the new date that both reports bring, one file each, also at the next replace', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
    expect(await details()).toBe(NEXT)
    await facts('dev', [at('dev', 'bbbbbbbb')], { details: NEXT })
    expect(await details()).toBe(NEXT)
    await facts('dev', [at('dev', 'cccccccc')], { details: text('2029-01-10') })
    await facts('prod', [at('prod', 'cccccccc')], { details: text('2029-01-10') })
    expect(await details()).toBe(text('2029-01-10'))
    // And a next one that brings no date takes this one out.
    await facts('dev', [at('dev', 'dddddddd')])
    await facts('prod', [at('prod', 'dddddddd')])
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the new date whatever the second report says of the old one', async () => {
    for (const sent of [undefined, text(DATE)]) {
      await sql('DELETE FROM places')
      await sql('DELETE FROM secrets')
      await both()
      await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
      await facts('dev', [at('dev', 'bbbbbbbb')], { details: sent })
      expect(await details()).toBe(NEXT)
    }
  })

  it('keeps a new date that came after the first file and before the second', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')])
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
    await facts('dev', [at('dev', 'bbbbbbbb')], { details: NEXT })
    expect(await details()).toBe(NEXT)
  })

  it('takes the date out when both reports, one file each, send the old text', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: text(DATE) })
    expect(await details()).toBe(text(DATE))
    await facts('dev', [at('dev', 'bbbbbbbb')], { details: text(DATE) })
    expect(await details()).toBe(text(gone()))
  })

  it('lets the text from before the replace be put back when it holds no date', async () => {
    for (const first of [text('never'), text('not known, checked 22 Dec 2026')]) {
      await sql('DELETE FROM places')
      await sql('DELETE FROM secrets')
      await facts('prod', [at('prod', 'aaaaaaaa')], { details: first })
      await facts('prod', [at('prod', 'bbbbbbbb')])
      for (const wrong of [NEXT, first.replace('Mail key', 'Wrong words')]) {
        await facts('prod', [at('prod', 'bbbbbbbb')], { details: wrong })
        expect(await details()).toBe(wrong)
        await facts('prod', [at('prod', 'bbbbbbbb')], { details: first })
        expect(await details()).toBe(first)
      }
    }
  })

  const reworded = (expires: string) => text(expires).replace('Mail key', 'Mail key of the shop')

  it('knows the old date in other words and in another spelling, and takes the words', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')])
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: reworded('10 Jan 2027') })
    expect(await details()).toBe(reworded('10 Jan 2027'))
    await facts('dev', [at('dev', 'bbbbbbbb')])
    expect(await details()).toBe(reworded(gone()))
    await facts('dev', [at('dev', 'bbbbbbbb')], { details: text(DATE) })
    expect(await details()).toBe(text(gone()))
    await facts('dev', [at('dev', 'cccccccc')], { details: NEXT })
    await facts('prod', [at('prod', 'cccccccc')], { details: reworded('2028-01-10') })
    expect(await details()).toBe(reworded('2028-01-10'))
  })

  it('takes the old date out of new words that come with the new value', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: reworded(DATE) })
    await facts('dev', [at('dev', 'bbbbbbbb')], { details: reworded(DATE) })
    expect(await details()).toBe(reworded(gone()))
  })

  it('keeps the new date when a report lists a file that has not changed yet', async () => {
    await both()
    await facts('prod', [at('prod', 'aaaaaaaa'), at('dev', 'bbbbbbbb')], { details: NEXT })
    expect(await details()).toBe(NEXT)
    await facts('prod', [at('prod', 'bbbbbbbb'), at('dev', 'bbbbbbbb')], { details: NEXT })
    expect(await details()).toBe(NEXT)
  })

  it('keeps the new date when the other file had a wrong value in between', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
    await facts('dev', [at('dev', 'cccccccc')])
    await facts('dev', [at('dev', 'bbbbbbbb')])
    expect(await details()).toBe(NEXT)
  })

  it('takes the date of a value that came back after another as sent', async () => {
    const one = (fingerprint: string, sent?: string) => facts('prod', [at('prod', fingerprint)], { details: sent })
    await one('aaaaaaaa', text(DATE))
    await one('bbbbbbbb')
    await one('aaaaaaaa', text(DATE))
    expect(await details()).toBe(text(DATE))
    await one('bbbbbbbb', NEXT)
    await one('cccccccc')
    expect(await details()).toBe(text(gone()))
    await one('bbbbbbbb', text(DATE))
    expect(await details()).toBe(text(DATE))
  })

  it('finishes when the last file, whose value nobody knew, is reported with the new one', async () => {
    await facts('prod', [at('prod', 'aaaaaaaa'), at('dev', 'aaaaaaaa', { fingerprint: null })], { details: text(DATE) })
    await facts('prod', [at('prod', 'bbbbbbbb')])
    expect(await details()).toBe(text(DATE))
    await facts('dev', [at('dev', 'bbbbbbbb')])
    expect(await details()).toBe(text(gone()))
  })

  it.each([
    ['not on record', false, NEXT], ['on record with an unknown value', true, NEXT], ['on record with an unknown value, then no description', true, undefined],
  ])('keeps the new date first reported with a file %s', async (_name, onRecord, sent) => {
    await facts('dev', [at('dev', 'aaaaaaaa'), ...(onRecord ? [at('prod', '', { fingerprint: null })] : [])], { details: text(DATE) })
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
    expect(await details()).toBe(NEXT)
    await facts('dev', [at('dev', 'bbbbbbbb')], { details: sent })
    expect(await details()).toBe(NEXT)
    await facts('dev', [at('dev', 'bbbbbbbb')], { details: text(DATE) })
    expect(await details()).toBe(NEXT)
  })

  it('takes the old date out when the new value came first in a new file, without a description', async () => {
    await facts('dev', [at('dev', 'aaaaaaaa')], { details: text(DATE) })
    await facts('prod', [at('prod', 'bbbbbbbb')])
    expect(await details()).toBe(text(DATE))
    await facts('dev', [at('dev', 'bbbbbbbb')])
    expect(await details()).toBe(text(gone()))
  })

  it('keeps the date when a value is known for the first time', async () => {
    await facts('prod', [at('prod', '', { fingerprint: null })], { details: text(DATE) })
    await facts('prod', [at('prod', 'bbbbbbbb')])
    expect(await details()).toBe(text(DATE))
  })

  it('keeps the date when the old value is put back after one of two files, and lets it be corrected', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')])
    await facts('prod', [at('prod', 'aaaaaaaa')])
    expect(await details()).toBe(text(DATE))
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: NEXT })
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    expect(await details()).toBe(text(DATE))
    await facts('prod', [at('prod', 'bbbbbbbb')])
    await facts('dev', [at('dev', 'bbbbbbbb')])
    expect(await details()).toBe(text(gone()))
  })

  it('does not leave the date of a value that was taken back', async () => {
    await both()
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
    await facts('prod', [at('prod', 'aaaaaaaa')])
    expect(await details()).toBe(text(gone()))
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    expect(await details()).toBe(text(DATE))
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    expect(await details()).toBe(text(DATE))
  })

  it('does not take the old date back from the text of the ask, and takes a new one', async () => {
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    const request = await rowOf(await ask(), 'prod')
    await agent(`/api/agent/requests/${request}/result`, 'POST', {
      state: 'saved', result: { length: 30, fingerprint: 'bbbbbbbb', tested: 'works' }, places: [at('prod', 'bbbbbbbb')],
    })
    const copy = (await agent('/api/agent/requests/' + request)).body.details as string
    expect(copy).toBe(text(DATE))
    for (let again = 0; again < 2; again++) {
      await facts('prod', [at('prod', 'bbbbbbbb')], { details: copy })
      expect(await details()).toBe(text(gone()))
    }
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: NEXT })
    expect(await details()).toBe(NEXT)
    await facts('prod', [at('prod', 'bbbbbbbb')], { details: copy })
    expect(await details()).toBe(NEXT)
  })

  it.each([[undefined, gone], [NEXT, () => '2028-01-10']])('with a Cloudflare place too, replaced there last, after a report with %s', async (sent, expires) => {
    const [was, is] = ['63532e43', 'a8025ca2']
    const report = (fingerprint: string, details?: string) => facts('prod', [at('prod', fingerprint)], { app: 'shop-api', key: 'TEST_KEY', details })
    await report(was, text(DATE))
    // Its answer is an error of its own (a file key is not among the console's Cloudflare keys); the value lands.
    await saveOne('prod', OLD)
    await report(is, sent)
    expect(await details()).toBe(sent ?? text(DATE))
    await saveOne('prod', NEW)
    expect((await env.DB.prepare('SELECT DISTINCT fingerprint FROM places').all()).results).toEqual([{ fingerprint: is }])
    expect(await details()).toBe(text(expires()))
  })

  it('lets a description be corrected and put back while no value is replaced', async () => {
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: NEXT })
    await facts('prod', [at('prod', 'aaaaaaaa')], { details: text(DATE) })
    expect(await details()).toBe(text(DATE))
  })
})
