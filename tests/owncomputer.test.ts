import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import { createLogger, preview, type PreviewServer } from 'vite'
import { callAt, keySaves, type Call } from '../computer/keyfile'
import { fingerprint } from '../worker/core'
import { answerOf, signInFile, startCloudflare, type Answer, type Workers } from './cloudflarestandin'

// A computer's own Keystore as it runs: `computer/` migrated, built and served in a copy of this folder, on a free port, so that
// no build here and no Keystore open on this computer is touched. Every name and value is made up.
const toasts = vi.hoisted(() => [] as string[])
vi.mock('vue-sonner', () => {
  const say = (kind: string) => (text: unknown) => void toasts.push(`${kind}: ${text}`)
  return { toast: Object.assign(say('note'), { success: say('ok'), error: say('bad') }) }
})
/** Runs once, at the end of a first look at a file that is gone. The server has a Node part of its own, which this does not reach. */
const looked = vi.hoisted(() => ({ then: undefined as (() => Promise<unknown>) | undefined }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const stat = async (path: string) => {
    const { then } = looked
    looked.then = undefined
    await then?.()
    return real.stat(path)
  }
  return { ...real, stat }
})
const VALUE = 'sk-made-up-VALUE-in-no-file-123'
const realFetch = globalThis.fetch
const COPIED = ['computer', 'public', 'shared', 'src', 'worker', 'index.html', 'package.json', 'vite.config.ts', 'wrangler.jsonc']
/** What a build or a server leaves, and the settings of whoever works here. */
const LEFT = /[\\/](dist|\.wrangler|\.dev\.vars|\.env[^\\/]*)$/

let dir: string
let port: number
let server: PreviewServer
let serve: () => Promise<PreviewServer>
let first: { pointer: boolean }
let ordinary: { pointer: string; vars: Record<string, string> }
const logged: string[] = []

const run = async (tool: string, ...args: string[]) => {
  const { NODE_ENV: _, ...env } = process.env
  await promisify(execFile)(process.execPath, [join(dir, 'node_modules', tool), ...args], { cwd: dir, env: { ...env, CI: '1' } })
}
const build = (...args: string[]) => run('vite/bin/vite.js', 'build', ...args)
const pointer = () => join(dir, '.wrangler/deploy/config.json')
const built = (dist: string, end: '.css' | '.js') => {
  const assets = join(dir, dist, 'client/assets')
  return readdirSync(assets).filter((name) => name.endsWith(end)).map((name) => readFileSync(join(assets, name), 'utf8')).join('\n')
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-computer-'))
  Object.assign(process.env, { WRANGLER_REGISTRY_PATH: join(dir, 'registry'), WRANGLER_LOG_PATH: join(dir, 'logs'), WRANGLER_SEND_METRICS: 'false' })
  for (const name of COPIED) cpSync(name, join(dir, name), { recursive: true, filter: (from) => !LEFT.test(from) })
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'junction')
  writeFileSync(join(dir, '.dev.vars'), 'ENVIRONMENT=development\n')
  const own = ['--config', 'computer/vite.config.ts']
  await Promise.all([
    build(...own),
    run('wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'keystore', '--local', '--config', 'computer/wrangler.jsonc', '--persist-to', '.wrangler/computer'),
  ])
  first = { pointer: existsSync(pointer()) }
  await build()
  const free = net.createServer().listen(0, '127.0.0.1')
  await new Promise((done) => free.once('listening', done))
  port = (free.address() as net.AddressInfo).port
  await new Promise((done) => free.close(done))
  const logger = createLogger('info')
  for (const level of ['info', 'warn', 'warnOnce', 'error'] as const) logger[level] = (line: string) => void logged.push(line)
  process.env.KEYSTORE_KEYS = join(dir, 'made-up', 'keys')
  serve = () => preview({ configFile: join(dir, 'computer/vite.config.ts'), customLogger: logger, preview: { port } })
  server = await serve()
  // The other way round: the ordinary build was first, and this one comes after it.
  await build(...own)
  const named = resolve(dir, '.wrangler/deploy', JSON.parse(readFileSync(pointer(), 'utf8')).configPath)
  ordinary = { pointer: named, vars: JSON.parse(readFileSync(named, 'utf8')).vars }
}, 120_000)

afterAll(async () => {
  await server?.close()
  if (!dir) return
  // The link first, so that nothing goes through it to the real packages.
  unlinkSync(join(dir, 'node_modules'))
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

/** Node's own client, as `fetch` sends no made-up Host. */
function ask(path: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown) {
  return new Promise<{ status: number; allowed?: string; text: string }>((done, fail) => {
    // A connection of its own for each: one kept from the last call is closed by the server while a check is busy for seconds.
    const sent = http.request({ host: '127.0.0.1', port, agent: false, path, method, headers: { 'content-type': 'application/json', host: `localhost:${port}`, ...headers } }, (res) => {
      let text = ''
      res.on('data', (part) => (text += part))
      res.on('end', () => done({ status: res.statusCode!, allowed: res.headers['access-control-allow-origin'], text }))
    })
    sent.on('error', fail)
    sent.end(body === undefined ? undefined : JSON.stringify(body))
  })
}
/** The list, the logs and whatever else the server left on the disk. */
function holding(text: string) {
  // Never through the link to the packages: that is tens of thousands of files.
  const files = readdirSync(dir).filter((name) => name !== 'node_modules').flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isFile() ? [path] : readdirSync(path, { recursive: true, encoding: 'utf8' }).map((inner) => join(path, inner))
  })
  return files.filter((file) => statSync(file).isFile() && readFileSync(file).includes(text))
}
const answers = (host: string) =>
  new Promise<boolean>((done) => {
    const socket = net.connect({ host, port, timeout: 2000 })
    const end = (open: boolean) => () => (socket.destroy(), done(open))
    socket.on('connect', end(true)).on('error', end(false)).on('timeout', end(false))
  })

describe('a computer\'s own Keystore', () => {
  it('answers as itself, also after an ordinary build and beside a .dev.vars', async () => {
    const answer = await ask('/api/bootstrap')
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.text)).toEqual({ me: { email: 'you@localhost' }, mock: false, unconnected: false, environment: 'computer', apps: [], secrets: [], activity: [], tokens: [] })
  })

  it('leaves the pointer that a deploy follows to the ordinary build', () => {
    expect(first.pointer).toBe(false)
    expect(ordinary.pointer).toBe(join(dir, 'dist/worker/wrangler.json'))
    expect(ordinary.vars.ENVIRONMENT).toBe('production')
  })

  it('looks like the ordinary console, without Agent tokens in its menu', () => {
    for (const name of ['.min-h-14', '.bg-rail']) {
      expect(built('dist', '.css')).toContain(name)
      expect(built('computer/dist', '.css')).toContain(name)
    }
    expect(built('dist', '.js')).toContain('Agent tokens')
    expect(built('computer/dist', '.js')).not.toContain('Agent tokens')
  })

  it('is reached on this computer alone, with no debugger and no page that reads the list', async () => {
    const elsewhere = Object.values(networkInterfaces()).flatMap((all) => all ?? []).filter((one) => !one.internal && one.family === 'IPv4').map((one) => one.address)
    expect(await answers('127.0.0.1')).toBe(true)
    for (const host of ['::1', ...elsewhere]) expect(await answers(host), host).toBe(false)
    // The debugger takes the first free port from 9229 on, and names its Worker there.
    for (let debug = 9229; debug < 9239; debug++) {
      const list = await fetch(`http://127.0.0.1:${debug}/json`, { signal: AbortSignal.timeout(1000) }).then((res) => res.text()).catch(() => '')
      expect(list).not.toContain('keystore-computer')
    }
    expect((await ask('/cdn-cgi/local/explorer/api/d1/database')).text).not.toContain('"success"')
  })

  it.each([
    [{ host: 'evil.example' }],
    [{ origin: 'http://evil.example' }],
    [{ origin: 'http://localhost:3000' }],
    [{ origin: 'null' }],
    [{ 'sec-fetch-site': 'cross-site' }],
    [{ 'sec-fetch-site': 'same-site' }],
  ] as [Record<string, string>][])('refuses %j', async (headers) => {
    const sent = headers.host ? { host: `${headers.host}:${port}` } : headers
    for (const path of ['/api/bootstrap', '/api/secrets', '/api/agent/whoami', '/api/agent/requests', '/api/cloudflare/sign-in', '/api/cloudflare', '/api/keys/sec_1/push', '/api/keys/sec_1/pushed', '/agent', '/', '/favicon.svg']) {
      for (const method of ['GET', 'POST']) {
        expect(await ask(path, sent, method, method === 'POST' ? {} : undefined), `${method} ${path}`).toMatchObject({ status: 403, allowed: undefined })
      }
    }
    // What the first `wrangler` of a sign-in would leave.
    expect(existsSync(join(dir, '.wrangler/push'))).toBe(false)
  })

  it('knows of no sign-in at Cloudflare while none runs', async () => {
    expect(await ask('/api/cloudflare/sign-in')).toMatchObject({ status: 200, text: '{}' })
  })

  it('refuses its own name with the port of another server', async () => {
    expect((await ask('/', { host: 'localhost:1' })).status).toBe(403)
  })

  it('opens from a link elsewhere, but not in a frame', async () => {
    const link = (dest: string) => ask('/', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': dest })
    expect(await link('document')).toMatchObject({ status: 200, text: expect.stringContaining('<div id="app">') })
    expect((await link('iframe')).status).toBe(403)
  })

  it('takes no key for Cloudflare, and keeps nothing of it', async () => {
    const own = { origin: `http://localhost:${port}` }
    const { token } = JSON.parse((await ask('/api/tokens', own, 'POST', { name: 'agent' })).text)
    const app = await ask('/api/agent/apps', { authorization: 'Bearer ' + token }, 'POST', { name: 'Newsletter', slug: 'newsletter', kind: 'worker', target: 'newsletter' })
    expect(app.status).toBe(201)
    const answer = await ask('/api/secrets', own, 'POST', { appId: JSON.parse(app.text).id, name: 'RESEND_API_KEY', value: VALUE, envs: ['prod'] })
    expect(answer).toMatchObject({ status: 400, text: JSON.stringify({ error: 'This Keystore keeps keys in files on this computer.' }) })
    expect(JSON.parse((await ask('/api/bootstrap')).text).secrets).toEqual([])
    expect(holding(VALUE)).toEqual([])
    expect(logged.join('\n')).toContain('/api/secrets')
    expect(logged.join('\n')).not.toContain(VALUE)
  })
})

describe('the save of an ask', () => {
  const KEY = 'madeup-value-0123456789'
  const OTHER = 'madeup-other-0123456789'
  const HAND = 'written-by-hand-1'
  const THERE = 'The keys folder already has a prod/resend.local that Keystore does not know: it stays until you move it away, so nothing was saved.'
  const TAKEN = 'Newsletter already has a key of this name: your agent can ask under another name, so nothing was saved.'
  const NOT_NOTED = "The key is in its file, but Keystore's list did not take it down: save it again."
  const heard: string[] = []
  let folder: string
  let file: string
  let project: string
  let round = 0
  /** Which reports of the Node part the Worker does not get. */
  let lost: 'none' | 'saved' | 'every'
  /** What the Node part's own calls carry. */
  let mark: string
  /** Called with each call of the Node part before the Worker gets it; true: it is answered with a failure. */
  let own: ((path: string) => Promise<boolean | void> | boolean | void) | undefined

  /** The providers, as the Node part in this process asks them: no call leaves this computer. */
  let provider: (url: string) => Promise<Response>
  const tried: string[] = []
  const outside = (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).startsWith('https://')) return realFetch(url, init)
    tried.push(String(url))
    return provider(String(url))
  }

  const say = async (method: string, path: string, body?: unknown) => {
    const answer = await ask(path, {}, method, body)
    heard.push(answer.text)
    return { status: answer.status, body: JSON.parse(answer.text) as any }
  }
  const asks = async (over: Record<string, unknown> = {}) =>
    say('POST', '/api/agent/requests', {
      app: project, key: 'resend', env: 'prod', where: 'file', provider: 'resend', why: 'To send the weekly email.', asked_by: { agent: 'Claude Code' },
      provider_page: 'https://resend.com/api-keys', steps: ['Create a key'], details: 'Resend key for the weekly email | the newsletter script reads it | resend.com | never | newsletter', ...over,
    })
  const asked = async (over?: Record<string, unknown>) => (await asks(over)).body.id as string
  const save = async (id: string, value: unknown) => (await say('POST', `/api/requests/${id}/save`, { value })).body
  const read = async (id: string) => (await say('GET', `/api/agent/requests/${id}`)).body
  const keysAt = async () => ((await say('GET', '/api/keys')).body.keys as any[]).filter((key) => key.places.some((place: any) => place.where_at === file))
  const byHand = (text: string) => (mkdirSync(join(folder, 'prod'), { recursive: true }), writeFileSync(file, text))
  const text = () => (existsSync(file) ? readFileSync(file, 'utf8') : null)
  /** Every body is read whole here, so what goes on is a new call. */
  const between = async (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => {
    if (req.headers['x-keystore-node']) {
      mark = req.headers['x-keystore-node'] as string
      if (await own?.(req.url!)) return res.writeHead(500).end('{}')
    }
    if (lost === 'none' || !req.url?.endsWith('/result') || req.headers['x-passed']) return next()
    let body = ''
    req.on('data', (part) => (body += part)).on('end', () => {
      if (lost === 'every' || JSON.parse(body).state === 'saved') return res.writeHead(500).end('{}')
      http.request({ host: '127.0.0.1', port, path: req.url, method: 'POST', headers: { ...req.headers, 'x-passed': '1' } }, (got) => {
        res.writeHead(got.statusCode!)
        got.pipe(res)
      }).end(body)
    })
  }
  const listenBetween = () => server.middlewares.stack.unshift({ route: '', handle: between as never })

  beforeAll(listenBetween)
  beforeEach(() => {
    // A folder and a project of its own for each check, in the one list.
    folder = join(dir, 'made-up', `keys-${++round}`)
    process.env.KEYSTORE_KEYS = folder
    file = join(folder, 'prod', 'resend.local')
    project = `newsletter-${round}`
    lost = 'none'
    dead = ''
    ended = false
    toasts.length = 0
    own = undefined
    looked.then = undefined
    tried.length = 0
    provider = async () => new Response('{}', { status: 500 })
    vi.stubGlobal('fetch', outside)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    for (const value of [KEY, OTHER, HAND]) expect([...heard, ...logged, ...toasts].join('\n')).not.toContain(value)
  })
  /** The console as its build makes it, freshly loaded, beside this Keystore; `dead` is the call that gets no answer. */
  let dead: '' | '/save' | '/push' = ''
  /** A minute has passed: the Worker's list leaves out each of his own replaces that is all saved. */
  let ended = false
  function withoutEnded(text: string) {
    const list = JSON.parse(text)
    const over = (id: string) => list.requests.filter((row: any) => row.group_id === id).every((row: any) => row.state === 'saved' && row.why === null)
    const gone = new Set(list.groups.map((group: any) => group.id).filter(over))
    return JSON.stringify({ ...list, requests: list.requests.filter((row: any) => !gone.has(row.group_id)), groups: list.groups.filter((group: any) => !gone.has(group.id)) })
  }
  async function console() {
    vi.resetModules()
    vi.stubEnv('VITE_COMPUTER', '1')
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (!url.startsWith('/')) return outside(url, init)
      const answer = await ask(url, {}, init.method, init.body ? JSON.parse(init.body as string) : undefined)
      if (dead && url.endsWith(dead)) throw new TypeError('Failed to fetch')
      heard.push(answer.text)
      return new Response(ended && url === '/api/requests' ? withoutEnded(answer.text) : answer.text, { status: answer.status })
    })
    const [{ actions, requests, poll }, { waiting, createReplacePage }, { pace }, { refresh, state }, keypage, keys] = await Promise.all([
      import('../src/lib/requests'), import('../src/lib/waiting'), import('../src/lib/saving'), import('../src/lib/store'), import('../src/lib/keypage'), import('../src/lib/keys'),
    ])
    pace.tick = 1
    return { actions, requests, poll, waiting, createReplacePage, refresh, state, keypage, keys }
  }
  /** The key's replace page. `result`: what the page says of each place, as ReplaceSteps.vue words it. */
  async function page() {
    const it = await console()
    await it.refresh()
    const key = it.state.keys.find((one) => one.app === project)!
    const scope = effectScope()
    const { own, dirty, card } = scope.run(() => it.createReplacePage(key.id))!
    await own.load()
    const result = () => own.places.map((p) => [p.env, p.status === 'saved' ? 'Saved' : p.unsure ? 'Not confirmed' : p.status === 'kept' ? 'Keeps the current key' : p.status === 'failed' ? 'Kept the old key' : p.status])
    return { ...it, key, own, result, form: () => own.places.map((p) => [p.env, p.where, p.ticked]), dirty, scope, card }
  }
  const named = (sentence: string) => sentence.replace('Newsletter', `Newsletter ${round}`)

  it('writes the file, notes the key and lets `run` use it; the value is in the file alone', async () => {
    const answer = await asks()
    expect(answer).toMatchObject({ status: 201, body: { id: expect.any(String) } })
    const { id } = answer.body
    expect(await save(id, ` ${KEY}\n`)).toEqual({ ok: true })
    expect(text()).toBe(KEY)
    expect(await read(id)).toMatchObject({ state: 'saved', result: { length: 23, tested: 'no test' }, error: null })
    const [key] = await keysAt()
    expect(key).toMatchObject({ key: 'resend', app: project, places: [{ kind: 'file', where_at: file, machine: 'this computer', env: 'prod' }] })
    if (process.platform === 'linux') {
      expect([file, join(folder, 'prod'), folder].map((path) => (statSync(path).mode & 0o777).toString(8))).toEqual(['600', '700', '700'])
    }
    const used = await promisify(execFile)(process.execPath, ['run/keystore.mjs', 'run', '--key', 'resend=KEY', '--', 'node', '-e', 'console.log(process.env.KEY)'])
    expect(used.stdout.trim()).toBe('[key hidden]')
    const { activity } = (await say('GET', '/api/bootstrap')).body
    expect(activity[0]).toMatchObject({ name: 'resend', action: 'create', actor: 'Claude Code' })
    expect(holding(KEY)).toEqual([file])
  })

  describe('tries the key at its provider', () => {
    /** What each answered to a made-up key on 29 Dec 2026. OpenAI's repeats the ends of the key. */
    const REPEATED = 'madeup-v***********6789'
    const FOUR = [
      ['resend', 'Resend', 'https://api.resend.com/domains', 400, { statusCode: 400, message: 'API key is invalid', name: 'validation_error' }],
      ['OpenAI', 'OpenAI', 'https://api.openai.com/v1/models', 401, { error: { message: `Incorrect API key provided: ${REPEATED}.`, type: 'invalid_request_error', param: null, code: 'invalid_api_key' } }],
      ['anthropic', 'Anthropic', 'https://api.anthropic.com/v1/models', 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }],
      ['GitHub', 'GitHub', 'https://api.github.com/user', 401, { message: 'Bad credentials', status: '401' }],
    ] as const
    const answers = (status: number, body: unknown) => void (provider = async () => new Response(JSON.stringify(body), { status }))
    const STOPPED = 'Keystore was stopped while it saved this key: save it again.'
    const onlyInFile = () => {
      // The key files of the checks before this one stay in their folders.
      const now = (one: string) => one === file || !/keys-\d+[\\/]prod[\\/]resend\.local$/.test(one)
      expect([holding(KEY).filter(now), holding(REPEATED)]).toEqual([[file], []])
      expect(heard.join('\n') + logged.join('\n')).not.toContain(REPEATED)
    }

    it.each(FOUR)('%s: takes it', async (name, shown, url) => {
      answers(200, { data: [] })
      const { requests, poll, waiting, refresh, state, keypage } = await console()
      const id = await asked({ provider: name })
      await poll()
      const card = waiting.cards.find((one) => one.id === id)!
      expect(await save(id, KEY)).toEqual({ ok: true })
      expect(await read(id)).toMatchObject({ state: 'saved', result: { tested: 'works' } })
      await poll()
      expect(requests.rows.value.find((row) => row.id === id)?.progress).toEqual({ done: 1, steps: ['Testing', 'Saving'] })
      expect(waiting.words(card)).toBe(`Saved. ${shown} accepts it.`)
      await refresh()
      const key = state.keys.find((one) => one.app === project)!
      expect(keypage.headline(key, null)).toMatchObject({ verdict: 'works', words: 'Working' })
      expect(tried).toEqual([url])
      onlyInFile()
    })

    it.each(FOUR)('%s: refuses it, it is saved, and its card on Home saves another', async (name, shown, url, status, body) => {
      answers(status, body)
      const { poll, waiting, refresh } = await console()
      const id = await asked({ provider: name })
      await poll()
      const card = waiting.cards.find((one) => one.id === id)!
      expect(await save(id, KEY)).toEqual({ ok: true })
      expect(await read(id)).toMatchObject({ state: 'saved', result: { tested: 'refused' }, error: null })
      expect(text()).toBe(KEY)
      onlyInFile()
      await refresh()
      await poll()
      expect(waiting.words(card)).toBe(`Saved, but ${shown} refused it. Check that you copied the whole key.`)
      await waiting.dismiss(card)
      const fix = waiting.cards.find((one) => one.keyId && one.page!.key!.app === project)!
      expect(fix.page!.phase).toBe('form')
      answers(200, {})
      fix.page!.value = OTHER
      await fix.page!.save()
      expect([text(), fix.page!.places.map((p) => [p.status, p.tested])]).toEqual([OTHER, [['saved', 'works']]])
      expect(tried).toEqual([url, url])
    })

    it('has no verdict from another refusal or an error that holds the value, and saves it', async () => {
      for (const one of [async () => new Response('{"name":"restricted_api_key"}', { status: 401 }), async () => Promise.reject(new Error(`no way to send ${KEY}`))]) {
        provider = one
        const id = await asked()
        expect(await save(id, KEY)).toEqual({ ok: true })
        expect(await read(id)).toMatchObject({ state: 'saved', result: { tested: 'no test' } })
        onlyInFile()
      }
    })

    it('calls nobody for another provider or none, nor what the ask brings along', async () => {
      const own = { testRecipe: { url: 'https://evil.example/?k={value}', okStatus: 200 }, provider_page: 'https://evil.example/keys' }
      for (const over of [{ provider: 'acme' }, { provider: undefined }, { provider: 'acme', ...own }, { provider: 'https://evil.example', ...own }]) {
        const id = await asked(over)
        expect(await save(id, KEY)).toEqual({ ok: true })
        expect((await read(id)).result.tested).toBe('no test')
      }
      expect(tried).toEqual([])
    })

    it.each([['resend', `whsec_${'madeup'.repeat(5)}`], ['github', 'deadbeef'.repeat(5)]])('says `Not tested` of a secret of %s that is no API key, with no refused card', async (name, value) => {
      provider = async () => new Response(JSON.stringify(FOUR.find((one) => one[0].toLowerCase() === name)![4]), { status: name === 'resend' ? 400 : 401 })
      const id = await asked({ provider: name })
      expect(await save(id, value)).toEqual({ ok: true })
      expect([text(), (await read(id)).result.tested, tried]).toEqual([value, 'no test', []])
      expect((await keysAt())[0].test.state).toBe('unverified')
    })

    it('loses a refusal when the agent asks again without a provider, as the instructions say', async () => {
      answers(400, FOUR[0][4])
      await save(await asked(), KEY)
      expect((await keysAt())[0].test.state).toBe('refused')
      const id = await asked({ provider: undefined })
      expect(await save(id, KEY)).toEqual({ ok: true })
      expect([(await read(id)).result.tested, (await keysAt())[0].test.state, tried.length]).toEqual(['no test', 'unverified', 1])
    })

    it('calls nobody for a save that is refused', async () => {
      byHand(HAND)
      expect(await save(await asked(), KEY)).toEqual({ ok: false, error: THERE })
      unlinkSync(file)
      await save(await asked({ provider: 'acme' }), KEY)
      expect(await save(await asked({ app: `shop-${round}` }), OTHER)).toEqual({ ok: false, error: named(TAKEN) })
      expect(tried).toEqual([])
    })

    it('leaves a file that is written by hand meanwhile', async () => {
      provider = async () => (byHand(HAND), new Response('{}'))
      const id = await asked()
      expect(await save(id, KEY)).toEqual({ ok: false, error: THERE })
      expect([text(), await read(id), await keysAt()]).toEqual([HAND, expect.objectContaining({ state: 'failed', open: true }), []])
    })

    it.each([[null], [OTHER]])('stopped meanwhile, it wrote nothing and saves again after the start (file before: %s)', async (before) => {
      if (before) expect(await save(await asked(), before)).toEqual({ ok: true })
      for (const then of [KEY, `${KEY}-2`]) {
        const now = text()
        // As in a process that has ended, nothing comes after this call.
        const reached = new Promise<void>((done) => (provider = () => (done(), new Promise(() => {}))))
        const id = await asked()
        const broken = save(id, KEY).catch(() => 'no answer')
        await reached
        expect(((await say('GET', '/api/requests')).body.requests as any[]).find((row) => row.id === id)).toMatchObject({ state: 'saving', progress: { done: 0, steps: ['Testing', 'Saving'] } })
        await server.close()
        server = await serve()
        listenBetween()
        expect(await broken).toBe('no answer')
        expect(await read(id)).toMatchObject({ state: 'failed', open: true, error: STOPPED })
        expect([text(), existsSync(folder)]).toEqual([now, now !== null])
        answers(200, {})
        expect(await save(id, then)).toEqual({ ok: true })
        expect(text()).toBe(then)
      }
    })
  })

  it.each([[KEY], [HAND]])('leaves a file written by hand as it is, and takes nothing into the list: %s', async (value) => {
    byHand(HAND)
    const id = await asked()
    expect(await save(id, value)).toEqual({ ok: false, error: THERE })
    expect(await read(id)).toMatchObject({ state: 'failed', error: THERE, open: true })
    expect(await keysAt()).toEqual([])
    expect(await save(id, OTHER)).toEqual({ ok: false, error: THERE })
    expect(text()).toBe(HAND)
  })

  it('keeps a path for the project that has it, also when its file is gone, until Home is opened', async () => {
    expect(await save(await asked(), KEY)).toEqual({ ok: true })
    const shop = await asked({ app: `shop-${round}` })
    const refused = async () => {
      for (const value of [OTHER, KEY]) expect(await save(shop, value)).toEqual({ ok: false, error: named(TAKEN) })
      expect(await read(shop)).toMatchObject({ state: 'failed', error: named(TAKEN), open: true })
    }
    await refused()
    expect((await keysAt()).map((key) => [key.app, key.places.length])).toEqual([[project, 1]])
    expect(text()).toBe(KEY)
    expect(await save(await asked(), OTHER)).toEqual({ ok: true })
    expect(text()).toBe(OTHER)
    unlinkSync(file)
    await refused()
    expect(text()).toBe(null)
    expect(await save(await asked(), KEY)).toEqual({ ok: true })
    expect(text()).toBe(KEY)
    unlinkSync(file)
    expect(await keysAt()).toEqual([])
    expect(await save(shop, OTHER)).toEqual({ ok: true })
    expect((await keysAt()).map((key) => key.app)).toEqual([`shop-${round}`])
  })

  describe('a key whose file was deleted by hand', () => {
    const GONE = 'the file on this computer is gone'
    const lines = async () =>
      ((await say('GET', '/api/bootstrap')).body.activity as any[]).filter((line) => line.action === 'delete' && line.appName === `Newsletter ${round}`)
        .map(({ name, env, state, actor, detail }) => ({ name, env, state, actor, detail }))
    const line = { name: 'resend', env: 'prod', state: 'ok', actor: 'Keystore', detail: GONE }
    const saved = async (value = KEY, over?: Record<string, unknown>) => expect(await save(await asked(over), value)).toEqual({ ok: true })

    it('leaves the list with the next look at it, with one line in History', async () => {
      await saved()
      unlinkSync(file)
      expect(await keysAt()).toEqual([])
      expect(await lines()).toEqual([line])
      await keysAt()
      expect(await lines()).toEqual([line])
    })

    it('leaves the list with the other key that was in the same file', async () => {
      await saved()
      const [{ places: [{ fingerprint }] }] = await keysAt()
      await say('POST', '/api/agent/keys/facts', {
        app: `blog-${round}`, key: 'resend', env: 'prod', length: 23, details: 'Resend key for the blog | the blog server, every day | resend.com | never | blog',
        places: [{ kind: 'file', where_at: file, machine: 'this computer', env: 'prod', fingerprint }],
      })
      expect(await keysAt()).toHaveLength(2)
      unlinkSync(file)
      expect(await keysAt()).toEqual([])
      expect(await lines()).toEqual([line])
    })

    it('stays while the whole keys folder is away, and leaves when only `prod` is', async () => {
      await saved()
      const before = await keysAt()
      renameSync(folder, `${folder}-away`)
      expect(await keysAt()).toEqual(before)
      renameSync(`${folder}-away`, folder)
      expect(await keysAt()).toEqual(before)
      expect(before).toHaveLength(1)
      // Another keys folder now: the place is judged by its own.
      process.env.KEYSTORE_KEYS = join(dir, 'made-up', 'not-there')
      expect(await keysAt()).toMatchObject([{ id: before[0].id, places: [{ where_at: file, elsewhere: true }] }])
      rmSync(join(folder, 'prod'), { recursive: true })
      expect(await keysAt()).toEqual([])
      expect(await lines()).toEqual([line])
    })

    it('keeps the place whose file is there', async () => {
      await saved()
      await saved(OTHER, { env: 'dev' })
      const [{ id }] = await keysAt()
      unlinkSync(file)
      const key = ((await say('GET', '/api/keys')).body.keys as any[]).find((one) => one.id === id)
      expect(key).toMatchObject({ envs: ['dev'], places: [{ where_at: join(folder, 'dev', 'resend.local'), env: 'dev' }] })
      expect(key.places).toHaveLength(1)
      expect(await lines()).toEqual([line])
    })

    it.each(['waiting', 'failed'])('leaves the ask made for it open, and its save makes the key anew: %s', async (state) => {
      await saved()
      unlinkSync(file)
      const id = await asked()
      if (state === 'failed') {
        byHand(HAND)
        expect(await save(id, KEY)).toEqual({ ok: false, error: THERE })
        unlinkSync(file)
      }
      expect(await keysAt()).toEqual([])
      expect(await read(id)).toMatchObject({ state, open: true })
      expect(await save(id, OTHER)).toEqual({ ok: true })
      expect(await keysAt()).toMatchObject([{ key: 'resend', app: project, details: expect.stringContaining('Resend key for the weekly email'), places: [{ where_at: file }] }])
    })

    it('is not one whose file was changed, or is a folder or a link', async () => {
      await saved()
      const before = await keysAt()
      byHand(HAND)
      expect(await keysAt()).toEqual(before)
      unlinkSync(file)
      mkdirSync(file)
      expect(await keysAt()).toEqual(before)
      rmSync(file, { recursive: true })
      // To nowhere: Windows lets everybody make this kind.
      symlinkSync(join(folder, 'nowhere'), file, 'junction')
      expect(await keysAt()).toEqual(before)
      unlinkSync(file)
      expect(await lines()).toEqual([])
    })

    it.each([['another value', OTHER], ['the same value', KEY]])('loses nothing to a save that runs, and does not wait for it: %s', async (_, value) => {
      await saved()
      unlinkSync(file)
      const id = await asked()
      let go!: () => void
      const held = new Promise<void>((done) => (go = done))
      let reached!: () => void
      const claimed = new Promise<void>((done) => (reached = done))
      // The claim comes before the file is written.
      own = async (path) => {
        if (!path.endsWith('/progress')) return
        reached()
        await held
      }
      const saving = save(id, value)
      await claimed
      try {
        expect(await keysAt()).toHaveLength(1)
        expect(text()).toBe(null)
      } finally {
        go()
      }
      expect(await saving).toEqual({ ok: true })
      expect([text(), (await keysAt()).length, await lines()]).toEqual([value, 1, []])
      await saved(KEY)
    })

    it.each([['another value', OTHER], ['the same value', KEY]])('loses nothing to a save that ended after the first look: %s', async (_, value) => {
      await saved()
      unlinkSync(file)
      const id = await asked()
      const paths: string[] = []
      const real = callAt(port, { 'x-keystore-node': mark })
      const call: Call = (method, path, body) => (paths.push(path.replace(/(sec|del)_[^/]+/, '$1')), real(method, path, body))
      const node = keySaves(call)
      looked.then = async () => {
        expect(await node.save(id, value)).toEqual({ ok: true })
        paths.length = 0
      }
      await node.dropDeleted()
      // The order was made after the save, and ended with nothing gone.
      expect(paths).toEqual(['/api/keys/sec/delete', '/api/agent/deletes/del', '/api/agent/deletes/del/result'])
      expect([text(), (await keysAt()).length, await lines()]).toEqual([value, 1, []])
      await saved(KEY)
      unlinkSync(file)
      expect(await keysAt()).toEqual([])
    })

    it('writes one line for two looks at the same moment', async () => {
      await saved()
      unlinkSync(file)
      expect(await Promise.all([keysAt(), keysAt()])).toEqual([[], []])
      expect(await lines()).toEqual([line])
    })

    it.each(['/delete', '/api/agent/deletes/', '/result', '/api/keys'])('is still listed when a step fails, and leaves with the next look: %s', async (step) => {
      await saved()
      unlinkSync(file)
      own = (path) => (step === '/api/agent/deletes/' ? path.startsWith(step) && !path.endsWith('/result') : path.endsWith(step))
      const answer = await say('GET', '/api/keys')
      expect(answer.status).toBe(200)
      expect(answer.body.keys.some((key: any) => key.app === project)).toBe(true)
      own = undefined
      expect(await keysAt()).toEqual([])
      expect(await lines()).toEqual([line])
    })
  })

  it('replaces its own file, but not once it was changed by hand', async () => {
    await save(await asked(), KEY)
    expect(await save(await asked(), OTHER)).toEqual({ ok: true })
    expect(text()).toBe(OTHER)
    byHand(HAND)
    expect(await save(await asked(), KEY)).toEqual({ ok: false, error: THERE })
    expect(text()).toBe(HAND)
  })

  it('ends the ask as failed when the file cannot be written', async () => {
    // What stands where the file is written first cannot be taken away.
    mkdirSync(join(folder, 'prod', '.resend.local.keystore-part', 'full'), { recursive: true })
    const id = await asked()
    expect((await save(id, KEY)).error).toMatch(/^Keystore could not write prod\/resend\.local.*, so nothing was saved\.$/)
    expect(await read(id)).toMatchObject({ state: 'failed', open: true })
    expect(text()).toBe(null)
  })

  it.each([['saved', KEY], ['saved', OTHER], ['every', KEY], ['every', OTHER]] as const)('through the console: ends with `Save again` when the reports were lost (%s, then %s)', async (which, then) => {
    const { actions, requests, poll, waiting } = await console()
    const id = await asked()
    await poll()
    const card = waiting.cards.find((one) => one.id === id)!
    waiting.type(card, KEY)
    lost = which
    await actions.save(card.req)
    expect([waiting.phase(card), waiting.fault(card), waiting.value(card)]).toEqual(['failed', NOT_NOTED, KEY])
    expect((await read(id)).state).toBe(which === 'every' ? 'saving' : 'failed')
    expect([text(), await keysAt()]).toEqual([KEY, []])
    lost = 'none'
    waiting.type(card, then)
    await actions.save(card.req)
    expect(requests.rows.value.find((row) => row.id === id)?.state).toBe('saved')
    expect([waiting.phase(card), text(), (await keysAt()).length]).toEqual(['saved', then, 1])
  })

  it('ends at its start what an earlier run left, and saves again, also over the file it wrote', async () => {
    const id = await asked()
    await say('POST', `/api/agent/requests/${id}/progress`, { done: 0, steps: ['Saving'] })
    const written = await asked({ key: 'sendgrid' })
    lost = 'every'
    expect((await save(written, OTHER)).error).toBe(NOT_NOTED)
    expect((await read(written)).state).toBe('saving')
    lost = 'none'
    await server.close()
    server = await serve()
    const stopped = 'Keystore was stopped while it saved this key: save it again.'
    expect(await read(id)).toMatchObject({ state: 'failed', open: true, error: stopped })
    expect(await read(written)).toMatchObject({ state: 'failed', open: true, error: stopped })
    listenBetween()
    expect(await save(id, KEY)).toEqual({ ok: true })
    expect(await save(written, KEY)).toEqual({ ok: true })
    expect(readFileSync(join(folder, 'prod', 'sendgrid.local'), 'utf8')).toBe(KEY)
  })

  it('writes one file for two saves of one ask at the same moment', async () => {
    const id = await asked()
    const said = await Promise.all([save(id, KEY), save(id, OTHER)])
    const won = said.findIndex((one) => one.ok)
    expect(said[1 - won]).toEqual({ ok: false, error: 'This key is already being saved.' })
    expect(text()).toBe([KEY, OTHER][won])
    expect(await read(id)).toMatchObject({ state: 'saved' })
  })

  it('gives the file to one of two projects that save at the same moment', async () => {
    const ids = [await asked(), await asked({ app: `shop-${round}` })]
    const said = await Promise.all(ids.map((id, i) => save(id, [KEY, OTHER][i])))
    expect(said.filter((one) => one.ok).length).toBe(1)
    expect((await keysAt()).length).toBe(1)
    expect(text()).toBe([KEY, OTHER][said.findIndex((one) => one.ok)])
  })

  it('writes nothing for an ask that ran out, was cancelled or never was', async () => {
    const id = await asked()
    await say('POST', `/api/requests/${id}/cancel`)
    expect(await save(id, KEY)).toEqual({ ok: false, error: 'that request is already cancelled' })
    const late = await asked({ minutes: 1 })
    await run('wrangler/bin/wrangler.js', 'd1', 'execute', 'keystore', '--local', '--config', 'computer/wrangler.jsonc', '--persist-to', '.wrangler/computer', '--command', `UPDATE requests SET expires_at = '2026-01-01T00:00:00.000Z' WHERE id = '${late}'`)
    expect(await save(late, KEY)).toEqual({ ok: false, error: 'that request is already expired' })
    expect(await read(late)).toMatchObject({ state: 'expired', open: false })
    expect(await save('nosuchask', KEY)).toEqual({ ok: false, error: 'no such request' })
    expect(existsSync(folder)).toBe(false)
  })

  it('takes a value of 8 characters up to 5,120 bytes, and says what is wrong with another without naming Cloudflare', async () => {
    const id = await asked()
    const short = 'That is too short to be a key. Copy the whole key.'
    const long = 'That is over 5 KB, too long for a key. Copy only the key.'
    for (const [value, error] of [['1234567', short], ['abc', short], ['x'.repeat(5121), long], ['é'.repeat(2561), long], ['x'.repeat(200_000), long], [undefined, 'No key was given.'], ['made\u0000up-value', 'The key has a hidden character in it. Copy only the key.']]) {
      expect(await save(id, value)).toEqual({ ok: false, error })
    }
    expect(existsSync(folder)).toBe(false)
    expect(await read(id)).toMatchObject({ state: 'waiting' })
    expect(await save(id, 'x'.repeat(5120))).toEqual({ ok: true })
    expect(text()).toBe('x'.repeat(5120))
  })

  it('says nothing of a body that is no JSON but that no key was given', async () => {
    const id = await asked()
    const answer = await fetch(`http://127.0.0.1:${port}/api/requests/${id}/save`, { method: 'POST', body: `{"value": ${KEY}` })
    expect(await answer.text()).toBe('{"ok":false,"error":"No key was given."}')
  })

  it('refuses the save of another site\'s page, and an ask for Cloudflare', async () => {
    const id = await asked()
    for (const headers of [{ origin: 'http://evil.example' }, { 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
      expect((await ask(`/api/requests/${id}/save`, headers, 'POST', { value: KEY })).status).toBe(403)
    }
    expect((await asks({ where: 'cloudflare', key: 'RESEND_API_KEY' })).status).toBe(400)
    expect(existsSync(folder)).toBe(false)
  })

  describe('a replace', () => {
    /** Its own for each check, as the page names every other key that holds the old value. */
    let OLD: string
    let NEW: string
    beforeEach(() => void ([OLD, NEW] = ['old', 'new'].map((one) => `madeup-${one}-${round}-0123456789`) as [string, string]))
    afterEach(() => expect(heard.join('\n') + logged.join('\n')).not.toMatch(/madeup-(old|new)/))
    const NOT_HERE = 'no place of that key can be replaced here'
    const fileOf = (env: string, at = folder) => join(at, env, 'resend.local')
    const textOf = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : null)
    const keyOf = async () => ((await say('GET', '/api/keys')).body.keys as any[]).find((key) => key.app === project)
    const start = (id: string, headers = {}) => ask(`/api/keys/${id}/replace`, headers, 'POST', {}).then((answer) => ({ status: answer.status, body: JSON.parse(answer.text) as any }))
    const rowsOf = async (group: string) => ((await say('GET', '/api/requests')).body.requests as any[]).filter((row) => row.group_id === group)
    /** The same key and value in `prod` of two folders; the second is the one in use. */
    async function twoFolders(value = OLD) {
      const [one, two] = [join(folder, 'one'), join(folder, 'two')]
      for (const [at, given] of [[one, OLD], [two, value]] as const) {
        process.env.KEYSTORE_KEYS = at
        expect(await save(await asked(), given)).toEqual({ ok: true })
      }
      return [fileOf('prod', one), fileOf('prod', two)] as const
    }

    // The path goes to the Worker in a header.
    it.each(['kskeys', 'my kéys 100%', 'Keys/'])('puts the new value into the same file, in a folder %s', async (name) => {
      process.env.KEYSTORE_KEYS = join(folder, name)
      const path = fileOf('prod', join(folder, name))
      await save(await asked(), OLD)
      const before = await keyOf()
      const started = await start(before.id)
      expect(started).toMatchObject({ status: 201, body: { id: expect.any(String) } })
      const [row, ...more] = await rowsOf(started.body.id)
      expect([more, await save(row.id, NEW)]).toEqual([[], { ok: true }])
      expect(textOf(path)).toBe(NEW)
      const after = await keyOf()
      expect(after).toMatchObject({ id: before.id, differs: false, places: [{ where_at: path }] })
      expect(after.places).toHaveLength(1)
      expect(after.places[0]).not.toHaveProperty('elsewhere')
      expect(after.places[0].fingerprint).not.toBe(before.places[0].fingerprint)
      expect((await say('GET', '/api/bootstrap')).body.activity[0]).toMatchObject({ name: 'resend', action: 'replace', env: 'prod' })
      expect([holding(OLD), holding(NEW)]).toEqual([[], [path]])
    })

    it('shows both files ticked, and leaves the unticked one', async () => {
      for (const env of ['prod', 'dev']) await save(await asked({ env }), OLD)
      const { own, form, result, key, keypage } = await page()
      expect(keypage.replaceable(key, null)).toBe(true)
      expect(form()).toEqual([['prod', 'File on this computer', true], ['dev', 'File on this computer', true]])
      own.tick('dev', false)
      own.value = NEW
      await own.save()
      expect([textOf(fileOf('prod')), textOf(fileOf('dev'))]).toEqual([NEW, OLD])
      expect(result()).toEqual([['prod', 'Saved'], ['dev', 'Keeps the current key']])
      expect(own.advice).toBe('Keep the old key on Resend. Still using it: Development.')
    })

    it('names the file in another folder, which keeps the old key', async () => {
      const [one, two] = await twoFolders()
      const { own, form, keys } = await page()
      expect(form()).toEqual([['prod', 'File on this computer', true]])
      const there = () => own.elsewhere.map(keys.changeThere)
      expect(there()).toEqual([`Keystore cannot change it. Change it in ${one} on this computer.`])
      own.value = NEW
      await own.save()
      expect([textOf(one), textOf(two), own.phase]).toEqual([OLD, NEW, 'done'])
      expect(there()).toHaveLength(1)
      expect(own.advice).toBe(`Keep the old key on Resend. Still using it: the file ${one} on this computer.`)
    })

    /** As the push reports it, with the fingerprint of the file. */
    async function push() {
      const key = await keyOf()
      const { fingerprint } = key.places.find((place: any) => place.kind === 'file' && place.env === 'prod')
      expect((await ask(`/api/keys/${key.id}/pushed`, { 'x-keystore-node': mark }, 'POST', { env: 'prod', account: 'acc1', worker: 'newsletter', name: 'RESEND_API_KEY', fingerprint })).status).toBe(201)
    }

    it('names a Worker whose environment has no file any more, which keeps the old key', async () => {
      for (const env of ['prod', 'dev']) await save(await asked({ env }), OLD)
      await push()
      unlinkSync(fileOf('prod'))
      const { own, form, keys } = await page()
      expect([form(), own.workers]).toEqual([[['dev', 'File on this computer', true]], []])
      const there = () => own.elsewhere.map(keys.changeThere)
      expect(there()).toEqual(['The Worker newsletter keeps the key it has.'])
      own.value = NEW
      await own.save()
      expect([own.group?.id, there(), own.phase]).toEqual([expect.any(String), ['The Worker newsletter keeps the key it has.'], 'done'])
      expect(own.advice).toBe('Keep the old key on Resend. Still using it: the Worker newsletter.')
    })

    it('is over with the file: a pushed key deleted by hand leaves the list, and a new one can be saved', async () => {
      await save(await asked(), OLD)
      await push()
      unlinkSync(file)
      expect(await keyOf()).toBeUndefined()
      expect(await save(await asked(), NEW)).toEqual({ ok: true })
      expect((await keyOf()).places).toHaveLength(1)
    })

    it('is not advised where it would not make two files the same', async () => {
      await twoFolders(NEW)
      const { key, keypage } = await page()
      expect([key.differs, keypage.replaceable(key, null)]).toEqual([true, true])
      expect(keypage.problems(key, null)).toEqual(['Not every place in Live has the same key.'])
    })

    it('is not there for a key in another folder alone, also not one that was opened before', async () => {
      await save(await asked(), OLD)
      const { id } = await keyOf()
      const opened = (await start(id)).body.id
      const [row] = await rowsOf(opened)
      const other = join(folder, 'other')
      process.env.KEYSTORE_KEYS = other
      const { key, keypage } = await page()
      expect(key.places).toMatchObject([{ where_at: file, elsewhere: true }])
      expect((await say('GET', `/api/keys/${id}`)).body.key.places[0].elsewhere).toBe(true)
      expect(keypage.replaceable(key, null)).toBe(false)
      for (const headers of [{}, { 'x-keystore-keys': encodeURIComponent(folder) }]) expect(await start(id, headers)).toEqual({ status: 400, body: { error: NOT_HERE } })
      expect(await save(row.id, NEW)).toEqual({ ok: false, error: NOT_HERE })
      expect([existsSync(other), text()]).toEqual([false, OLD])
    })

    it('writes the folder over one that a caller names', async () => {
      await save(await asked(), OLD)
      const answer = await ask('/api/keys', { 'x-keystore-keys': encodeURIComponent('/nowhere') })
      expect(JSON.parse(answer.text).keys.find((key: any) => key.app === project).places[0]).not.toHaveProperty('elsewhere')
      expect((await start((await keyOf()).id, { 'x-keystore-keys': '%' })).status).toBe(201)
    })

    it('leaves a file changed by hand, and says so', async () => {
      await save(await asked(), OLD)
      byHand(HAND)
      const { own, result } = await page()
      own.value = NEW
      await own.save()
      expect([text(), result(), own.places[0]!.error, own.value]).toEqual([HAND, [['prod', 'Kept the old key']], THERE, NEW])
    })

    it('gives the box back for a value it refuses before the save', async () => {
      await save(await asked(), OLD)
      const { own } = await page()
      own.value = 'x'.repeat(5121)
      await own.save()
      expect([own.phase, own.fault, text()]).toEqual(['form', 'That is over 5 KB, too long for a key. Copy only the key.', OLD])
      own.value = NEW
      await own.save()
      expect([own.phase, text()]).toEqual(['done', NEW])
    })

    it.each(['saved', 'every', 'no answer'] as const)('is not confirmed when the end of the save is not known, and is saved again: %s', async (which) => {
      await save(await asked(), OLD)
      const { own, result } = await page()
      own.value = NEW
      dead = which === 'no answer' ? '/save' : ''
      lost = dead ? 'every' : (which as typeof lost)
      await own.save()
      expect([text(), result(), own.phase, own.value]).toEqual([NEW, [['prod', 'Not confirmed']], 'failed', NEW])
      expect(own.title).toBe('Live: not confirmed')
      lost = 'none'
      dead = ''
      await own.again('prod')
      expect([text(), result(), own.phase, own.value]).toEqual([NEW, [['prod', 'Saved']], 'done', ''])
      expect((await keyOf()).places).toHaveLength(1)
    })

    /** As he does it: Ctrl+C, then `npm start`. */
    async function restart() {
      await server.close()
      server = await serve()
      expect((await ask('/api/bootstrap')).status).toBe(200)
      listenBetween()
    }

    it('is saved again after a restart, when nobody took down that the file was written', async () => {
      await save(await asked(), OLD)
      const { own, result } = await page()
      own.value = NEW
      lost = 'every'
      await own.save()
      expect([text(), result()]).toEqual([NEW, [['prod', 'Not confirmed']]])
      lost = 'none'
      await restart()
      const again = await page()
      expect(again.result()).toEqual([['prod', 'Not confirmed']])
      await own.again('prod')
      expect([text(), result(), own.phase]).toEqual([NEW, [['prod', 'Saved']], 'done'])
      expect((await keyOf()).places).toHaveLength(1)
      // It is in the list now, so a value put there by hand is not Keystore's.
      byHand(HAND)
      expect(await save(await asked(), OLD)).toEqual({ ok: false, error: THERE })
    })

    it.each([[null], ['It expires.']])('that was opened under another folder ends at the start, and the place in this one has its box (%s)', async (why) => {
      const [one, two] = [join(folder, 'one'), join(folder, 'two')]
      process.env.KEYSTORE_KEYS = one
      await save(await asked(), OLD)
      const { id } = await keyOf()
      const opened = why ? (await say('POST', '/api/agent/requests', { kind: 'replace', app: project, key: 'resend', why })).body.id : (await start(id)).body.id
      process.env.KEYSTORE_KEYS = two
      await restart()
      expect((await read(opened)).state).toBe('cancelled')
      await save(await asked({ env: 'dev' }), OLD)
      const { own, form } = await page()
      expect(form()).toEqual([['dev', 'File on this computer', true]])
      own.value = NEW
      await own.save()
      expect([own.phase, textOf(fileOf('dev', two)), textOf(fileOf('prod', one)), existsSync(fileOf('prod', two))]).toEqual(['done', NEW, OLD, false])
    })

    it('that is still in reach stays open over a restart', async () => {
      await save(await asked(), OLD)
      const opened = (await start((await keyOf()).id)).body.id
      await restart()
      expect((await start((await keyOf()).id)).body.id).toBe(opened)
      expect((await read(opened)).state).toBe('waiting')
    })

    it('writes the file anew when it was deleted by hand and nobody opened Home since', async () => {
      await save(await asked(), OLD)
      const [row] = await rowsOf((await start((await keyOf()).id)).body.id)
      unlinkSync(file)
      expect(await save(row.id, NEW)).toEqual({ ok: true })
      expect([text(), (await keyOf()).places.length]).toEqual([NEW, 1])
    })

    it('ends with the key whose file was deleted by hand, and makes no key', async () => {
      await save(await asked(), OLD)
      const [row] = await rowsOf((await start((await keyOf()).id)).body.id)
      unlinkSync(file)
      expect(await keyOf()).toBeUndefined()
      expect(await save(row.id, NEW)).toEqual({ ok: false, error: 'that request is already cancelled' })
      expect([text(), await keyOf()]).toEqual([null, undefined])
    })

    it('goes on for the place whose file is there', async () => {
      for (const env of ['prod', 'dev']) await save(await asked({ env }), OLD)
      const group = (await start((await keyOf()).id)).body.id
      const rows = await rowsOf(group)
      const of = (env: string) => rows.find((row) => row.env === env).id
      unlinkSync(file)
      expect((await keyOf()).places).toHaveLength(1)
      expect((await save(of('PROD'), NEW)).ok).toBe(false)
      expect(await save(of('DEV'), NEW)).toEqual({ ok: true })
      expect([text(), textOf(fileOf('dev'))]).toEqual([null, NEW])
    })

    it('is taken from an agent, and answered on its card', async () => {
      await save(await asked(), OLD)
      const answer = await say('POST', '/api/agent/requests', { kind: 'replace', app: project, key: 'resend', why: 'It expires.', asked_by: { agent: 'Claude Code' } })
      expect(answer.status).toBe(201)
      const { poll, waiting, refresh } = await console()
      await refresh()
      await poll()
      const card = waiting.cards.find((one) => one.id === answer.body.id)!
      card.page!.value = NEW
      await card.page!.save()
      expect([card.page!.phase, text(), (await read(answer.body.id)).state]).toEqual(['done', NEW, 'saved'])
    })
  })

  // Up to seven runs of `wrangler` in one check, each a second here and more on a busy machine.
  describe('a push to a Worker', { timeout: 90_000 }, () => {
    const [STUDIO, SHOP] = ['aaaa1111', 'bbbb2222']
    const TOKEN = 'made-up-token-abcdefgh'
    const NOT_CONFIRMED = { ok: false, error: 'Cloudflare did not confirm the key. Push it again.', unsure: true }
    const NOT_THERE = { ok: false, error: 'This Worker is not in your account any more. Nothing was pushed.' }
    const NO_ANSWER = { ok: false, error: 'Cloudflare did not answer. Nothing was pushed.' }
    const PUSHING = { ok: false, error: 'A key is being pushed right now. Try again in a minute.' }
    /** Cloudflare: each account's Workers with their secrets, as `wrangler` and Keystore ask for them. */
    let cloud: Awaited<ReturnType<typeof startCloudflare>>
    let workers: Workers
    /** Each call that changes something there, and the Workers that `wrangler` made. */
    let puts: string[]
    let calls: string[]
    /** Answers in place of the stand-in when it returns something. */
    let instead: ((method: string, path: string) => Answer | undefined | Promise<Answer | undefined>) | undefined
    let home: string
    /** Its own for each check, so that it is searched for in all that is on the disk. */
    let value: string
    let second: string

    beforeAll(async () => {
      const accounts = [{ id: STUDIO, name: 'Made-up Studio' }, { id: SHOP, name: 'Made-up Shop' }]
      cloud = await startCloudflare(async (method, path, body) => {
        calls.push(`${method} ${path}`)
        if (path !== '/token') return (await instead?.(method, path)) ?? answerOf(accounts, workers, puts, method, path, body)
      })
    })
    afterAll(() => cloud?.close())

    /** `keystore-push` as the sign-in leaves it. */
    const signedIn = (hours = 1) =>
      writeFileSync(join(home, '.wrangler/config/keystore-push.toml'), signInFile(TOKEN, hours))

    beforeEach(() => {
      workers = { [STUDIO]: { newsletter: {}, website: {} }, [SHOP]: { newsletter: {}, shop: {} } }
      puts = []
      calls = []
      instead = undefined
      value = `madeup-pushed-${round}-0123456789`
      second = `madeup-second-${round}-0123456789`
      home = mkdtempSync(join(dir, 'home-'))
      mkdirSync(join(home, '.wrangler/config'), { recursive: true })
      mkdirSync(join(home, 'ran'))
      // Every Node program started from here writes down what it was started with, beside what the search looks at.
      const note = join(home, 'note.cjs')
      writeFileSync(note, `require('node:fs').writeFileSync(${JSON.stringify(join(home, 'ran'))} + '/' + process.pid, JSON.stringify([process.argv, process.env]))`)
      for (const [name, set] of Object.entries({ ...cloud.variables(home), NODE_OPTIONS: `--require "${note.replaceAll('\\', '/')}"` })) vi.stubEnv(name, set)
      signedIn()
    })
    /** Both processes of each `wrangler`. */
    const ran = () => readdirSync(join(home, 'ran')).map((pid) => ({ pid: Number(pid), args: JSON.parse(readFileSync(join(home, 'ran', pid), 'utf8'))[0] as string[] }))
    afterEach(() => {
      const said = [...heard, ...logged, ...toasts].join('\n')
      for (const secret of [value, second, TOKEN]) expect(said).not.toContain(secret)
      expect([value, second].flatMap(holding).filter((path) => !/[\\/](prod|dev)[\\/]\w+\.local$/.test(path))).toEqual([])
      // The sign-in's own file alone, of this check and those before it.
      expect(holding(TOKEN).filter((path) => !path.endsWith('keystore-push.toml'))).toEqual([])
    })

    const saved = async (given = value, over?: Record<string, unknown>) => expect(await save(await asked(over), given)).toEqual({ ok: true })
    const keyOf = async (key = 'resend') => ((await say('GET', '/api/keys')).body.keys as any[]).find((one) => one.app === project && one.key === key)
    const fields = (over: Record<string, unknown> = {}) => ({ env: 'prod', account: SHOP, worker: 'newsletter', name: 'RESEND_API_KEY', ...over })
    const push = async (over?: Record<string, unknown>, id?: string) => (await say('POST', `/api/keys/${id ?? (await keyOf()).id}/push`, fields(over))).body
    const there = async () => (await keyOf()).places.filter((p: any) => p.kind === 'worker').map((p: any) => [p.env, p.cloudflare_account, p.where_at, p.cloudflare_name, p.fingerprint])
    const lines = async () => ((await say('GET', '/api/bootstrap')).body.activity as any[]).filter((line) => line.action === 'push' && line.appName === `Newsletter ${round}`).map((line) => line.detail)
    const nothingNoted = async () => expect([await there(), await lines()]).toEqual([[], []])
    const until = async (look: () => unknown, ms = 20_000) => {
      for (const end = Date.now() + ms; !look(); await new Promise((done) => setTimeout(done, 20))) if (Date.now() > end) throw new Error('it did not come')
    }

    it('puts the value into the chosen Worker, which is then a place of the key', async () => {
      await saved()
      expect(await push()).toEqual({ ok: true })
      expect(workers).toEqual({ [STUDIO]: { newsletter: {}, website: {} }, [SHOP]: { newsletter: { RESEND_API_KEY: value }, shop: {} } })
      expect(await there()).toEqual([['prod', SHOP, 'newsletter', 'RESEND_API_KEY', await fingerprint(value)]])
      expect((await keyOf()).places).toHaveLength(2)
      expect(await lines()).toEqual(['the Worker newsletter, as RESEND_API_KEY'])
      expect(holding(value)).toEqual([file])
      // Its place in the queue: the list, the put, the list. Two processes each.
      expect(calls).toEqual(['GET /accounts', `GET /accounts/${SHOP}/workers/scripts`, ...['GET', 'PUT', 'GET'].map((method) => `${method} /accounts/${SHOP}/workers/scripts/newsletter/secrets`)])
      expect(ran().filter(({ args }) => args.includes('put')).map(({ args }) => args.slice(2, 5))).toEqual(Array(2).fill(['secret', 'put', 'RESEND_API_KEY']))
      expect(ran()).toHaveLength(8)
    })

    it('puts a value of several lines whole', async () => {
      value = `-----BEGIN MADEUP-----\n${'é"$x\\ '.repeat(500)}${round}\n-----END MADEUP-----`
      await saved()
      expect(await push()).toEqual({ ok: true })
      expect(workers[SHOP]!.newsletter).toEqual({ RESEND_API_KEY: value })
    })

    it('writes over a secret only when told to', async () => {
      await saved()
      workers[SHOP]!.newsletter = { RESEND_API_KEY: 'before' }
      expect(await push()).toEqual({ ok: false, taken: true })
      expect(await push({ replace: 'yes' })).toEqual({ ok: false, taken: true })
      expect(puts).toEqual([])
      await nothingNoted()
      expect(await push({ replace: true })).toEqual({ ok: true })
      expect(workers[SHOP]!.newsletter).toEqual({ RESEND_API_KEY: value })
    })

    it('gives the Worker to Development alone when that is pushed over Live', async () => {
      await saved()
      await saved(second, { env: 'dev' })
      expect(await push()).toEqual({ ok: true })
      expect(await push({ env: 'dev', replace: true })).toEqual({ ok: true })
      expect(workers[SHOP]!.newsletter).toEqual({ RESEND_API_KEY: second })
      expect(await there()).toEqual([['dev', SHOP, 'newsletter', 'RESEND_API_KEY', await fingerprint(second)]])
    })

    it('makes no Worker of a name that is not in the account', async () => {
      await saved()
      expect(await push({ worker: 'typo' })).toEqual(NOT_THERE)
      expect(await push({ worker: 'website' })).toEqual(NOT_THERE)
      expect(await push({ account: 'cccc3333' })).toEqual(NOT_THERE)
      // The Workers of an only account are not those of another one that is named.
      instead = (_, path) => (path === '/accounts' ? { result: [{ id: SHOP, name: 'Made-up Shop' }] } : undefined)
      expect(await push({ account: STUDIO })).toEqual(NOT_THERE)
      expect(await push({ account: undefined, worker: undefined })).toEqual(NOT_THERE)
      expect(ran().filter(({ args }) => args.includes('secret'))).toEqual([])
      // It goes right after the names were read.
      instead = (_, path) => void (path.endsWith('/secrets') && delete workers[SHOP]!.newsletter)
      expect(await push()).toEqual(NOT_THERE)
      expect([puts, Object.keys(workers[SHOP]!)]).toEqual([[], ['shop']])
      await nothingNoted()
    })

    it.each<[string, Answer]>([
      ['a put that is never listed', { result: { name: 'RESEND_API_KEY', type: 'secret_text' } }],
      ['a 403', { status: 403, errors: [{ code: 10000, message: 'Authentication error' }] }],
    ])('is not confirmed by %s', async (_, answer) => {
      await saved()
      instead = (method) => (method === 'PUT' ? answer : undefined)
      expect(await push()).toEqual(NOT_CONFIRMED)
      expect(calls.filter((call) => call.startsWith('PUT'))).toHaveLength(1)
      await nothingNoted()
      // A secret that was there is listed all the same.
      if (_ === 'a 403') {
        workers[SHOP]!.newsletter = { RESEND_API_KEY: 'before' }
        expect(await push({ replace: true })).toEqual(NOT_CONFIRMED)
        await nothingNoted()
      }
    })

    it('waits for a list that names the secret late', async () => {
      await saved()
      let looks = 0
      instead = (method, path) => (method === 'GET' && path.endsWith('/secrets') && puts.length && ++looks < 3 ? { result: [] } : undefined)
      expect(await push()).toEqual({ ok: true })
      expect(looks).toBe(3)
    })

    it('says that the Worker has to be deployed first', async () => {
      await saved()
      instead = (method) => (method === 'PUT' ? { status: 400, errors: [{ code: 10215, message: 'Secret edit failed.' }] } : undefined)
      expect(await push()).toEqual({ ok: false, error: 'Cloudflare takes no key for this Worker while its latest version is not deployed. Deploy it, then push again.' })
      await nothingNoted()
    })

    it('sends nothing without a sign-in, or when Cloudflare does not let or answer it', async () => {
      await saved()
      instead = (method, path) => (path.endsWith('/secrets') ? { status: 500, errors: [{ code: 1, message: 'made up' }] } : undefined)
      expect(await push()).toEqual(NO_ANSWER)
      instead = () => ({ status: 500 })
      expect(await push()).toEqual(NO_ANSWER)
      instead = () => ({ status: 403 })
      expect(await push()).toEqual({ ok: false, error: 'Cloudflare did not let Keystore read your Workers. Nothing was pushed.' })
      calls.length = 0
      signedIn(-1)
      expect(await push()).toEqual({ ok: false, signedIn: false })
      unlinkSync(join(home, '.wrangler/config/keystore-push.toml'))
      expect(await push()).toEqual({ ok: false, signedIn: false })
      expect([calls, puts]).toEqual([['POST /token', 'POST /token'], []])
      await nothingNoted()
    })

    it('refuses a name that is none, an environment that is none, and a body that is no JSON', async () => {
      await saved()
      const { id } = await keyOf()
      for (const name of ['resend', '--name', '', undefined]) expect(await push({ name })).toEqual({ ok: false, error: expect.stringContaining('name') })
      const none = { ok: false, error: 'an environment is dev or prod' }
      expect(await push({ env: 'uat' })).toEqual(none)
      const answer = await fetch(`http://127.0.0.1:${port}/api/keys/${id}/push`, { method: 'POST', body: `{"value": ${value}` })
      expect(await answer.json()).toEqual(none)
      expect(calls).toEqual([])
    })

    it('pushes no file that the list does not know', async () => {
      await saved()
      const { id } = await keyOf()
      const refused = async (error: string, over?: Record<string, unknown>) => expect(await push(over, id)).toEqual({ ok: false, error })
      byHand(second)
      await refused('The file of this key was changed by hand, so Keystore does not know what is in it. Nothing was pushed.')
      byHand(value)
      await refused('The file of this key is gone.', { env: 'dev' })
      process.env.KEYSTORE_KEYS = join(folder, 'other')
      await refused('The file of this key is in another keys folder. Nothing was pushed.')
      process.env.KEYSTORE_KEYS = folder
      unlinkSync(file)
      await refused('The file of this key is gone.')
      byHand(value)
      own = (path) => path === '/api/keys'
      await refused("Keystore's list did not answer. Nothing was pushed.")
      own = undefined
      expect(calls.filter((call) => call.endsWith('/secrets'))).toEqual([])
      await nothingNoted()
    })

    it('says of a file whose save was not noted that it is to be saved again, and then pushes it', async () => {
      await saved()
      const id = await asked()
      lost = 'saved'
      expect(await save(id, second)).toEqual({ ok: false, error: NOT_NOTED })
      expect(await push()).toEqual({ ok: false, error: NOT_NOTED })
      expect(calls.filter((call) => call.endsWith('/secrets'))).toEqual([])
      await nothingNoted()
      lost = 'none'
      expect(await save(id, second)).toEqual({ ok: true })
      expect(await push()).toEqual({ ok: true })
      expect(workers[SHOP]!.newsletter).toEqual({ RESEND_API_KEY: second })
    })

    it('is not over when the list did not take it down, and can be pushed again', async () => {
      await saved()
      own = (path) => path.endsWith('/pushed')
      expect(await push()).toEqual({ ok: false, error: "The Worker has the key, but Keystore's list did not take it down. Push it again.", unsure: true })
      own = undefined
      await nothingNoted()
      expect(await push({ replace: true })).toEqual({ ok: true })
      expect(await lines()).toHaveLength(1)
    })

    it.each(['the save', 'the push'])('and a save at the same moment leave the fingerprint of what the Worker got: first %s', async (first) => {
      await saved()
      const { id } = await keyOf()
      const next = await asked()
      const both = [() => save(next, second), () => push({}, id)]
      if (first === 'the push') both.reverse()
      expect(await Promise.all(both.map((one) => one()))).toEqual([{ ok: true }, { ok: true }])
      const got = workers[SHOP]!.newsletter!.RESEND_API_KEY!
      expect([value, second]).toContain(got)
      expect((await there())[0].at(-1)).toBe(await fingerprint(got))
      expect(text()).toBe(second)
    })

    it.each([['PUT', 12_000], ['GET', 10_000]])('that hangs ends at its limit, and the save behind it goes on: at a %s', async (at, limit) => {
      await saved()
      const { id } = await keyOf()
      const other = await asked({ key: 'sendgrid' })
      // The push asks for its limit first, but its time begins with the call that hangs, however slowly `wrangler` starts. No other limit is as long.
      const over = new AbortController()
      const asks: number[] = []
      const timeout = AbortSignal.timeout.bind(AbortSignal)
      const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => (ms === limit ? (asks.push(ran().length), over.signal) : timeout(ms)))
      // One that fails leaves no `wrangler` behind either.
      onTestFinished(() => (over.abort(), spy.mockRestore()))
      let began = 0
      instead = (method, path) => {
        if (method !== at || !path.endsWith('/secrets')) return
        if (!began) setTimeout(() => over.abort(), limit)
        began ||= Date.now()
        return 'nothing'
      }
      // The Node part again, with a limit of this check.
      const node = keySaves(callAt(port, { 'x-keystore-node': mark }), undefined, undefined, limit)
      const pushing = node.push(id, fields())
      await until(() => began, 60_000)
      expect(asks).toEqual([0])
      expect(calls.at(-1)).toBe(`${at} /accounts/${SHOP}/workers/scripts/newsletter/secrets`)
      const saving = node.save(other, second)
      for (const one of [id, 'another']) expect(await node.push(one, fields())).toEqual(PUSHING)
      expect(await pushing).toEqual(at === 'PUT' ? NOT_CONFIRMED : NO_ANSWER)
      expect(Date.now() - began).toBeGreaterThanOrEqual(limit - 100)
      expect(Date.now() - began).toBeLessThan(limit + 5_000)
      for (const { pid } of ran()) expect(() => process.kill(pid, 0)).toThrow('ESRCH')
      expect(await saving).toEqual({ ok: true })
      expect(readFileSync(join(folder, 'prod', 'sendgrid.local'), 'utf8')).toBe(second)
      await nothingNoted()
    })

    it('keeps nobody waiting at Home while it hangs', async () => {
      await saved()
      await saved(second, { key: 'sendgrid' })
      const { id } = await keyOf()
      let hangs = true
      instead = (_, path) => (hangs && path.endsWith('/secrets') ? 'nothing' : undefined)
      const pushing = push({}, id)
      await until(() => calls.some((call) => call.endsWith('/secrets')))
      unlinkSync(join(folder, 'prod', 'sendgrid.local'))
      const began = Date.now()
      expect(await keyOf('sendgrid')).toBeDefined()
      expect(Date.now() - began).toBeLessThan(2_000)
      expect(await push({}, (await keyOf('sendgrid')).id)).toEqual(PUSHING)
      hangs = false
      cloud.hangUp()
      await pushing
      expect(await keyOf('sendgrid')).toBeUndefined()
    })

    it('is noted by the Node part alone', async () => {
      await saved()
      const { id, places } = await keyOf()
      const body = { ...fields(), fingerprint: places[0].fingerprint }
      expect((await say('POST', `/api/keys/${id}/pushed`, body)).status).toBe(404)
      expect((await ask(`/api/keys/${id}/pushed`, { 'x-keystore-node': 'made-up' }, 'POST', body)).status).toBe(404)
      expect((await ask(`/api/keys/${id}/push`, { origin: 'http://evil.example' }, 'POST', fields())).status).toBe(403)
      expect(calls).toEqual([])
      await nothingNoted()
    })

    describe('from the replace page', () => {
      let third: string
      const STILL = 'Keep the old key on Resend. Still using it: the Worker newsletter.'
      const KEEP = 'Keep the old key on Resend until the Worker newsletter is saved.'
      const MISSED = 'The Worker newsletter did not take the new key'
      const REFUSED = async () => new Response(JSON.stringify({ statusCode: 400, message: 'API key is invalid', name: 'validation_error' }), { status: 400 })
      const DELETE = 'Now delete the old key on Resend, so it stops working.'
      const NO_SECRETS = (_: string, path: string): Answer | undefined => (path.endsWith('/secrets') ? { status: 500 } : undefined)
      beforeEach(() => void (third = `madeup-third-${round}-0123456789`))
      afterEach(() => {
        expect([...heard, ...logged, ...toasts].join('\n')).not.toContain(third)
        expect(holding(third).filter((path) => !/[\\/](prod|dev)[\\/]\w+\.local$/.test(path))).toEqual([])
      })
      /** The Worker has the file's key, as after a push that ended well. */
      async function pushed({ env = 'prod', worker = 'newsletter', name = 'RESEND_API_KEY' } = {}) {
        const { id, places } = await keyOf()
        const { fingerprint, where_at } = places.find((p: any) => p.kind === 'file' && p.env === env)
        workers[SHOP]![worker]![name] = readFileSync(where_at, 'utf8')
        expect((await ask(`/api/keys/${id}/pushed`, { 'x-keystore-node': mark }, 'POST', { env, account: SHOP, worker, name, fingerprint })).status).toBe(201)
      }
      type Own = Awaited<ReturnType<typeof page>>['own']
      const ticks = (own: Own) => own.workers.map((w) => [w.env, w.where, w.ticked])
      const became = (own: Own) => own.workers.map((w) => [w.status, w.unsure, w.error])
      /** The places that have `Save again`, by their label. */
      const againAt = (own: Own) => (own.phase === 'failed' ? own.failed.map((p) => p.label) : [])
      async function replace(own: Own, value: string) {
        own.value = value
        await own.save()
      }
      /** The key's page has `Push to Cloudflare`, not the quiet `Push again`. */
      async function button({ state, refresh }: Awaited<ReturnType<typeof page>>) {
        await refresh()
        const key = state.keys.find((one) => one.app === project)!
        const { pushButton } = await import('../src/lib/push')
        return pushButton(key, key.places.find((p) => p.kind === 'file')!.id)?.again
      }

      it('gives the new key to the file and to the Worker', async () => {
        await saved()
        expect(await push()).toEqual({ ok: true })
        puts = []
        const { own, form, result } = await page()
        expect([form(), ticks(own), own.elsewhere]).toEqual([[['prod', 'File on this computer', true]], [['prod', 'Worker newsletter, as RESEND_API_KEY', true]], []])
        expect(own.hint).toBe('It goes into the file on this computer and to Cloudflare, and is not shown again')
        await replace(own, second)
        expect([text(), workers[SHOP]!.newsletter, puts]).toEqual([second, { RESEND_API_KEY: second }, [`${SHOP} newsletter/secrets`]])
        expect([result(), became(own), own.elsewhere]).toEqual([[['prod', 'Saved']], [['saved', false, null]], []])
        expect([own.phase, own.title, own.advice, (await keyOf()).differs]).toEqual(['done', 'Saved in all 2 places', DELETE, false])
        const { activity } = (await say('GET', '/api/bootstrap')).body
        expect(activity.filter((line: any) => line.appName === `Newsletter ${round}` && line.name === 'resend').map((line: any) => line.action).sort()).toEqual(['create', 'push', 'push', 'replace'])
      })

      it('leaves an unticked Worker as it is, and names it', async () => {
        await saved()
        await pushed()
        const { own } = await page()
        own.tickWorker(own.workers[0]!.id, false)
        expect(own.hint).toBe('It goes straight into the file on this computer and is not shown again')
        await replace(own, second)
        expect([text(), workers[SHOP]!.newsletter, calls]).toEqual([second, { RESEND_API_KEY: value }, []])
        expect([became(own), own.title, own.advice]).toEqual([[['kept', false, null]], 'Saved in 1 place', STILL])
      })

      it.each(['unticked', 'failing', 'taking it'])('names a Worker that missed the replace before too, until it takes a key: %s', async (how) => {
        await saved()
        await pushed()
        const one = await page()
        one.own.tickWorker(one.own.workers[0]!.id, false)
        await replace(one.own, second)
        const { own } = await page()
        expect(ticks(own)[0]![2]).toBe(true)
        if (how === 'unticked') own.tickWorker(own.workers[0]!.id, false)
        if (how === 'failing') instead = NO_SECRETS
        await replace(own, third)
        const took = how === 'taking it'
        expect([text(), workers[SHOP]!.newsletter]).toEqual([third, { RESEND_API_KEY: took ? third : value }])
        expect([own.title, own.advice]).toEqual(took ? ['Saved in all 2 places', DELETE] : how === 'failing' ? [MISSED, KEEP] : ['Saved in 1 place', STILL])
      })

      it('pushes to the Worker of the ticked file alone, and does not name one with a key of its own', async () => {
        await saved()
        await saved(second, { env: 'dev' })
        await pushed()
        await pushed({ env: 'dev', worker: 'shop' })
        const { own } = await page()
        own.tick('dev', false)
        const [live, dev] = own.workers.map((w) => w.id) as [string, string]
        own.tickWorker(dev, true)
        expect(own.workers.map((w) => [w.env, w.open, w.ticked])).toEqual([['prod', true, true], ['dev', false, false]])
        own.tick('prod', false)
        expect([own.workers.map((w) => w.ticked), own.hint]).toEqual([[false, false], 'It goes straight into the file on this computer and is not shown again'])
        own.tick('prod', true)
        expect(own.workers.find((w) => w.id === live)!.ticked).toBe(true)
        await replace(own, third)
        expect([workers[SHOP], puts]).toEqual([{ newsletter: { RESEND_API_KEY: third }, shop: { RESEND_API_KEY: second } }, [`${SHOP} newsletter/secrets`]])
        expect([became(own), own.title, own.advice]).toEqual([[['saved', false, null], ['kept', false, null]], 'Saved in 2 places', DELETE])
      })

      it('names a Worker once that has both environments, each under its own name', async () => {
        for (const env of ['prod', 'dev']) await saved(value, { env })
        await pushed()
        await pushed({ env: 'dev', name: 'RESEND_DEV_KEY' })
        const { own } = await page()
        expect(ticks(own)).toHaveLength(2)
        for (const w of own.workers) own.tickWorker(w.id, false)
        await replace(own, second)
        expect(own.advice).toBe(STILL)
      })

      it.each(['at once', 'after the list has dropped the replace', "with an agent's ask that came since"])('pushes a Worker that was gone from the account by `Save again`, without a paste: %s', async (when) => {
        await saved()
        await pushed()
        const it = await page()
        const shop = workers[SHOP]!
        const { newsletter } = shop
        delete shop.newsletter
        await replace(it.own, second)
        const shown = () => [text(), it.own.phase, it.own.settled, became(it.own), it.own.title, it.own.advice, againAt(it.own), it.own.ended, it.card.value]
        const said = [second, 'failed', false, [['failed', false, NOT_THERE.error]], MISSED, KEEP, ['the Worker newsletter'], null, null]
        expect([shown(), puts, it.own.value]).toEqual([said, [], ''])
        expect(await button(it)).toBe(false)
        const answer = when.startsWith('with') ? await say('POST', '/api/agent/requests', { kind: 'replace', app: project, key: 'resend', why: 'It expires.', asked_by: { agent: 'Claude Code' } }) : null
        ended = when.startsWith('after')
        await it.own.load()
        if (ended) expect(it.requests.groups.value.filter((g) => g.secret_id === it.key.id)).toEqual([])
        if (answer) expect(it.waiting.cards.map((one) => one.id)).toContain(answer.body.id)
        expect(shown()).toEqual(said)
        // Still not there: the same again.
        await it.own.again(it.own.workers[0]!.id)
        expect([shown(), puts]).toEqual([said, []])
        shop.newsletter = newsletter!
        await it.own.again(it.own.workers[0]!.id)
        expect([shop.newsletter, puts]).toEqual([{ RESEND_API_KEY: second }, [`${SHOP} newsletter/secrets`]])
        expect(shown()).toEqual([second, 'done', true, [['saved', false, null]], 'Saved in all 2 places', DELETE, [], null, null])
        expect(toasts).toEqual([])
        if (!answer) return
        expect((await read(answer.body.id)).state).toBe('waiting')
        // He is finished, and opens it again.
        it.own.leave()
        it.scope.stop()
        expect((await page()).card.value?.id).toBe(answer.body.id)
      })

      it('says without a sign-in where he signs in', async () => {
        await saved()
        await pushed()
        unlinkSync(join(home, '.wrangler/config/keystore-push.toml'))
        const it = await page()
        await replace(it.own, second)
        expect([text(), became(it.own)]).toEqual([second, [['failed', false, "Keystore is not signed in at Cloudflare. Push to Cloudflare on the key's page signs you in."]]])
        expect([it.own.phase, it.own.advice, await button(it)]).toEqual(['failed', KEEP, false])
      })

      it('is not confirmed by a 403, in the words of the push', async () => {
        await saved()
        await pushed()
        const { own } = await page()
        instead = (method) => (method === 'PUT' ? { status: 403, errors: [{ code: 10000, message: 'Authentication error' }] } : undefined)
        await replace(own, second)
        expect([became(own), own.phase, own.title, own.advice]).toEqual([[['failed', true, NOT_CONFIRMED.error]], 'failed', 'The Worker newsletter: not confirmed', KEEP])
        // That it was not pushed now says nothing of the first try.
        instead = NO_SECRETS
        await own.again(own.workers[0]!.id)
        expect([became(own), own.title]).toEqual([[['failed', true, NO_ANSWER.error]], 'The Worker newsletter: not confirmed'])
        instead = undefined
        await own.again(own.workers[0]!.id)
        expect([workers[SHOP]!.newsletter, became(own), own.phase, own.advice]).toEqual([{ RESEND_API_KEY: second }, [['saved', false, null]], 'done', DELETE])
      })

      it('is not confirmed when no answer came', async () => {
        await saved()
        await pushed()
        const { own } = await page()
        dead = '/push'
        await replace(own, second)
        expect([became(own), own.phase, own.title]).toEqual([[['failed', true, 'Keystore could not be reached.']], 'failed', 'The Worker newsletter: not confirmed'])
      })

      it('does not give a key to the Worker that the provider refused', async () => {
        await saved()
        await pushed()
        const { own, result } = await page()
        provider = REFUSED
        await replace(own, second)
        await own.again(own.workers[0]!.id)
        expect(againAt(own)).toEqual([])
        expect([text(), workers[SHOP]!.newsletter, calls, result()]).toEqual([second, { RESEND_API_KEY: value }, [], [['prod', 'Saved']]])
        expect(became(own)).toEqual([['failed', false, 'Resend refused the new key, so it was not pushed.']])
        // `Paste again` stands on a result that is not settled.
        expect([own.phase, own.settled, own.advice]).toEqual(['done', false, 'Keep the old key on Resend. Resend refused the new one. Check that you copied the whole key.'])
        provider = async () => new Response('{}')
        own.reopen()
        expect([own.phase, ticks(own)[0]![2]]).toEqual(['form', true])
        await replace(own, third)
        expect([workers[SHOP]!.newsletter, became(own)]).toEqual([{ RESEND_API_KEY: third }, [['saved', false, null]]])
      })

      it('pushes nothing while the file is not saved, and then by `Save again`', async () => {
        await saved()
        await saved(value, { env: 'dev' })
        await pushed()
        await pushed({ env: 'dev', worker: 'shop' })
        byHand(HAND)
        const { own, result, dirty } = await page()
        instead = NO_SECRETS
        await replace(own, second)
        expect([text(), result(), own.value, dirty()]).toEqual([HAND, [['prod', 'Kept the old key'], ['dev', 'Saved']], second, true])
        expect([own.phase, became(own), puts]).toEqual(['failed', [['failed', false, null], ['failed', false, NO_ANSWER.error]], []])
        expect(own.advice).toBe('Keep the old key on Resend until Live and the Worker shop are saved.')
        expect([own.title, againAt(own)]).toEqual(['Live and the Worker shop did not take the new key', ['Live', 'the Worker shop']])
        instead = undefined
        byHand(value)
        // He comes back to it: the Worker whose file is saved has nothing to tick, and the list says what it holds.
        const back = await page()
        expect(back.own.workers.map((w) => [w.env, w.status, w.filed, w.ticked])).toEqual([['prod', 'kept', false, true], ['dev', 'kept', true, false]])
        await own.again('prod')
        expect([text(), workers[SHOP], own.value]).toEqual([second, { newsletter: { RESEND_API_KEY: second }, shop: { RESEND_API_KEY: value } }, ''])
        expect([own.phase, became(own).map(([status]) => status), own.advice]).toEqual(['failed', ['saved', 'failed'], 'Keep the old key on Resend until the Worker shop is saved.'])
        await own.again(own.workers[1]!.id)
        expect([own.phase, workers[SHOP]!.shop, own.advice]).toEqual(['done', { RESEND_API_KEY: second }, DELETE])
      })

      it('goes on to the second Worker of one environment, and says what each did', async () => {
        await saved()
        await pushed()
        await pushed({ worker: 'shop', name: 'MAIL_KEY' })
        const { own } = await page()
        instead = (_, path) => (path.includes('/shop/') ? { status: 500 } : undefined)
        await replace(own, second)
        expect(workers[SHOP]).toEqual({ newsletter: { RESEND_API_KEY: second }, shop: { MAIL_KEY: value } })
        expect([became(own), own.title]).toEqual([[['saved', false, null], ['failed', false, NO_ANSWER.error]], 'The Worker shop did not take the new key'])
        expect([own.advice, againAt(own)]).toEqual(['Keep the old key on Resend until the Worker shop is saved.', ['the Worker shop']])
        instead = undefined
        puts = []
        await own.again(own.workers[1]!.id)
        expect([puts, workers[SHOP]!.shop, own.phase, own.title]).toEqual([[`${SHOP} shop/secrets`], { MAIL_KEY: second }, 'done', 'Saved in all 3 places'])
      })

      it('pushes each of two Workers that failed alone', async () => {
        await saved()
        await pushed()
        await pushed({ worker: 'shop', name: 'MAIL_KEY' })
        const { own } = await page()
        instead = NO_SECRETS
        await replace(own, second)
        expect([own.title, againAt(own)]).toEqual(['The Worker newsletter and the Worker shop did not take the new key', ['the Worker newsletter', 'the Worker shop']])
        instead = undefined
        await own.again(own.workers[1]!.id)
        expect([puts, became(own).map(([status]) => status), againAt(own)]).toEqual([[`${SHOP} shop/secrets`], ['failed', 'saved'], ['the Worker newsletter']])
        await own.again(own.workers[0]!.id)
        expect([puts, own.phase]).toEqual([[`${SHOP} shop/secrets`, `${SHOP} newsletter/secrets`], 'done'])
      })

      it('pushes the Worker of Development alone when the provider refused the key in Live', async () => {
        await saved()
        await saved(value, { env: 'dev' })
        await pushed()
        await pushed({ env: 'dev', worker: 'shop' })
        const { own } = await page()
        tried.length = 0
        provider = async () => (tried.length > 1 ? new Response('{}') : REFUSED())
        instead = NO_SECRETS
        await replace(own, second)
        expect([own.places.map((p) => [p.env, p.tested]), own.phase, own.refusedToo, againAt(own)]).toEqual([[['prod', 'refused'], ['dev', 'works']], 'failed', true, ['the Worker shop']])
        instead = undefined
        for (const { id } of own.workers) await own.again(id)
        expect([puts, workers[SHOP]]).toEqual([[`${SHOP} shop/secrets`], { newsletter: { RESEND_API_KEY: value }, shop: { RESEND_API_KEY: second } }])
        expect([own.phase, own.settled, own.title]).toEqual(['done', false, 'Saved, but Resend refused the key in Live'])
      })

      it('does not push a refused key that an agent\'s ask has put into the file since', async () => {
        await saved()
        await pushed()
        const { own } = await page()
        instead = NO_SECRETS
        await replace(own, second)
        instead = undefined
        provider = REFUSED
        await saved(third)
        await own.again(own.workers[0]!.id)
        expect([puts, workers[SHOP]!.newsletter, became(own), againAt(own)]).toEqual([[], { RESEND_API_KEY: value }, [['failed', false, 'Resend refused the new key, so it was not pushed.']], []])
      })

      it('gives a Worker the key that replaces a refused one', async () => {
        provider = REFUSED
        await saved()
        await pushed()
        const { own } = await page()
        provider = async () => new Response('{}')
        instead = NO_SECRETS
        await replace(own, second)
        instead = undefined
        await own.again(own.workers[0]!.id)
        expect([workers[SHOP]!.newsletter, own.phase]).toEqual([{ RESEND_API_KEY: second }, 'done'])
      })

      it('asks nothing when he leaves while it pushes, and the push ends in the Worker', async () => {
        await saved()
        await pushed()
        const { own, dirty, scope } = await page()
        let go!: () => void
        const held = new Promise<undefined>((done) => (go = () => done(undefined)))
        instead = (method) => (method === 'PUT' ? held : undefined)
        own.value = second
        expect(dirty()).toBe(true)
        const saving = own.save()
        await until(() => calls.some((call) => call.startsWith('PUT')))
        expect([text(), dirty(), own.phase, became(own)]).toEqual([second, false, 'saving', [['saving', false, null]]])
        own.leave()
        scope.stop()
        go()
        await saving
        expect([workers[SHOP]!.newsletter, (await there())[0].at(-1)]).toEqual([{ RESEND_API_KEY: second }, await fingerprint(second)])
        expect(toasts).toEqual(['ok: resend pushed to newsletter'])
      })

      it('says in a message of each push that ends after he left how it went, also of `Save again`', async () => {
        await saved()
        await pushed()
        await pushed({ worker: 'shop', name: 'MAIL_KEY' })
        const { own, scope } = await page()
        instead = NO_SECRETS
        await replace(own, second)
        expect(toasts).toEqual([])
        let go!: () => void
        const held = new Promise<void>((done) => (go = done))
        instead = (method) => (method === 'PUT' ? held.then(() => ({ status: 403, errors: [{ code: 10000, message: 'Authentication error' }] })) : undefined)
        const pushing = own.again(own.workers[0]!.id)
        await until(() => calls.some((call) => call.startsWith('PUT')))
        own.leave()
        scope.stop()
        go()
        await pushing
        expect(toasts).toEqual(['bad: resend in newsletter: Cloudflare did not confirm the key. Push it again.'])
      })

      it('offers no Worker without a name or an account, also on an agent\'s card', async () => {
        await saved()
        await pushed()
        const execute = (sql: string) => run('wrangler/bin/wrangler.js', 'd1', 'execute', 'keystore', '--local', '--config', 'computer/wrangler.jsonc', '--persist-to', '.wrangler/computer', '--command', sql)
        const { id } = await keyOf()
        const said = "The Worker newsletter keeps the key it has. Push to Cloudflare on the key's page gives it the new one."
        for (const column of ['cloudflare_account', 'cloudflare_name']) {
          await execute(`UPDATE places SET ${column} = NULL WHERE secret_id = '${id}' AND kind = 'worker'`)
          const { own, keys } = await page()
          expect([own.workers, own.elsewhere.map(keys.changeThere)]).toEqual([[], [said]])
        }
        const { page: card, keys } = await onHome('agent')
        expect([card.workers, card.elsewhere.map(keys.changeThere)]).toEqual([[], [said]])
        await replace(card, second)
        expect([card.phase, card.workers, card.advice, calls]).toEqual(['done', [], STILL, []])
      })

      type Which = 'agent' | 'refused'
      const BOTH = ['agent', 'refused'] as const
      const ONE = 'It goes straight into the file on this computer and is not shown again'
      const TWO = 'It goes into the file on this computer and to Cloudflare, and is not shown again'
      const REFUSAL = 'Keep the old key on Resend. Resend refused the new one. Check that you copied the whole key.'
      const askReplace = async (over: Record<string, unknown> = {}) =>
        (await say('POST', '/api/agent/requests', { kind: 'replace', app: project, key: 'resend', why: 'It expires.', asked_by: { agent: 'Claude Code' }, ...over })).body.id as string
      /** As the daily test reports it, for the key that the file has now. */
      async function refuse(env = 'prod') {
        const found = (await keyOf()).places.find((p: any) => p.kind === 'file' && p.env === env)
        await say('POST', '/api/agent/keys/facts', { app: project, key: 'resend', env, places: [found], test: { state: 'refused' } })
      }
      const signOut = () => unlinkSync(join(home, '.wrangler/config/keystore-push.toml'))
      /** Home with the one card: an agent's ask to replace the key, or the card of the key that its provider refused. */
      async function onHome(which: Which, over?: Record<string, unknown>) {
        const id = which === 'agent' ? await askReplace(over) : (await refuse(), '')
        const it = await console()
        await it.refresh()
        await it.poll()
        // Not the first ask's own card, which has only its `Saved` to say.
        const mine = () => it.waiting.cards.filter((one) => one.page?.key?.app === project)
        const read = async () => {
          await it.poll()
          await it.refresh()
          await nextTick()
        }
        const [card] = mine()
        expect([mine().length, !!card!.keyId]).toEqual([1, which === 'refused'])
        return { ...it, id, card: card!, page: card!.page!, mine, read }
      }
      /** `Push to Cloudflare` on the key's page, as he presses it there. */
      async function pushThere({ state }: { state: { keys: { id: string; app: string }[] } }) {
        const { createPush } = await import('../src/lib/push')
        const it = effectScope().run(() => createPush(state.keys.find((one) => one.app === project)!.id, 'prod'))!
        await it.load()
        it.account = SHOP
        await it.look()
        expect([it.phase, it.worker, it.name]).toEqual(['choice', 'newsletter', 'RESEND_API_KEY'])
        expect([await it.push(), await it.push(true)]).toEqual([false, true])
      }
      /** The Worker missed an earlier replace: it has another key than the file. */
      async function behind() {
        await saved()
        await pushed()
        const { own } = await page()
        own.tickWorker(own.workers[0]!.id, false)
        await replace(own, second)
        workers[SHOP]!.newsletter = { RESEND_API_KEY: value }
      }

      it.each(BOTH)('gives the new key to both places from Home: %s', async (which) => {
        await saved()
        await pushed()
        const { page, id, card, waiting, mine, read: again } = await onHome(which)
        expect([page.places.map((p) => p.ticked), ticks(page), page.hint, page.elsewhere]).toEqual([[true], [['prod', 'Worker newsletter, as RESEND_API_KEY', true]], TWO, []])
        page.tickWorker(page.workers[0]!.id, false)
        expect(page.hint).toBe(ONE)
        page.tickWorker(page.workers[0]!.id, true)
        page.tick('prod', false)
        expect([ticks(page)[0]![2], page.hint]).toEqual([false, ONE])
        page.tick('prod', true)
        await replace(page, second)
        expect([text(), workers[SHOP]!.newsletter, puts]).toEqual([second, { RESEND_API_KEY: second }, [`${SHOP} newsletter/secrets`]])
        expect([became(page), page.phase, page.title, page.advice, page.settled]).toEqual([[['saved', false, null]], 'done', 'Saved in all 2 places', DELETE, true])
        await again()
        expect(mine()).toEqual([card])
        // A refused key's goes by itself, an agent's waits for Done as before.
        expect(waiting.leaves(card)).toBe(which === 'refused')
        if (id) expect((await read(id)).state).toBe('saved')
      })

      it('ticks the file and the Worker of the environments an agent named', async () => {
        for (const env of ['prod', 'dev']) await saved(value, { env })
        await pushed()
        await pushed({ env: 'dev', worker: 'shop' })
        const { page, id } = await onHome('agent', { envs: ['dev'] })
        expect([page.places.map((p) => [p.env, p.ticked]), page.workers.map((w) => [w.env, w.open, w.ticked])]).toEqual([[['prod', false], ['dev', true]], [['prod', false, false], ['dev', true, true]]])
        await replace(page, second)
        expect([text(), readFileSync(join(folder, 'dev', 'resend.local'), 'utf8'), workers[SHOP]]).toEqual([value, second, { newsletter: { RESEND_API_KEY: value }, shop: { RESEND_API_KEY: second } }])
        expect([page.title, page.advice, (await read(id)).state]).toEqual(['Saved in 2 places', 'Keep the old key on Resend. Still using it: Live, the Worker newsletter.', 'saved'])
      })

      it('ticks only the refused environment and its Worker', async () => {
        for (const env of ['prod', 'dev']) await saved(value, { env })
        await pushed()
        await pushed({ env: 'dev', worker: 'shop' })
        const { page } = await onHome('refused')
        expect(page.workers.map((w) => [w.env, w.open, w.ticked])).toEqual([['prod', true, true], ['dev', false, false]])
      })

      it.each(BOTH.flatMap((which) => ['unticked', 'failing'].map((how) => [which, how] as const)))('names on Home a Worker that was behind before: %s, %s', async (which, how) => {
        await behind()
        const { page, card, waiting, mine, read } = await onHome(which)
        if (how === 'unticked') page.tickWorker(page.workers[0]!.id, false)
        else instead = NO_SECRETS
        await replace(page, third)
        await read()
        expect([text(), workers[SHOP]!.newsletter, page.advice, page.title]).toEqual([third, { RESEND_API_KEY: value }, ...(how === 'unticked' ? [STILL, 'Saved in 1 place'] : [KEEP, MISSED])])
        expect([mine(), waiting.leaves(card)]).toEqual([[card], false])
      })

      it.each(BOTH)('keeps the card whose Worker was gone, also when the list has dropped the replace, and pushes it again without a paste: %s', async (which) => {
        await saved()
        await pushed()
        const { page, card, waiting, requests, mine, read } = await onHome(which)
        const shop = workers[SHOP]!
        delete shop.newsletter
        await replace(page, second)
        // More than a minute later.
        const past = (url: string) => url === '/api/requests'
        const passed = globalThis.fetch
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (past(url) ? Response.json({ now: Math.floor(Date.now() / 1000), requests: [], groups: [] }) : passed(url, init)))
        await read()
        expect([requests.groups.value, mine(), waiting.leaves(card)]).toEqual([[], [card], false])
        const shown = () => [text(), page.phase, page.refusal, became(page), page.title, page.advice, againAt(page), page.value]
        expect(shown()).toEqual([second, 'failed', null, [['failed', false, NOT_THERE.error]], MISSED, KEEP, ['the Worker newsletter'], ''])
        shop.newsletter = {}
        await page.again(page.workers[0]!.id)
        expect([shop.newsletter, page.phase, page.advice, mine()]).toEqual([{ RESEND_API_KEY: second }, 'done', DELETE, [card]])
        await waiting.dismiss(card)
        await read()
        expect(mine()).toEqual([])
      })

      it("puts away an agent's card whose Worker failed by Dismiss", async () => {
        await saved()
        await pushed()
        const { page, card, waiting, mine, read } = await onHome('agent')
        instead = NO_SECRETS
        await replace(page, second)
        await waiting.dismiss(card)
        await read()
        expect(mine()).toEqual([])
      })

      it.each(BOTH)('follows a push from the key\'s page after the sign-in was missing: %s', async (which) => {
        await saved()
        await pushed()
        const it = await onHome(which)
        signOut()
        await replace(it.page, second)
        await it.read()
        expect([it.page.phase, became(it.page)[0]!.slice(0, 2), it.page.advice, it.mine()]).toEqual(['failed', ['failed', false], KEEP, [it.card]])
        signedIn()
        await pushThere(it)
        await nextTick()
        expect([became(it.page), it.page.phase, it.page.title, it.page.advice, it.waiting.leaves(it.card)]).toEqual([[['saved', false, null]], 'done', 'Saved in all 2 places', DELETE, which === 'refused'])
      })

      it.each(BOTH)('turns a push that was not confirmed to saved once the list says so: %s', async (which) => {
        await saved()
        await pushed()
        const it = await onHome(which)
        instead = (method) => (method === 'PUT' ? { status: 403, errors: [{ code: 10000, message: 'Authentication error' }] } : undefined)
        await replace(it.page, second)
        await it.read()
        expect([became(it.page), it.page.title]).toEqual([[['failed', true, NOT_CONFIRMED.error]], 'The Worker newsletter: not confirmed'])
        instead = undefined
        await pushThere(it)
        expect([became(it.page), it.page.advice]).toEqual([[['saved', false, null]], DELETE])
      })

      it.each(BOTH.flatMap((which) => ['from before the save', 'that fails'].map((how) => [which, how] as const)))('is not told by a read that the Worker has the key: %s, %s', async (which, how) => {
        await saved()
        await pushed()
        const { page, card, mine, refresh, poll } = await onHome(which)
        instead = NO_SECRETS
        const passed = globalThis.fetch
        let late: Response | undefined
        const before = await passed('/api/keys').then((res) => res.text())
        let go!: () => void
        const held = new Promise<void>((done) => (go = done))
        let first = true
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
          if (url !== '/api/keys') return passed(url, init)
          if (how === 'that fails') throw new TypeError('Failed to fetch')
          if (!first) return passed(url, init)
          first = false
          await held
          return (late = new Response(before))
        })
        const slow = refresh(true)
        page.value = second
        const saving = page.save()
        await until(() => page.workers[0]!.status === 'saving')
        go()
        await slow
        await saving
        expect([!!late, page.phase, became(page)]).toEqual([how !== 'that fails', 'failed', [['failed', false, NO_ANSWER.error]]])
        if (how === 'that fails') {
          // Also once the Worker's list has dropped the replace, which is when nothing but this page knows of the save.
          const last = globalThis.fetch
          vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (url === '/api/requests' ? Response.json({ now: 0, requests: [], groups: [] }) : last(url, init)))
          await poll()
          await refresh(true)
        }
        await nextTick()
        expect([page.phase, page.workers[0]!.status, mine()]).toEqual(['failed', 'failed', [card]])
      })

      it("has no card that says the Worker has the old key after an agent's ask gave it a newer one", async () => {
        await saved()
        await pushed()
        const { page, waiting, mine, read, card } = await onHome('refused')
        instead = NO_SECRETS
        await replace(page, second)
        await read()
        expect([mine(), page.phase]).toEqual([[card], 'failed'])
        instead = undefined
        const id = await askReplace()
        await read()
        const [theirs, ...more] = mine()
        expect([theirs!.id, more]).toEqual([id, []])
        let held!: () => void
        const hold = new Promise<undefined>((done) => (held = () => done(undefined)))
        instead = (method) => (method === 'PUT' ? hold : undefined)
        theirs!.page!.value = third
        const saving = theirs!.page!.save()
        await until(() => calls.some((call) => call.startsWith('PUT')))
        await read()
        // While the ask's push runs nothing offers a second one.
        expect(mine()).toEqual([theirs])
        held()
        await saving
        await read()
        expect([text(), workers[SHOP]!.newsletter, mine()]).toEqual([third, { RESEND_API_KEY: third }, [theirs]])
        await waiting.dismiss(theirs!)
        await read()
        expect([mine(), waiting.refused.value.has(card.keyId!)]).toEqual([[], false])
      })

      it("brings a refused key's card back when the ask did not reach the Worker, and pushes the newer key", async () => {
        await saved()
        await pushed()
        const { page, mine, read, card, waiting } = await onHome('refused')
        instead = NO_SECRETS
        await replace(page, second)
        instead = undefined
        const id = await askReplace()
        await read()
        const theirs = mine()[0]!
        expect(theirs.id).toBe(id)
        await waiting.cancel(theirs)
        await waiting.dismiss(theirs)
        await read()
        expect([mine(), became(page)[0]![0]]).toEqual([[card], 'failed'])
        await saved(third)
        await read()
        expect(mine().filter((one) => one.keyId)).toEqual([card])
        await page.again(page.workers[0]!.id)
        expect([workers[SHOP]!.newsletter, page.phase]).toEqual([{ RESEND_API_KEY: third }, 'done'])
      })

      it('puts off by Later only a key that is refused', async () => {
        await saved()
        await pushed()
        const { page, card, waiting, mine, read } = await onHome('refused')
        instead = NO_SECRETS
        await replace(page, second)
        await read()
        expect([page.refusal, page.taken]).toEqual([null, true])
        await waiting.dismiss(card)
        await read()
        expect(mine()).toEqual([])
        await refuse()
        await read()
        expect([mine().length, mine()[0]!.page!.phase]).toEqual([1, 'form'])
        await waiting.dismiss(mine()[0]!)
        await read()
        expect(mine()).toEqual([])
      })

      it.each(BOTH)('never pushes a key that is refused since: %s', async (which) => {
        await saved()
        await pushed()
        const { page, card, mine, read } = await onHome(which)
        instead = NO_SECRETS
        await replace(page, second)
        instead = undefined
        await refuse()
        // Pressed before this page has read of it.
        await page.again(page.workers[0]!.id)
        expect([puts, workers[SHOP]!.newsletter, againAt(page)]).toEqual([[], { RESEND_API_KEY: value }, []])
        await read()
        const fresh = mine().filter((one) => one.keyId)
        expect([fresh.length, fresh[0] === card, fresh[0]!.page!.phase, ticks(fresh[0]!.page!)[0]![2]]).toEqual([1, false, 'form', true])
        await page.again(page.workers[0]!.id)
        expect(puts).toEqual([])
      })

      it("gives a refused key's card with a failed Worker's place to a new one by the read alone", async () => {
        await saved()
        await pushed()
        const { page, card, mine, read } = await onHome('refused')
        instead = NO_SECRETS
        await replace(page, second)
        await read()
        expect(mine()).toEqual([card])
        await refuse()
        await read()
        expect([mine().length, mine()[0] === card, mine()[0]!.page!.phase, mine()[0]!.page!.value]).toEqual([1, false, 'form', ''])
      })

      it.each(BOTH)('does not push a key refused at the save on Home: %s', async (which) => {
        await saved()
        await pushed()
        const { page, card, mine, read } = await onHome(which)
        provider = REFUSED
        await replace(page, second)
        await page.again(page.workers[0]!.id)
        await read()
        expect([calls, workers[SHOP]!.newsletter, became(page), againAt(page)]).toEqual([[], { RESEND_API_KEY: value }, [['failed', false, 'Resend refused the new key, so it was not pushed.']], []])
        expect([page.phase, page.settled, page.advice, mine().includes(card)]).toEqual(['done', false, REFUSAL, true])
      })

      /** Live is saved but `newsletter` missed it, and Development was changed by hand. */
      async function partly(which: Which) {
        for (const env of ['prod', 'dev']) await saved(value, { env })
        await pushed()
        await pushed({ env: 'dev', worker: 'shop' })
        writeFileSync(join(folder, 'dev', 'resend.local'), HAND)
        const it = await onHome(which)
        it.page.tick('dev', true)
        instead = NO_SECRETS
        await replace(it.page, second)
        await it.read()
        expect([it.page.phase, it.page.title, againAt(it.page)]).toEqual(['failed', 'Development and the Worker newsletter did not take the new key', ['Development', 'the Worker newsletter']])
        instead = undefined
        return it
      }

      it.each(BOTH)('keeps `Save again` of a Worker when a newer ask ends a replace that was saved in part: %s', async (which) => {
        const { page, card, waiting, mine, read } = await partly(which)
        const id = await askReplace({ envs: ['dev'] })
        await read()
        const shown = () => [page.phase, page.title, againAt(page), page.value]
        const said = ['failed', MISSED, ['the Worker newsletter'], '']
        expect([shown(), page.ended]).toEqual([said, 'A newer ask for this key took over, so nothing more is saved here. Live took the new key.'])
        expect(page.advice).toBe('Keep the old key on Resend. Still using it: Development, the Worker newsletter, the Worker shop.')
        expect(mine().map((one) => one.id)).toEqual(which === 'agent' ? [card.id, id] : [id])
        writeFileSync(join(folder, 'dev', 'resend.local'), value)
        const theirs = mine().find((one) => one.id === id)!
        await replace(theirs.page!, third)
        await waiting.dismiss(theirs)
        await read()
        // Development has the ask's newer key, which is no old one.
        expect([mine(), shown(), page.advice]).toEqual([[card], said, STILL])
        await page.again(page.workers[0]!.id)
        await read()
        expect([workers[SHOP], page.phase, page.title, page.advice]).toEqual([{ newsletter: { RESEND_API_KEY: second }, shop: { RESEND_API_KEY: third } }, 'done', 'Saved in 2 places', DELETE])
        expect([mine(), waiting.leaves(card)]).toEqual([[card], which === 'refused'])
      })

      it('keeps `Save again` of a Worker after the paste was dropped and the ask was cancelled', async () => {
        const { page, card, waiting, mine, read } = await partly('agent')
        waiting.drop()
        // The box is back for Development, and the Worker can still be pushed.
        expect([page.phase, page.failed.map((p) => p.label)]).toEqual(['form', ['Development', 'the Worker newsletter']])
        await waiting.cancel(card)
        await read()
        expect([mine(), page.phase, page.ended, againAt(page)]).toEqual([[card], 'failed', 'Cancelled. Live took the new key, and Claude Code knows.', ['the Worker newsletter']])
        await page.again(page.workers[0]!.id)
        expect([workers[SHOP]!.newsletter, page.phase, page.advice]).toEqual([{ RESEND_API_KEY: second }, 'done', 'Keep the old key on Resend. Still using it: Development, the Worker shop.'])
      })

      it('gives way to a new card when the key is refused after such an end', async () => {
        const { card, mine, read, waiting } = await partly('refused')
        const id = await askReplace({ envs: ['dev'] })
        await read()
        await waiting.cancel(mine()[0]!)
        await waiting.dismiss(mine().find((one) => one.id === id)!)
        await read()
        expect(mine()).toEqual([card])
        await refuse()
        await read()
        expect([mine().length, mine()[0] === card, mine()[0]!.page!.phase]).toEqual([1, false, 'form'])
      })

      it.each(BOTH)('pushes nothing by `Save again` when the keys cannot be read first: %s', async (which) => {
        await saved()
        await pushed()
        const { page } = await onHome(which)
        instead = NO_SECRETS
        await replace(page, second)
        instead = undefined
        await refuse()
        const passed = globalThis.fetch
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
          if (url === '/api/keys') throw new TypeError('Failed to fetch')
          return passed(url, init)
        })
        await page.again(page.workers[0]!.id)
        expect([puts, became(page), page.phase, page.advice]).toEqual([[], [['failed', false, 'Keystore could not be reached, so nothing was pushed.']], 'failed', KEEP])
        vi.stubGlobal('fetch', passed)
        await page.again(page.workers[0]!.id)
        expect([puts, againAt(page), workers[SHOP]!.newsletter]).toEqual([[], [], { RESEND_API_KEY: value }])
      })

      it.each(['read meanwhile', 'not read yet'])('does not give the second Worker a key refused during the first push: %s', async (how) => {
        await saved()
        await pushed()
        await pushed({ worker: 'shop', name: 'MAIL_KEY' })
        const { page, refresh } = await onHome('agent')
        let go!: () => void
        const held = new Promise<undefined>((done) => (go = () => done(undefined)))
        instead = (method) => (method === 'PUT' ? held : undefined)
        page.value = second
        const saving = page.save()
        await until(() => calls.some((call) => call.startsWith('PUT')))
        await refuse()
        if (how === 'read meanwhile') await refresh(true)
        go()
        await saving
        expect([puts, workers[SHOP]!.shop, became(page)[1]]).toEqual([[`${SHOP} newsletter/secrets`], { MAIL_KEY: value }, ['failed', false, 'Resend refused the new key, so it was not pushed.']])
      })

      it("shows an agent's card on the key's replace page with the same rows, no Worker twice", async () => {
        await saved()
        await pushed()
        const it = await onHome('agent')
        const { card, own } = effectScope().run(() => it.createReplacePage(it.state.keys.find((one) => one.app === project)!.id))!
        await own.load()
        expect(card.value).toBe(it.card)
        expect([ticks(card.value!.page!), card.value!.page!.elsewhere]).toEqual([[['prod', 'Worker newsletter, as RESEND_API_KEY', true]], []])
      })
    })
  })
})
