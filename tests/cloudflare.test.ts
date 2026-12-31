import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The sign-in at Cloudflare and the names of the Workers that are read with it, by the installed `wrangler` with a home of its own, against a server of this file that stands in for
// Cloudflare. It runs in a copy of `computer/`, so that a `.env` and a config with an account can lie above it as in this repository.
// No browser is opened. Every value is made up.
type Spawn = (file: string, args: string[], options: SpawnOptions) => ChildProcess
const spawned = vi.hoisted(() => ({ calls: [] as { args: string[]; env: NodeJS.ProcessEnv }[], instead: undefined as string[] | undefined }))
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  const spawn: Spawn = (file, args, options) => {
    spawned.calls.push({ args, env: options.env! })
    return real.spawn(file, spawned.instead ?? args, options)
  }
  return { ...real, spawn }
})

const TOKEN = 'made-up-token-abcdefgh'
const NOT_FINISHED = '{"ok":false,"error":"The sign-in at Cloudflare did not finish."}'
const DEFAULT = 'oauth_token = "madeup-of-the-user"\n'
const PORT = 8976

let dir: string
let home: string
let standIn: http.Server
let door: http.Server
let ours: typeof import('../computer/cloudflare')
/** What the stand-in answers to the code. */
let token: string
let refuses: boolean
/** What it answers to a renewal in place of that. */
let renewal: { status: number; body: string } | undefined
/** What the stand-in's API answers, and every call it got. */
let api: (path: string, query: URLSearchParams) => { status?: number; body: unknown } | 'nothing'
const asked: { url: string; headers: http.IncomingHttpHeaders }[] = []
let renewals: number
const heard: string[] = []

const profiles = () => join(home, '.wrangler/config')
const profile = () => join(profiles(), 'keystore-push.toml')
const listen = async (server: net.Server, port = 0) => {
  await new Promise<void>((done, fail) => server.once('error', fail).listen(port, port ? 'localhost' : '127.0.0.1', done))
  return (server.address() as AddressInfo).port
}
const isFree = async () => {
  const server = net.createServer()
  const free = await listen(server, PORT).then(() => true, () => false)
  if (free) await new Promise((done) => server.close(done))
  return free
}
/** Asked by a call, as to try the port itself would take it from a `wrangler` that is about to. */
const isTaken = () =>
  new Promise<boolean>((done) => {
    const socket = net.connect({ host: 'localhost', port: PORT })
    socket.on('connect', () => (socket.destroy(), done(true))).on('error', () => done(false))
  })
const until = async <T>(look: () => T | Promise<T>) => {
  for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) {
    const found = await look()
    if (found) return found
  }
  throw new Error('it did not come')
}
/** Never through the link to the packages: that is tens of thousands of files. */
const files = (folder: string): string[] =>
  readdirSync(folder).filter((name) => name !== 'node_modules').map((name) => join(folder, name)).flatMap((path) => (statSync(path).isFile() ? [path] : files(path)))

const quiet = ['--browser=false']
/** Ends what a failed check left running: it would hold the port for minutes. */
let stop: AbortController
let runs: Promise<boolean>[]
const signIn = ({ signal, ...over }: { signal?: AbortSignal; limitMs?: number } = {}) => {
  const run = ours.signIn({ args: quiet, signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal, ...over })
  runs.push(run)
  return run
}
/** Beside `old`, the address of the sign-in before. `wrangler` prints it a moment before it listens for the way back. */
const address = async (old?: string) => {
  const where = await until(() => ours.signInAddress() !== old && ours.signInAddress())
  await until(isTaken)
  return where
}
/** What the person's browser does after `Allow`. The answer leads to a page of Cloudflare, so it is not followed. */
async function allow(where: string, answer: Record<string, string> = { code: 'madeup-code' }) {
  const asked = new URL(where).searchParams
  const back = new URL(asked.get('redirect_uri')!)
  back.search = new URLSearchParams({ ...answer, state: asked.get('state')! }).toString()
  await fetch(back, { redirect: 'manual' }).then((res) => res.arrayBuffer())
}
/** One call at the handler, as the console makes it. */
const call = (method: string, path = '/api/cloudflare/sign-in') => {
  let sent!: http.ClientRequest
  const text = new Promise<string>((done, fail) => {
    sent = http.request({ host: '127.0.0.1', port: (door.address() as AddressInfo).port, path, method, agent: false }, (res) => {
      let all = ''
      res.on('data', (part) => (all += part)).on('end', () => (heard.push(all), done(all)))
    })
    sent.on('error', fail)
    sent.end(method === 'POST' ? '{}' : undefined)
  })
  text.catch(() => {})
  return { sent, text }
}
let handle: ReturnType<typeof ours.signInCalls>

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-cloudflare-'))
  cpSync('computer/cloudflare.ts', join(dir, 'computer/cloudflare.ts'))
  cpSync('package.json', join(dir, 'package.json'))
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'junction')
  writeFileSync(join(dir, '.env'), 'CLOUDFLARE_API_TOKEN=other\n')
  writeFileSync(join(dir, 'wrangler.jsonc'), '{ "name": "madeup", "account_id": "00000000000000000000000000000000" }')
  ours = await import(/* @vite-ignore */ join(dir, 'computer/cloudflare.ts').replaceAll('\\', '/'))
  standIn = http.createServer((req, res) => {
    if (req.url!.startsWith('/client/v4/')) {
      asked.push({ url: req.url!.slice('/client/v4'.length), headers: req.headers })
      const { pathname, searchParams } = new URL(asked.at(-1)!.url, 'http://localhost')
      const answer = api(pathname, searchParams)
      if (answer === 'nothing') return
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json', location: '/client/v4/elsewhere' })
      res.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body))
      return
    }
    renewals++
    if (renewal) return void res.writeHead(renewal.status, { 'content-type': 'application/json' }).end(renewal.body)
    res.writeHead(refuses ? 400 : 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(refuses ? { error: 'invalid_grant' } : { access_token: token, refresh_token: `${token}-refresh`, expires_in: 3600, scope: 'account:read' }))
  })
  door = http.createServer((req, res) => void (handle(req, res, new URL(`http://localhost${req.url}`).pathname) || ours.namesCall(req, res, new URL(`http://localhost${req.url}`)) || res.writeHead(404).end()))
  await listen(standIn)
  await listen(door)
})
afterAll(() => {
  standIn?.close()
  door?.close()
  if (!dir) return
  // The link first, so that nothing goes through it to the real packages.
  unlinkSync(join(dir, 'node_modules'))
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

beforeEach(async () => {
  stop = new AbortController()
  runs = []
  // A `wrangler` elsewhere on this computer may be signing in.
  await until(isFree)
  home = mkdtempSync(join(dir, 'home-'))
  const temp = join(home, 'temp')
  mkdirSync(profiles(), { recursive: true })
  mkdirSync(join(temp, 'update-check'), { recursive: true })
  writeFileSync(join(profiles(), 'default.toml'), DEFAULT)
  // What npm said a moment ago: with it nothing asks npm, and a banner would name that version.
  writeFileSync(join(temp, 'update-check/wrangler-latest.json'), JSON.stringify({ latest: '99.0.0', lastUpdate: Date.now() }))
  const url = `http://127.0.0.1:${(standIn.address() as AddressInfo).port}`
  for (const [name, value] of Object.entries({
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, TMPDIR: temp, TEMP: temp, TMP: temp,
    WRANGLER_AUTH_URL: `${url}/auth`, WRANGLER_TOKEN_URL: `${url}/token`, CLOUDFLARE_API_BASE_URL: `${url}/client/v4`,
    // Before a renewal `wrangler` asks this one for its front page: nobody is there.
    WRANGLER_AUTH_DOMAIN: '127.0.0.1:1',
  })) vi.stubEnv(name, value)
  token = TOKEN
  refuses = false
  renewal = undefined
  renewals = 0
  asked.length = 0
  spawned.calls.length = 0
  spawned.instead = undefined
  handle = ours.signInCalls(({ signal }) => signIn({ signal }))
  for (const out of [process.stdout, process.stderr]) {
    const write = out.write.bind(out) as (...all: unknown[]) => boolean
    vi.spyOn(out, 'write').mockImplementation(((...all: unknown[]) => (heard.push(String(all[0])), write(...all))) as never)
  }
})
afterEach(async () => {
  stop.abort()
  await Promise.all(runs)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  expect(readFileSync(join(profiles(), 'default.toml'), 'utf8')).toBe(DEFAULT)
  // The profile's own file alone: no log, no other file of wrangler's or of the repository, no answer, nothing printed.
  expect(files(dir).filter((path) => !/home-[^\\/]+[\\/]\.wrangler[\\/]config[\\/]keystore-push\.toml$/.test(path) && readFileSync(path).includes(TOKEN))).toEqual([])
  expect(files(home).filter((path) => /[\\/]logs[\\/]/.test(path))).toEqual([])
  expect(heard.join('\n')).not.toContain(TOKEN)
})

describe('the sign-in at Cloudflare', () => {
  it('runs `auth create` for a profile of its own, and leaves the browser to wrangler', async () => {
    // A program that only ends stands in for wrangler, which would open a browser.
    spawned.instead = ['-e', '']
    expect(await ours.signIn()).toBe(true)
    expect(spawned.calls[0].args).toEqual([
      join(dir, 'node_modules/wrangler/bin/wrangler.js'), 'auth', 'create', 'keystore-push', '--scopes', 'account:read', 'user:read', 'workers_scripts:write',
      '--config', join(dir, '.wrangler/push/wrangler.json'),
    ])
  })

  it('asks for three rights and `offline_access`, and keeps the token in its profile; the address is known while it runs', async () => {
    const well = signIn()
    const where = await address()
    expect(new URL(where).origin + new URL(where).pathname).toBe(`${process.env.WRANGLER_AUTH_URL}`)
    expect(new URL(where).searchParams.get('scope')).toBe('account:read user:read workers_scripts:write offline_access')
    expect(existsSync(profile())).toBe(false)
    await allow(where)
    expect(await well).toBe(true)
    expect(readFileSync(profile(), 'utf8')).toContain(`"${TOKEN}"`)
    expect(ours.signInAddress()).toBeUndefined()

    // With the profile there already, the new token takes its place.
    token = 'madeup-second-0123456789'
    const again = signIn()
    await allow(await address())
    expect(await again).toBe(true)
    expect(readFileSync(profile(), 'utf8')).toContain(`"${token}"`)
    expect(readFileSync(profile(), 'utf8')).not.toContain(TOKEN)
  })

  it.each([[undefined], ['oauth_token = "madeup-before"\n']])('ended half way, it leaves the port free and the profile as it was: %j', async (before) => {
    if (before) writeFileSync(profile(), before)
    const post = call('POST')
    const where = await address()
    expect(JSON.parse(await call('GET').text)).toEqual({ address: where })
    post.sent.destroy()
    await until(() => !ours.signInAddress())
    expect(await isFree()).toBe(true)
    expect(existsSync(profile()) ? readFileSync(profile(), 'utf8') : undefined).toBe(before)
    expect(await call('GET').text).toBe('{}')
  })

  it('a second one ends the first, and can finish', async () => {
    const first = call('POST')
    const old = await address()
    const second = call('POST')
    expect(await first.text).toBe(NOT_FINISHED)
    await allow(await address(old))
    expect(await second.text).toBe('{"ok":true}')
    expect(readFileSync(profile(), 'utf8')).toContain(TOKEN)
  })

  it('of three at once only the last one runs', async () => {
    const [first, second, third] = [signIn(), signIn(), signIn()]
    expect(await Promise.all([first, second])).toEqual([false, false])
    await allow(await address())
    expect(await third).toBe(true)
  })

  it('says that it did not finish when Cloudflare refuses, or the person does', async () => {
    refuses = true
    const refused = call('POST')
    await allow(await address())
    expect(await refused.text).toBe(NOT_FINISHED)
    const denied = call('POST')
    await allow(await address(), { error: 'access_denied' })
    expect(await denied.text).toBe(NOT_FINISHED)
    expect(existsSync(profile())).toBe(false)
  })

  it('says so when another program has the port, which it leaves alone', async () => {
    const other = net.createServer()
    await listen(other, PORT)
    try {
      expect(await call('POST').text).toBe(NOT_FINISHED)
      expect(other.listening).toBe(true)
    } finally {
      await new Promise((done) => other.close(done))
    }
  })

  it('says so when its time is over', async () => {
    handle = ours.signInCalls(({ signal }) => signIn({ signal, limitMs: 5_000 }))
    // A busy machine may not have printed the address by then, so it is not waited for.
    const began = Date.now()
    expect(await call('POST').text).toBe(NOT_FINISHED)
    expect(Date.now() - began).toBeGreaterThanOrEqual(5_000)
    expect(spawned.calls).toHaveLength(1)
    expect(await isFree()).toBe(true)
  })

  it.each([['CLOUDFLARE_API_TOKEN'], ['cloudflare_api_token']])('works with %s in the environment, and takes out all that names another key or account', async (name) => {
    const NAMES = ['CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'CF_API_TOKEN', 'CF_API_KEY', 'CF_EMAIL', 'CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID', 'WRANGLER_LOG']
    for (const one of [name, ...NAMES]) vi.stubEnv(one, 'other')
    vi.stubEnv('WRANGLER_WRITE_LOGS', 'true')
    const well = signIn()
    await allow(await address())
    expect(await well).toBe(true)
    const { env } = spawned.calls[0]
    expect(Object.keys(env).filter((one) => [name.toUpperCase(), ...NAMES].includes(one.toUpperCase()))).toEqual([])
    expect(env).toMatchObject({ CI: '1', WRANGLER_WRITE_LOGS: 'false', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' })
  })
})

it('a run of wrangler has no banner and does not look for a newer version', async () => {
  const { code, output } = await ours.wrangler(['auth', 'list'])
  expect(code).toBe(0)
  expect(output).toContain('default')
  expect(output).not.toMatch(/⛅|update available|99\.0\.0/)
})

it('a run of wrangler gets a text through its input alone, and the account that is named', async () => {
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'other')
  spawned.instead = ['-e', "process.stdin.on('data', (text) => console.log(process.env.CLOUDFLARE_ACCOUNT_ID, String(text)))"]
  expect(await ours.wrangler(['secret'], { input: 'madeup-value', account: 'acc1' })).toEqual({ code: 0, output: 'acc1 madeup-value\n', stdout: 'acc1 madeup-value\n' })
  expect(JSON.stringify(spawned.calls)).not.toContain('madeup-value')
  // One that ends without reading it.
  spawned.instead = ['-e', 'process.exit(1)']
  expect((await ours.wrangler(['secret'], { input: 'x'.repeat(5_000_000) })).code).toBe(1)
})

describe('the two calls', () => {
  it('answer what the sign-in says, and only its address', async () => {
    let well = true
    let where: string | undefined
    handle = ours.signInCalls(async () => well, () => where)
    expect(await call('POST').text).toBe('{"ok":true}')
    well = false
    expect(await call('POST').text).toBe(NOT_FINISHED)
    expect(await call('GET').text).toBe('{}')
    where = 'https://dash.cloudflare.com/madeup'
    expect(await call('GET').text).toBe('{"address":"https://dash.cloudflare.com/madeup"}')
  })

  it('a closed connection ends the sign-in', async () => {
    let signal: AbortSignal | undefined
    handle = ours.signInCalls((how) => new Promise((done) => {
      signal = how.signal
      signal.addEventListener('abort', () => done(false))
    }))
    const { sent } = call('POST')
    await until(() => signal)
    expect(signal!.aborted).toBe(false)
    sent.destroy()
    await until(() => signal!.aborted)
  })
})

describe('the names of the Workers', () => {
  const ACCOUNTS = [{ id: 'aaaa1111', name: 'Made-up Studio' }, { id: 'bbbb2222', name: 'Newsletter GmbH & Söhne' }, { id: 'cccc3333', name: 'Third' }]
  const signedIn = (ranOut = false) =>
    writeFileSync(profile(), `oauth_token = "${TOKEN}"\nrefresh_token = "madeup-refresh"\nexpiration_time = "${new Date(Date.now() + (ranOut ? -1 : 1) * 3_600_000).toISOString()}"\nscopes = [ "account:read" ]\n`)
  /** Two accounts to a page, as Cloudflare tells it, and more on each entry than its name. */
  const cloudflare = (accounts: typeof ACCOUNTS, workers: Record<string, string[]> = {}): typeof api => (path, query) => {
    if (path === '/accounts') {
      const page = Number(query.get('page') ?? 1)
      const result = accounts.slice((page - 1) * 2, page * 2).map((one) => ({ ...one, type: 'standard', settings: {} }))
      return { body: { success: true, errors: [], messages: [], result, result_info: { page, per_page: 2, count: result.length, total_count: accounts.length } } }
    }
    const names = workers[/^\/accounts\/(\w+)\/workers\/scripts$/.exec(path)?.[1] ?? '']
    return names ? { body: { success: true, errors: [], messages: [], result: names.map((id) => ({ id, etag: 'madeup' })) } } : { status: 404, body: { success: false, errors: [], result: null } }
  }
  const names = async (query = '') => JSON.parse(await call('GET', `/api/cloudflare${query}`).text)
  const paths = () => asked.map(({ url }) => url)
  const NOT_LET = { signedIn: true, error: 'Cloudflare did not let Keystore read your Workers.' }
  const NO_ANSWER = { signedIn: true, error: 'Cloudflare did not answer.' }

  beforeEach(() => {
    api = cloudflare([ACCOUNTS[0]], { aaaa1111: ['website', 'newsletter', 'shop'] })
  })
  afterEach(() => {
    for (const { headers } of asked) expect(headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('without a sign-in nothing is asked at Cloudflare', async () => {
    expect(await call('GET', '/api/cloudflare').text).toBe('{"signedIn":false}')
    expect(asked).toEqual([])
    expect(spawned.calls[0].args.slice(1, 6)).toEqual(['auth', 'token', '--json', '--profile', 'keystore-push'])
  })

  it('names the only account and its Workers, sorted', async () => {
    signedIn()
    expect(await names()).toEqual({ signedIn: true, accounts: [ACCOUNTS[0]], workers: ['newsletter', 'shop', 'website'] })
  })

  it('of more accounts names all, and the Workers of the one that is asked for', async () => {
    signedIn()
    api = cloudflare(ACCOUNTS, { aaaa1111: ['website'], bbbb2222: ['shop', 'blog'] })
    expect(await names()).toEqual({ signedIn: true, accounts: ACCOUNTS })
    expect(await names('?account=bbbb2222')).toEqual({ signedIn: true, accounts: ACCOUNTS, workers: ['blog', 'shop'] })
    asked.length = 0
    expect(await names('?account=dddd4444')).toEqual({ signedIn: true, accounts: ACCOUNTS })
    expect(paths()).toEqual(['/accounts?page=1', '/accounts?page=2'])
  })

  it('an account without a Worker has an empty list', async () => {
    signedIn()
    api = cloudflare([ACCOUNTS[0]], { aaaa1111: [] })
    expect(await names()).toEqual({ signedIn: true, accounts: [ACCOUNTS[0]], workers: [] })
  })

  it('asks with the token of the profile, whatever key lies about', async () => {
    signedIn()
    // Beside the `.env` with the same in the folder above.
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'other')
    expect(await names()).toMatchObject({ workers: ['newsletter', 'shop', 'website'] })
    expect(asked).toHaveLength(2)
    expect(JSON.stringify(asked)).not.toContain('other')
  })

  it.each([
    ['{"type":"api_token","token":"other"}'], ['{"type":"oauth"}'], ['no JSON'],
  ])('takes %s for no sign-in', async (printed) => {
    spawned.instead = ['-e', `console.log(${JSON.stringify(printed)})`]
    expect(await names()).toEqual({ signedIn: false })
    expect(asked).toEqual([])
  })

  it('reads the token beside a warning', async () => {
    spawned.instead = ['-e', `console.warn('a warning'); console.log(JSON.stringify({ type: 'oauth', token: '${TOKEN}' }))`]
    expect(await names()).toMatchObject({ workers: ['newsletter', 'shop', 'website'] })
  })

  it('a sign-in that ran out is renewed once, also for two reads at the same time', async () => {
    signedIn(true)
    expect(await Promise.all([names(), names()])).toMatchObject([{ accounts: [ACCOUNTS[0]] }, { accounts: [ACCOUNTS[0]] }])
    expect(renewals).toBe(1)
  })

  it('a push that ends while another read holds the sign-in does not wait for it', async () => {
    spawned.instead = ['-e', 'setTimeout(() => {}, 4000)']
    const before = names()
    await until(() => spawned.calls.length)
    const began = Date.now()
    await expect(ours.needWorker({ account: 'aaaa1111', worker: 'shop', name: 'A' }, AbortSignal.timeout(300))).rejects.toMatchObject({ answer: { ok: false, error: 'Cloudflare did not answer. Nothing was pushed.' } })
    expect(Date.now() - began).toBeLessThan(3_000)
    expect(await before).toEqual({ signedIn: false })
    expect([spawned.calls.length, asked]).toEqual([1, []])
  })

  it('a sign-in that ran out and is refused is none', async () => {
    signedIn(true)
    refuses = true
    expect(await names()).toEqual({ signedIn: false })
    // The second time only to see why.
    expect(renewals).toBe(2)
    expect(asked).toEqual([])
  })

  describe('a sign-in that ran out and that nobody refused is still one', () => {
    const push = () => ours.needWorker({ account: 'aaaa1111', worker: 'shop', name: 'A' }, AbortSignal.timeout(20_000)).then(() => 'there', (error) => error.answer)
    const NOTHING = { ok: false, error: 'Cloudflare did not answer. Nothing was pushed.' }

    it.each([[1], [-1]])('without a network, %i hours before its end', async (hours) => {
      signedIn(hours < 0)
      vi.stubEnv('WRANGLER_TOKEN_URL', 'http://127.0.0.1:1/token')
      vi.stubEnv('CLOUDFLARE_API_BASE_URL', 'http://127.0.0.1:1')
      expect([await names(), await push()]).toEqual([NO_ANSWER, NOTHING])
    })

    it.each([[500, 'oops'], [429, '{"error":"rate_limited"}'], [403, '<!DOCTYPE html>'], [200, '<!DOCTYPE html>']])('when its renewal gets a %i: %s', async (status, body) => {
      signedIn(true)
      renewal = { status, body }
      expect([await names(), await push()]).toEqual([NO_ANSWER, NOTHING])
      // It was left as it is, so it works once Cloudflare answers.
      renewal = undefined
      expect(await push()).toBe('there')
    })
  })

  it.each([
    ['a 403', { status: 403, body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] } }, NOT_LET],
    ['a 401 that is no JSON', { status: 401, body: 'no' }, NOT_LET],
    ['a 500', { status: 500, body: { success: false, errors: [] } }, NO_ANSWER],
    ['no JSON', { body: '<!DOCTYPE html>' }, NO_ANSWER],
    ['JSON of another shape', { body: { success: true, result: [{}] } }, NO_ANSWER],
    ['a way elsewhere', { status: 302, body: '' }, NO_ANSWER],
  ])('%s, for the accounts or the Workers, is one sentence', async (_, answer, says) => {
    signedIn()
    const well = api
    api = (path, query) => (path === '/accounts' ? well(path, query) : answer)
    expect(await names()).toEqual(says)
    expect(asked).toHaveLength(2)
    api = () => answer
    expect(await names()).toEqual(says)
    expect(asked).toHaveLength(3)
  })

  it('no answer at all is one sentence too, after its time', async () => {
    signedIn()
    api = () => 'nothing'
    expect(await ours.readNames(null, 500)).toEqual(NO_ANSWER)
    expect(asked).toHaveLength(1)
    vi.stubEnv('CLOUDFLARE_API_BASE_URL', 'http://127.0.0.1:1')
    expect(await names()).toEqual(NO_ANSWER)
  })
})
