import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { type Env } from '../worker/index'
import type { ApiActivity } from '../shared/types'
import { dayText } from '../shared/expiry'
import type { ConsoleKey } from '../src/lib/console-types'
import { historyColor, historyUnder, historyWords, relative } from '../src/lib/format'
import { headline, placeLines, problems } from '../src/lib/keypage'
import { changeThere, nameThere } from '../src/lib/keys'
import keyPage from '../src/components/KeyPage.vue?raw'
import activityView from '../src/views/ActivityView.vue?raw'

// What a computer's own Keystore keeps of a key it pushed to a Worker, and what its pages say of it. The push itself is not here.
// Every name, value and account is made up.
const BASE = 'http://localhost:5173'
const VALUE = 'madeup-value-0123456789'
const FOLDER = '/home/you/keys'
const [A, B] = ['aaaaaaaa', 'bbbbbbbb']
const NAMED = { 'x-keystore-keys': encodeURIComponent(FOLDER) }
const text = (end: string) => `Resend key | the newsletter reads it | resend.com | ${end} | newsletter`
const DATE = '3 Mar 2027'
const own = { ...env, ENVIRONMENT: 'computer', CF_MOCK: undefined, CF_STORE_ID: undefined, DESKTOP_KEYS: undefined } as unknown as Env
const hosted = env as unknown as Env

let said: string[]
beforeEach(() => {
  said = []
  vi.stubEnv('VITE_COMPUTER', '1')
  for (const level of ['log', 'error', 'warn'] as const) vi.spyOn(console, level).mockImplementation((...line) => void said.push(line.join(' ')))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  expect(said.join('\n') + JSON.stringify(await kept())).not.toContain(VALUE)
})

async function call(path: string, method = 'GET', body?: unknown, at = own, headers: Record<string, string> = {}) {
  const response = await worker.fetch(
    new Request(BASE + path, { method, headers: { 'content-type': 'application/json', ...NAMED, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), at)
  const answer = await response.text()
  said.push(answer)
  return { status: response.status, body: JSON.parse(answer) as any }
}
const all = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, any>>()).results
async function kept() {
  const found: Record<string, unknown> = {}
  for (const table of ['apps', 'secrets', 'secret_envs', 'places', 'pushes', 'requests', 'deletes', 'failures']) found[table] = await all('SELECT * FROM ' + table)
  return found
}

const fileOf = (key: string, where: string) => ({ kind: 'file', machine: 'this computer', where_at: `${FOLDER}/${where}/${key}.local`, env: where })
async function filed(fingerprint = A, { key = 'resend', where = 'prod', end = 'never', test = undefined as unknown } = {}) {
  const facts = { app: 'newsletter', key, env: where, provider: 'resend', length: 20, places: [{ ...fileOf(key, where), fingerprint }], test }
  const known = (await list()).some((one) => one.key === key)
  const made = await call('/api/agent/keys/facts', 'POST', known ? facts : { ...facts, details: text(end) })
  expect(made.status).toBe(201)
  return made.body.id as string
}
const push = (id: string, over: Record<string, unknown> = {}) =>
  call(`/api/keys/${id}/pushed`, 'POST', { env: 'prod', account: 'acc1', worker: 'newsletter', name: 'RESEND_API_KEY', fingerprint: A, ...over })
async function pushed(id: string, over: Record<string, unknown> = {}) {
  expect((await push(id, over)).status).toBe(201)
}
const list = async () => (await call('/api/keys')).body.keys as ConsoleKey[]
const keyOf = async (id: string) => (await list()).find((key) => key.id === id)!
/** The Cloudflare places of a key: environment, Worker, name, account, fingerprint. */
const there = async (id: string) =>
  (await keyOf(id)).places.filter((p) => p.machine === 'cloudflare').map((p) => [p.env, p.where_at, p.cloudflare_name, p.cloudflare_account, p.fingerprint].join(' '))
const lines = async () => ((await call('/api/bootstrap')).body.activity as ApiActivity[]).filter((line) => line.action === 'push').reverse()
/** The person deleted these files: the calls that `takeOff` in computer/keyfile.ts makes. */
async function takeOff(id: string, ...gone: { where_at: string; env: string }[]) {
  const made = await call(`/api/keys/${id}/delete`, 'POST', {})
  expect(made.status).toBe(201)
  return (await call(`/api/agent/deletes/${made.body.id}/result`, 'POST', { gone: gone.map(({ where_at, env }) => ({ where_at, env })) })).body
}

describe('a key that was pushed', () => {
  it('has both places, and its page says so', async () => {
    const id = await filed(A, { test: { state: 'works' } })
    await pushed(id)
    const key = await keyOf(id)
    expect(key.places.map((p) => p.machine).sort()).toEqual(['cloudflare', 'this computer'])
    expect(await there(id)).toEqual([`prod newsletter RESEND_API_KEY acc1 ${A}`])
    const top = headline(key, null)
    expect([top.words, top.kept.map((one) => one.label)]).toEqual(['Working', ['This computer', 'Cloudflare']])
    const [file, cloud] = placeLines(key, null).sort((a) => (a.kind === 'In a file' ? -1 : 1))
    expect([file!.kind, file!.how, file!.test.state, file!.pushedAt]).toEqual(['In a file', 'On this computer', 'works', null])
    expect([cloud!.env, `${cloud!.kind}. ${cloud!.how}`, `Pushed ${relative(cloud!.pushedAt)}`, cloud!.recordedAt]).toEqual(
      ['prod', 'On Cloudflare. newsletter reads it as RESEND_API_KEY', 'Pushed just now', null])
    expect(keyPage).toMatch(/<span v-if="l\.pushedAt" [^>]*>Pushed \{\{ relative\(l\.pushedAt\) \}\}<\/span>\s*<span v-else /)
    expect(problems(key, null)).toEqual([])
  })

  it('has a line in History for each push, by who pressed, and one place', async () => {
    const id = await filed()
    await pushed(id)
    await pushed(id)
    expect(await there(id)).toHaveLength(1)
    const found = await lines()
    expect(found).toHaveLength(2)
    for (const line of found) {
      expect(line).toMatchObject({ name: 'resend', env: 'prod', state: 'ok' })
      expect([historyWords(line), historyUnder(line, 'you@localhost'), historyColor(line)]).toEqual(
        ['Pushed to Cloudflare, Newsletter', 'You · the Worker newsletter, as RESEND_API_KEY', 'var(--color-muted)'])
    }
    expect(activityView).toMatch(/push: Cloud }/)
    // It is no save: the file's line stays the only one of its kind.
    expect((await all("SELECT action FROM pushes WHERE action <> 'app'")).map((row) => row.action)).toEqual(['create', 'push', 'push'])
  })

  it('gives its place there to whatever is pushed over that name', async () => {
    const id = await filed()
    await filed(B, { where: 'dev' })
    await pushed(id)
    // Beside it: another name, another Worker, and the same Worker name in another account.
    const other = await filed(A, { key: 'other' })
    await pushed(other, { name: 'OTHER_KEY' })
    const second = await filed(A, { key: 'second' })
    await pushed(second, { worker: 'shop' })
    const third = await filed(A, { key: 'third' })
    await pushed(third, { account: 'acc2' })

    await pushed(id, { env: 'dev', fingerprint: B })
    expect(await there(id)).toEqual([`dev newsletter RESEND_API_KEY acc1 ${B}`])
    expect((await keyOf(id)).places.filter((p) => p.kind === 'file').map((p) => p.env).sort()).toEqual(['dev', 'prod'])

    const shop = await filed('cccccccc', { key: 'resend-shop' })
    await pushed(shop, { fingerprint: 'cccccccc' })
    expect([await there(id), await there(shop)]).toEqual([[], ['prod newsletter RESEND_API_KEY acc1 cccccccc']])
    expect((await keyOf(id)).places).toHaveLength(2)
    expect([await there(other), await there(second), await there(third)]).toEqual([
      [`prod newsletter OTHER_KEY acc1 ${A}`], [`prod shop RESEND_API_KEY acc1 ${A}`], [`prod newsletter RESEND_API_KEY acc2 ${A}`],
    ])
  })

  it('has one place in a Worker, by its last name and account', async () => {
    const id = await filed()
    await pushed(id)
    await pushed(id, { name: 'RESEND_KEY' })
    expect(await there(id)).toEqual([`prod newsletter RESEND_KEY acc1 ${A}`])
    await pushed(id, { name: 'RESEND_KEY', account: 'acc2' })
    expect(await there(id)).toEqual([`prod newsletter RESEND_KEY acc2 ${A}`])
    expect((await lines()).map((line) => line.detail)).toEqual(['RESEND_API_KEY', 'RESEND_KEY', 'RESEND_KEY'].map((name) => `the Worker newsletter, as ${name}`))
  })
})

describe('pushes at the same moment', () => {
  /** This Keystore, with `meanwhile` run once, right before the first batch or the first read that holds `sql`. */
  function halted(meanwhile: () => Promise<unknown>, sql?: string) {
    let run: (() => Promise<unknown>) | undefined = meanwhile
    const once = async () => {
      const now = run
      run = undefined
      await now?.()
    }
    const DB = {
      prepare(text: string) {
        const real = env.DB.prepare(text)
        if (!sql || !text.includes(sql)) return real
        return { bind: (...values: unknown[]) => ({ first: async () => (await once(), real.bind(...values).first()) }) }
      },
      batch: async (statements: D1PreparedStatement[]) => (sql ? undefined : await once(), env.DB.batch(statements)),
    }
    return { ...own, DB } as unknown as Env
  }
  const body = { env: 'prod', account: 'acc1', worker: 'newsletter', name: 'RESEND_API_KEY', fingerprint: A }

  it.each([['another key', 'shop', 'prod'], ['the other environment', 'resend', 'dev']])('leave one place at the secret, the last one\'s: %s', async (_, key, where) => {
    const id = await filed(A, { end: DATE })
    const other = await filed(B, { key, where })
    const answer = await call(`/api/keys/${id}/pushed`, 'POST', body, halted(() => pushed(other, { env: where, fingerprint: B })))
    expect(answer.status).toBe(201)
    expect((await all("SELECT secret_id, env, fingerprint FROM places WHERE machine = 'cloudflare'"))).toEqual([{ secret_id: id, env: 'prod', fingerprint: A }])
    expect(await lines()).toHaveLength(2)
  })

  it('take the old end date of a key that lost its place in between', async () => {
    const id = await filed(A, { end: DATE })
    await filed(B)
    const shop = await filed('cccccccc', { key: 'shop' })
    // The old key reaches the Worker while the push of the other one runs.
    const answer = await call(`/api/keys/${shop}/pushed`, 'POST', { ...body, fingerprint: 'cccccccc' }, halted(async () => {
      await pushed(id)
      await env.DB.prepare('UPDATE secrets SET details = ? WHERE id = ?').bind(text(DATE), id).run()
    }))
    expect(answer.status).toBe(201)
    expect([await there(id), (await keyOf(id)).details]).toEqual([[], text(`not known, replaced ${dayText(new Date())}`)])
  })

  it('make no key anew whose file was deleted meanwhile, and take no place', async () => {
    const id = await filed()
    const shop = await filed(B, { key: 'shop' })
    await pushed(shop, { fingerprint: B })
    const answer = await call(`/api/keys/${id}/pushed`, 'POST', body, halted(() => takeOff(id, fileOf('resend', 'prod')), 'previous_fingerprint FROM secrets WHERE app_id'))
    expect(answer).toEqual({ status: 400, body: { error: 'This key is not in Keystore any more.' } })
    expect((await list()).map((key) => key.key)).toEqual(['shop'])
    expect(await there(shop)).toHaveLength(1)
  })
})

describe('the old key\'s end date', () => {
  const gone = () => text(`not known, replaced ${dayText(new Date())}`)

  it('goes, with the sentence about two keys, once the Worker has the new key too', async () => {
    const id = await filed(A, { end: DATE, test: { state: 'works' } })
    await pushed(id)
    await filed(B, { test: { state: 'works' } })
    expect(problems(await keyOf(id), null)).toEqual(['Not every place in Live has the same key.'])
    expect((await keyOf(id)).details).toBe(text(DATE))
    await pushed(id, { fingerprint: B })
    const key = await keyOf(id)
    expect([problems(key, null), key.details, headline(key, null).words]).toEqual([[], gone(), 'Working'])
  })

  it.each<[string, (id: string) => Promise<unknown>, boolean]>([
    ['goes when the last place with the old key takes another one', async () => {}, true],
    ['stays while another place has the old key', (id) => pushed(id, { worker: 'shop' }), false],
  ])('%s', async (_, before, goes) => {
    const id = await filed(A, { end: DATE })
    await pushed(id)
    await before(id)
    await filed(B)
    expect((await keyOf(id)).details).toBe(text(DATE))
    await pushed(await filed('cccccccc', { key: 'resend-shop' }), { fingerprint: 'cccccccc' })
    expect((await keyOf(id)).details).toBe(goes ? gone() : text(DATE))
  })

  it('goes when the key\'s own other environment takes that place', async () => {
    const id = await filed(A, { end: DATE })
    await pushed(id)
    await filed(B)
    await filed(B, { where: 'dev' })
    expect((await keyOf(id)).details).toBe(text(DATE))
    await pushed(id, { env: 'dev', fingerprint: B })
    expect((await keyOf(id)).details).toBe(gone())
  })

  it('stays for a key that was never replaced', async () => {
    const id = await filed(A, { end: DATE })
    await pushed(id)
    await pushed(await filed(B, { key: 'resend-shop' }), { fingerprint: B })
    expect([(await keyOf(id)).details, await there(id)]).toEqual([text(DATE), []])
  })
})

describe('a pushed key whose file was deleted by hand', () => {
  it('leaves the list though the Worker has it, and can be asked for again', async () => {
    const id = await filed()
    await pushed(id)
    expect(await takeOff(id, fileOf('resend', 'prod'))).toEqual({ deleted: true })
    expect(await list()).toEqual([])
    const { body: ask } = await call('/api/agent/requests', 'POST', { app: 'newsletter', key: 'resend', env: 'prod', where: 'file', why: 'It is needed.', details: text('never') })
    expect((await call(`/api/agent/requests/${ask.id}/progress`, 'POST', { done: 0, steps: ['Saving'] })).status).toBe(200)
    const places = [{ ...fileOf('resend', 'prod'), fingerprint: B }]
    expect((await call(`/api/agent/requests/${ask.id}/result`, 'POST', { state: 'saved', result: { length: 20, fingerprint: B, tested: 'no test' }, places })).status).toBe(200)
    const [key, ...more] = await list()
    expect([more, key!.id === id, key!.places.map((p) => [p.kind, p.fingerprint])]).toEqual([[], false, [['file', B]]])
  })

  it('stays while the other environment has a file, and only the replace of the one that went ends', async () => {
    const id = await filed(B, { where: 'dev' })
    await filed()
    await pushed(id)
    expect((await all('SELECT env FROM secrets'))[0]!.env).toBe('prod')
    expect((await call(`/api/keys/${id}/replace`, 'POST', {})).status).toBe(201)
    expect(await takeOff(id, fileOf('resend', 'prod'))).toEqual({ deleted: false })
    const rows = await all('SELECT id, env, state FROM requests ORDER BY env')
    expect(rows.map((row) => [row.env, row.state])).toEqual([['dev', 'waiting'], ['prod', 'cancelled']])
    expect((await all('SELECT env FROM secrets'))[0]!.env).toBe('dev')
    expect((await keyOf(id)).places.map((p) => [p.kind, p.env]).sort()).toEqual([['file', 'dev'], ['worker', 'prod']])
    expect((await call(`/api/agent/requests/${rows[0]!.id}/progress`, 'POST', { done: 0, steps: ['Saving'] })).status).toBe(200)
  })
})

describe('the replace page\'s words for a Worker', () => {
  const at = { kind: 'worker', where_at: 'newsletter', machine: 'cloudflare' }
  const file = { kind: 'file', where_at: '/home/you/old/prod/resend.local', machine: 'this computer' }

  it('name it as one on a computer\'s own Keystore, and leave a file\'s as they are', () => {
    expect([changeThere(at), nameThere(at)]).toEqual(['The Worker newsletter keeps the key it has.', 'the Worker newsletter'])
    expect(changeThere({ ...at, pushable: true })).toBe("The Worker newsletter keeps the key it has. Push to Cloudflare on the key's page gives it the new one.")
    expect([changeThere(file), nameThere(file)]).toEqual([`Keystore cannot change it. Change it in ${file.where_at} on this computer.`, `the file ${file.where_at} on this computer`])
  })

  it('stay as they were on the hosted console', () => {
    vi.stubEnv('VITE_COMPUTER', '')
    expect([changeThere(at), nameThere(at)]).toEqual(['Keystore cannot change it. Change it in newsletter on Cloudflare.', 'the file newsletter on Cloudflare'])
  })
})

describe('a push that is not taken down', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['an environment without a file', { env: 'dev' }, 'this key has no dev file on this computer'],
    ['no environment', { env: 'uat' }, 'an environment is dev or prod'],
    ['a name of a file', { name: 'resend-key' }, 'a name is uppercase letters, digits and underscores, starting with a letter'],
    ['a Worker with a slash', { worker: 'a/b' }, 'a Worker is letters, digits, hyphens and underscores'],
    ['no Worker', { worker: undefined }, 'a Worker is letters, digits, hyphens and underscores'],
    ['an account with a space', { account: 'acc 1' }, 'an account is letters, digits, hyphens and underscores'],
    ['no fingerprint', { fingerprint: undefined }, 'a push needs the fingerprint of the value'],
    ['a value for a fingerprint', { fingerprint: VALUE }, 'a fingerprint is 8 hex characters'],
  ])('%s', async (_, over, sentence) => {
    const id = await filed()
    // Another key has the name there: a refused push does not take it.
    await pushed(await filed(B, { key: 'resend-shop' }), { fingerprint: B })
    const before = await kept()
    expect(await push(id, over)).toEqual({ status: 400, body: { error: sentence } })
    expect(await kept()).toEqual(before)
  })

  it('an unknown key, and one whose file is gone', async () => {
    const id = await filed()
    await takeOff(id, fileOf('resend', 'prod'))
    const before = await kept()
    for (const one of ['sec_none', id]) expect(await push(one)).toEqual({ status: 400, body: { error: 'This key is not in Keystore any more.' } })
    expect(await kept()).toEqual(before)
  })

  it('a value sent along goes nowhere', async () => {
    await pushed(await filed(), { value: VALUE })
    // `afterEach` looks for it in every table, answer and log.
    expect((await lines())).toHaveLength(1)
  })
})

describe('a hosted Keystore', () => {
  const place = { kind: 'worker', where_at: 'newsletter', machine: 'cloudflare', env: 'prod', fingerprint: A }

  it('has no such call, and lists a place as before', async () => {
    const id = await filed()
    await pushed(id)
    const before = await kept()
    const unknown = await call(`/api/keys/${id}/nothing`, 'POST', {}, hosted)
    expect(unknown.status).toBe(404)
    expect(await call(`/api/keys/${id}/pushed`, 'POST', { ...place, account: 'acc1', worker: 'newsletter', name: 'RESEND_API_KEY' }, hosted)).toEqual(unknown)
    expect(await kept()).toEqual(before)
    const { body } = await call('/api/keys', 'GET', undefined, hosted)
    const cloud = body.keys[0].places.find((p: any) => p.machine === 'cloudflare')
    expect(Object.keys(cloud).sort()).toEqual(['checked_at', 'env', 'fingerprint', 'id', 'kind', 'machine', 'on_cloudflare', 'secret_id', 'test', 'where_at'])
  })

  it('keeps the words of the key\'s page, as does a place that was not pushed from here', async () => {
    const id = await filed()
    await call('/api/agent/keys/facts', 'POST', { app: 'newsletter', key: 'resend', env: 'prod', places: [place] })
    const words = async () => placeLines(await keyOf(id), null).filter((l) => l.kind !== 'In a file').map((l) => [l.kind, l.how, l.pushedAt, l.recordedAt !== null])
    const today = [['In Cloudflare', 'Read by the Worker newsletter', null, true]]
    expect(await words()).toEqual(today)
    await pushed(id)
    expect(await words()).not.toEqual(today)
    vi.stubEnv('VITE_COMPUTER', '')
    expect(await words()).toEqual(today)
  })

  it('counts a Worker as a place that is left when a file key is deleted', async () => {
    const { token } = (await call('/api/tokens', 'POST', { name: 'ask' }, hosted)).body
    const agent = { authorization: 'Bearer ' + token }
    const file = { kind: 'file', where_at: 'C:\\Users\\anna\\keys\\prod\\resend.local', machine: 'desktop', env: 'prod', fingerprint: A }
    const facts = { app: 'newsletter', key: 'resend', env: 'prod', details: text('never'), length: 20 }
    const { id } = (await call('/api/agent/keys/facts', 'POST', { ...facts, places: [file] }, hosted, agent)).body
    const order = (await call(`/api/keys/${id}/delete`, 'POST', {}, hosted)).body.id
    await call('/api/agent/keys/facts', 'POST', { ...facts, places: [place] }, hosted, agent)
    expect((await call(`/api/agent/deletes/${order}/result`, 'POST', { gone: [file] }, hosted, agent)).body).toEqual({ deleted: false })
  })
})
