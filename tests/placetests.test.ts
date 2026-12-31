import { beforeEach, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker, { listing } from '../worker/index'
import type { ApiSecret, ApiSecretResult, ApiTokenMinted } from '../shared/types'
import { dayText } from '../shared/expiry'
import type { ConsoleKey } from '../src/lib/console-types'
import type { ReplaceGroup } from '../src/lib/request-types'
import { headline, placeLines, problems } from '../src/lib/keypage'
import { testLines } from '../src/lib/keys'
import placeTests from '../worker/migrations/0012_place_tests.sql?raw'

// A test belongs to each file: dev and prod of one name can hold different values. Through the real Worker and a real D1.
const BASE = 'http://keystore.test'
const DETAILS = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const DEC = (day: string) => `2026-12-${day}T00:00:00.000Z`
const file = (envName: string) => `C:\\Users\\anna\\keys\\${envName}\\two.local`

let token = ''
beforeEach(async () => {
  listing.waitMs = 0
  token = ((await console_('/api/tokens', 'POST', { name: 'ask' })) as ApiTokenMinted).token
})

async function send(path: string, method: string, body: unknown, headers: Record<string, string>) {
  const response = await worker.fetch(
    new Request(BASE + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
    env,
  )
  const text = await response.text()
  expect(response.status, text).toBeLessThan(300)
  return JSON.parse(text) as any
}
const console_ = (path: string, method = 'GET', body?: unknown) => send(path, method, body, { origin: BASE })
const agent = (path: string, body: unknown) => send(path, 'POST', body, { authorization: 'Bearer ' + token })

const at = (envName: string, fingerprint: string | null, where_at = file(envName)) => ({ kind: 'file', where_at, machine: 'desktop', env: envName, fingerprint })
const facts = (envName: string, fingerprint: string | null, test?: { state: string; at?: string }, over: Record<string, unknown> = {}) =>
  agent('/api/agent/keys/facts', { app: 'shop', key: 'two', env: envName, provider: 'openrouter', details: DETAILS, length: 20, places: [at(envName, fingerprint)], test, ...over })
const both = async () => {
  await facts('dev', 'aaaaaaaa', { state: 'works', at: DEC('20') })
  await facts('prod', 'bbbbbbbb', { state: 'refused', at: DEC('21') })
}
const two = async () => ((await console_('/api/keys')).keys as ConsoleKey[]).find((k) => k.key === 'two')!
const verdicts = async () => {
  const key = await two()
  const of = (envName: string) => key.places.filter((p) => p.env === envName).map((p) => [p.test!.state, p.test!.at])[0]
  return { dev: of('dev'), prod: of('prod'), key: [key.test.state, key.test.at] }
}
const works = ['works', DEC('20')]
const refused = ['refused', DEC('21')]
const none = ['unverified', null]

describe('a report of a file key', () => {
  it('gives each file its own verdict, and the key the refused one', async () => {
    await both()
    expect(await verdicts()).toEqual({ dev: works, prod: refused, key: refused })
    await facts('dev', 'aaaaaaaa', { state: 'works', at: DEC('01') })
    expect(await verdicts()).toEqual({ dev: works, prod: refused, key: refused })
  })

  it('shows a place its test and no raw column', async () => {
    await both()
    const list = await console_('/api/keys')
    const one = await console_('/api/keys/' + list.keys[0].id)
    for (const place of [...list.keys[0].places, ...one.key.places]) {
      expect(Object.keys(place).sort()).toEqual(['checked_at', 'env', 'fingerprint', 'id', 'kind', 'machine', 'secret_id', 'test', 'where_at'])
    }
  })

  it('drops the verdict of a place that holds another value, and takes a test of the new one', async () => {
    await both()
    await facts('prod', 'cccccccc')
    expect(await verdicts()).toEqual({ dev: works, prod: none, key: works })
    // A test of the new value counts even when it is older than the old value's.
    await facts('prod', 'bbbbbbbb', { state: 'refused', at: DEC('21') })
    await facts('prod', 'cccccccc', { state: 'works', at: DEC('02') })
    expect((await verdicts()).prod).toEqual(['works', DEC('02')])
  })

  it('keeps the verdict of the same value against no test, an older one and no answer', async () => {
    await both()
    await facts('prod', 'bbbbbbbb')
    await facts('prod', 'bbbbbbbb', { state: 'works', at: DEC('20') })
    await facts('prod', 'bbbbbbbb', { state: 'no_answer', at: DEC('23') })
    await facts('dev', 'aaaaaaaa', { state: 'no_answer', at: DEC('23') })
    expect(await verdicts()).toEqual({ dev: works, prod: refused, key: refused })
    await facts('prod', 'bbbbbbbb', { state: 'works', at: DEC('23') })
    expect((await verdicts()).prod).toEqual(['works', DEC('23')])
  })

  it('clears it on an explicit unverified, and a first no answer is one', async () => {
    await both()
    await facts('prod', 'bbbbbbbb', { state: 'unverified' })
    expect(await verdicts()).toEqual({ dev: works, prod: none, key: works })
    await facts('prod', 'bbbbbbbb', { state: 'no_answer', at: DEC('19') })
    expect((await verdicts()).prod).toEqual(['no_answer', DEC('19')])
  })

  it('gives a test only to the reported places that hold the tested value', async () => {
    await both()
    // Prod's report, dev's file named first and unchanged.
    await facts('prod', null, { state: 'works', at: DEC('22') }, { places: [at('dev', 'aaaaaaaa'), at('prod', 'dddddddd'), at('prod', 'eeeeeeee', 'C:\\b')] })
    const key = await two()
    expect(key.places.map((p) => [p.fingerprint, p.test!.state, p.test!.at]).sort()).toEqual([
      ['aaaaaaaa', ...works],
      ['dddddddd', 'works', DEC('22')],
      ['eeeeeeee', ...none],
    ])
  })

  it('leaves a key with no place the verdict of its row', async () => {
    await facts('dev', null, { state: 'refused', at: DEC('21') }, { places: [] })
    expect((await verdicts()).key).toEqual(refused)
  })
})

describe('a save of one file', () => {
  const save = async (tested: string, fingerprint = 'cccccccc') => {
    const { id } = await agent('/api/agent/requests', { key: 'two', app: 'shop', why: 'It was refused.', env: 'prod', where: 'file', asked_by: { machine: 'desktop', agent: 'Claude' } })
    await agent(`/api/agent/requests/${id}/result`, { state: 'saved', result: { length: 20, fingerprint, tested }, places: [at('prod', fingerprint)] })
    return id as string
  }

  it('turns the refused file to works and leaves the other alone, and the facts after it change nothing', async () => {
    await both()
    const id = await save('works')
    const after = await verdicts()
    expect(after).toMatchObject({ dev: works, prod: ['works', expect.any(String)], key: ['works', expect.any(String)] })
    await facts('prod', 'cccccccc', undefined, { request: id })
    expect(await verdicts()).toEqual(after)
  })

  it('leaves the file no verdict when the new value was not tested, the same value too', async () => {
    await both()
    await save('no test')
    expect(await verdicts()).toEqual({ dev: works, prod: none, key: works })
    await both()
    await save('no test', 'bbbbbbbb')
    expect((await verdicts()).prod).toEqual(none)
  })
})

describe('what the pages say', () => {
  it('names the refused environment on the key page and both verdicts on the ask card', async () => {
    await both()
    const key = await two()
    expect([headline(key, null).what, headline(key, null).words]).toEqual(['The smoke test key', 'Refused'])
    expect(placeLines(key, null).map((l) => [l.env, l.test.state])).toEqual([['prod', 'refused'], ['dev', 'works']])
    expect(problems(key, null)).toEqual([`OpenRouter refused the Live key on ${dayText(new Date(DEC('21')))}.`])

    await agent('/api/agent/requests', { kind: 'replace', key: 'two', app: 'shop', why: 'It was refused.' })
    const [group] = (await console_('/api/requests')).groups as ReplaceGroup[]
    expect(testLines(group!.test, group!.places, 'OpenRouter').map((l) => [l.state, l.text])).toEqual([
      ['refused', expect.stringMatching(/^Live: refused, OpenRouter did not accept it .+/)],
      ['works', expect.stringMatching(/^Development: works, OpenRouter accepted it .+/)],
    ])
  })

  it('is one line, as before, when the verdicts do not differ', async () => {
    await facts('dev', 'aaaaaaaa', { state: 'works', at: DEC('20') })
    await facts('prod', 'bbbbbbbb', { state: 'works', at: DEC('21') })
    const key = await two()
    expect(testLines(key.test, key.places, 'OpenRouter')).toEqual([{ state: 'works', text: expect.stringMatching(/^Works, OpenRouter accepted it .+/) }])
    expect(problems(key, null)).toEqual([])
  })

  it('names the refused environment of a Cloudflare key, and the key when all were refused', async () => {
    const made = (await console_('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'CLOUD', envs: ['prod', 'uat'], value: 'sk-made-up-1234567890', provider: 'openrouter', details: DETAILS })) as ApiSecretResult
    const id = made.secret.id
    const app = ((await console_('/api/tokens', 'POST', { name: 'app', appId: 'app_shop_api' })) as ApiTokenMinted).token
    const probe = (envName: string, state: string) => send('/api/app/evidence', 'POST', { name: 'CLOUD', env: envName, state }, { authorization: 'Bearer ' + app })
    await probe('prod', 'works')
    await probe('uat', 'refused')
    const at = '2026-12-19T12:00:00.000Z'
    await env.DB.prepare("UPDATE secret_envs SET test_at = ? WHERE env = 'uat'").bind(at).run()
    const read = async () => {
      const secret = ((await console_('/api/bootstrap')).secrets as ApiSecret[]).find((s) => s.id === id)!
      return { key: (await console_('/api/keys/' + id)).key as ConsoleKey, secret }
    }
    const some = await read()
    expect(headline(some.key, some.secret).words).toBe('Refused')
    expect(placeLines(some.key, some.secret).map((l) => [l.env, l.test.state])).toEqual([['prod', 'works'], ['uat', 'refused']])
    expect(some.key.places.map((p) => [p.env, p.test!.state]).sort()).toEqual([['prod', 'works'], ['uat', 'refused']])
    expect(problems(some.key, some.secret)).toEqual([`OpenRouter refused the Testing key on ${dayText(new Date(at))}.`])
    await agent('/api/agent/requests', { kind: 'replace', key: 'CLOUD', app: 'shop-api', why: 'It was refused.' })
    const [group] = (await console_('/api/requests')).groups as ReplaceGroup[]
    expect(group!.places.map((p) => [p.env, p.test!.state]).sort()).toEqual([['prod', 'works'], ['uat', 'refused']])

    await probe('prod', 'refused')
    const all = await read()
    expect(problems(all.key, all.secret)).toEqual([expect.stringMatching(/^OpenRouter refused this key on \d+ \w+ \d{4}\.$/)])
  })
})

describe('migration 0012', () => {
  it('gives a verdict to the one file of a tested key, and to nothing else', async () => {
    const run = (sql: string) => env.DB.prepare(sql).run()
    const rows = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, unknown>>()).results
    // A schema as it was before: the columns go, the rows are made, the file runs.
    await run('ALTER TABLE places DROP COLUMN test_state')
    await run('ALTER TABLE places DROP COLUMN test_at')
    const secret = (id: string, kind: string, state: string | null, deleted: string | null = null) =>
      env.DB.prepare(
        `INSERT INTO secrets (id, app_id, name, preview, fingerprint, length, state, created_at, updated_at, test_state, test_at, where_kind, deleted_at)
         VALUES (?, 'app_shop_api', ?, '', 'aaaaaaaa', 9, 'file', '', '', ?, ?, ?, ?)`,
      ).bind(id, id, state, state && DEC('20'), kind, deleted).run()
    const place = (id: string, of: string, envName: string, machine = 'desktop') =>
      env.DB.prepare('INSERT INTO places (id, secret_id, kind, where_at, machine, env) VALUES (?, ?, ?, ?, ?, ?)').bind(id, of, machine === 'cloudflare' ? 'worker' : 'file', 'C:\\' + id, machine, envName).run()
    await secret('one', 'file', 'works')
    await place('one-dev', 'one', 'dev')
    await place('one-cloud', 'one', 'prod', 'cloudflare')
    await secret('several', 'file', 'refused')
    await place('several-dev', 'several', 'dev')
    await place('several-prod', 'several', 'prod')
    await secret('cloud', 'cloudflare', 'works')
    await place('cloud-prod', 'cloud', 'prod', 'cloudflare')
    await place('cloud-file', 'cloud', 'prod')
    await secret('gone', 'file', 'works', DEC('21'))
    await place('gone-dev', 'gone', 'dev')
    await secret('untested', 'file', 'unverified')
    await place('untested-dev', 'untested', 'dev')
    const before = await rows('SELECT * FROM secrets ORDER BY id')

    for (const statement of placeTests.replace(/^--.*$/gm, '').split(';').filter((s) => s.trim())) await run(statement)

    const after = await rows('SELECT id, test_state, test_at FROM places ORDER BY id')
    expect(after).toHaveLength(8)
    expect(after.filter((p) => p.test_state || p.test_at)).toEqual([{ id: 'one-dev', test_state: 'works', test_at: DEC('20') }])
    expect(await rows('SELECT * FROM secrets ORDER BY id')).toEqual(before)
  })
})
