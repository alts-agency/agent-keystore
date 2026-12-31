import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasCheck, tryKey } from '../computer/checks'

// The one call to a key's provider, against a server of this file that stands in for all four. The refusals are what they answered to
// a made-up key on 29 Dec 2026. Every value is made up.
const VALUE = 'madeup-value-0123456789'
const REFUSALS = {
  resend: [400, '{"statusCode":400,"message":"API key is invalid","name":"validation_error"}'],
  openai: [401, '{"error":{"message":"Incorrect API key provided: madeup-v***********6789. You can find your API key at https://platform.openai.com/account/api-keys.","type":"invalid_request_error","param":null,"code":"invalid_api_key"}}'],
  anthropic: [401, '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_madeup"}'],
  github: [401, '{"message":"Bad credentials","documentation_url":"https://docs.github.com/rest","status":"401"}'],
} as const
const CALLS = {
  resend: ['https://api.resend.com/domains', { authorization: `Bearer ${VALUE}` }],
  openai: ['https://api.openai.com/v1/models', { authorization: `Bearer ${VALUE}` }],
  anthropic: ['https://api.anthropic.com/v1/models', { 'x-api-key': VALUE, 'anthropic-version': '2023-06-01' }],
  github: ['https://api.github.com/user', { authorization: `Bearer ${VALUE}`, 'user-agent': 'Keystore' }],
} as const
const NAMES = Object.keys(CALLS) as (keyof typeof CALLS)[]

const real = globalThis.fetch
let server: http.Server
/** What the stand-in does with a call. */
let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void
let called: string[]
let got: { method?: string; url?: string; headers: http.IncomingHttpHeaders }[]
const says = (status: number, body: string, headers = {}) => (_: unknown, res: http.ServerResponse) => void res.writeHead(status, headers).end(body)

beforeAll(async () => {
  server = http.createServer((req, res) => {
    got.push({ method: req.method, url: req.url, headers: req.headers })
    answer(req, res)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})
beforeEach(() => {
  called = []
  got = []
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    called.push(url)
    return real(`http://127.0.0.1:${(server.address() as AddressInfo).port}${new URL(url).pathname}`, init)
  })
})
afterEach(() => void vi.unstubAllGlobals())

describe.each(NAMES)('%s', (name) => {
  it('is asked at its one address, with the value in one header alone', async () => {
    answer = says(200, '{"data":[]}')
    expect(await tryKey(name, VALUE)).toBe('works')
    const [url, headers] = CALLS[name]
    expect(called).toEqual([url])
    expect(got).toMatchObject([{ method: 'GET', url: new URL(url).pathname, headers }])
    expect(Object.values(got[0]!.headers).filter((one) => String(one).includes(VALUE))).toHaveLength(1)
    expect(got[0]!.url).not.toContain(VALUE)
  })

  it('refuses with its own refusal, and with no other one', async () => {
    const [status, body] = REFUSALS[name]
    answer = says(status, body)
    expect(await tryKey(name, VALUE)).toBe('refused')
    for (const other of [400, 401, 403, 429, 500].filter((one) => one !== status)) {
      answer = says(other, body)
      expect(await tryKey(name, VALUE), String(other)).toBe('no test')
    }
    const others = NAMES.filter((one) => one !== name).map((one) => REFUSALS[one][1])
    for (const text of [...others, '{"name":"restricted_api_key","message":"This API key is restricted to only send emails","error":{"code":"other","type":"permission_error"}}', 'null', '[]', '""', 'API key is invalid', '']) {
      answer = says(status, text)
      expect(await tryKey(name, VALUE), text).toBe('no test')
    }
  })

  it('has no verdict from a page that is no JSON, a redirect, or a line that breaks', async () => {
    answer = says(200, '<html>Sign in</html>')
    expect(await tryKey(name, VALUE)).toBe('no test')
    answer = says(302, REFUSALS[name][1], { location: '/elsewhere' })
    expect(await tryKey(name, VALUE)).toBe('no test')
    answer = (req) => req.socket.destroy()
    expect(await tryKey(name, VALUE)).toBe('no test')
    expect(called).toHaveLength(3)
    expect(got.map(({ url }) => url)).not.toContain('/elsewhere')
  })
})

it('waits 8 seconds for an answer, and for the rest of one', async () => {
  answer = (req, res) => {
    if (req.url === '/user') res.writeHead(200).write('{"login":')
  }
  const from = Date.now()
  expect(await Promise.all(NAMES.map((name) => tryKey(name, VALUE)))).toEqual(NAMES.map(() => 'no test'))
  expect(Date.now() - from).toBeGreaterThan(7_000)
  expect(Date.now() - from).toBeLessThan(12_000)
})

it('says nothing of an error that holds the value', async () => {
  vi.stubGlobal('fetch', async () => {
    throw new Error(`cannot send ${VALUE}`)
  })
  expect(await tryKey('resend', VALUE)).toBe('no test')
  vi.stubGlobal('fetch', real)
  // No header takes it, and the words of that error quote it. Nothing is sent.
  expect(await tryKey('resend', `${VALUE}\nline two`)).toBe('no test')
})

it('sends no secret that is no API key: its provider would refuse a good one', async () => {
  const [status, body] = REFUSALS.github
  answer = says(status, body)
  const webhook = `whsec_${'madeup'.repeat(5)}`
  const client = 'deadbeef'.repeat(5)
  for (const [name, value] of [...NAMES.filter((one) => one !== 'github').map((one) => [one, webhook]), ['GitHub', client]] as [string, string][]) {
    expect([hasCheck(name, value), await tryKey(name, value)], name).toEqual([false, 'no test'])
  }
  expect(called).toEqual([])
  // One letter short of it, or with a token's own beginning, it is tried.
  for (const value of [client.slice(1), `ghp_${client.slice(4)}`]) expect(await tryKey('github', value)).toBe('refused')
})

it('knows the four by their exact names in any case of letters, and calls nobody for another', async () => {
  answer = says(200, '{}')
  for (const name of ['Resend', 'OpenAI', 'ANTHROPIC', 'GitHub']) expect([hasCheck(name, VALUE), await tryKey(name, VALUE)], name).toEqual([true, 'works'])
  called.length = 0
  for (const name of ['acme', '', null, undefined, 7, 'resend.com', 'open ai', 'constructor', 'https://api.resend.com']) {
    expect([hasCheck(name, VALUE), await tryKey(name, VALUE)], String(name)).toEqual([false, 'no test'])
  }
  expect(called).toEqual([])
})
