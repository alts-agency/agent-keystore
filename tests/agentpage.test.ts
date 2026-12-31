import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { answerOf, signInFile, startCloudflare, type Workers } from './cloudflarestandin'

// What an agent reads at /agent of a real Keystore, in a folder with a space in its path, and its calls as they stand there, run
// from another folder. Every name and value is made up.
const VALUE = 'madeup-value-0123456789'
const TOKEN = 'made-up-token-abcdefgh'
const WINDOWS = process.platform === 'win32'
const PATH = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH')!
const COPIED = ['AGENT-INSTRUCTIONS.md', 'computer', 'package.json', 'pnpm-lock.yaml', 'public', 'run', 'scripts', 'shared', 'src', 'worker']
const LEFT = /[\\/](dist|\.wrangler|\.dev\.vars|\.env[^\\/]*)$/
const ADDRESS = 'http://localhost:5173'
const FILE = readFileSync('AGENT-INSTRUCTIONS.md', 'utf8').replaceAll('\r\n', '\n')
const flat = (text: string) => text.replace(/\s+/g, ' ')

let top: string
let dir: string
/** Where the agent works. */
let project: string
let port: number
let keystore: ChildProcess
let served: string
let env: NodeJS.ProcessEnv
const printed: string[] = []
/** All that Keystore printed. */
let said = ''
/** What stands in for Cloudflare, and a home folder with the sign-in there: never this computer's own. */
let cloud: Awaited<ReturnType<typeof startCloudflare>>
let home: string
const workers: Workers = { aaaa1111: { newsletter: {}, website: {} } }

/** On Windows the `bash` of a PowerShell session is WSL: Git's goes first. */
function gitsBashFirst(): Record<string, string> {
  if (!WINDOWS) return {}
  let folder = spawnSync('where', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]!
  while (!existsSync(join(folder, 'bin', 'bash.exe'))) {
    if (dirname(folder) === folder) throw new Error("Git's bash was not found")
    folder = dirname(folder)
  }
  return { [PATH]: join(folder, 'bin') + delimiter + process.env[PATH] }
}

beforeAll(async () => {
  top = mkdtempSync(join(tmpdir(), 'keystore-agent-'))
  dir = join(top, 'a folder')
  project = join(top, 'newsletter')
  mkdirSync(project)
  for (const name of COPIED) cpSync(name, join(dir, name), { recursive: true, filter: (from) => !LEFT.test(from) })
  symlinkSync(resolve('node_modules'), join(dir, 'node_modules'), 'junction')
  writeFileSync(join(project, 'send-newsletter.mjs'), "console.log('Bearer ' + process.env.RESEND_API_KEY)\n")
  env = { ...process.env, ...gitsBashFirst(), KEYSTORE_KEYS: join(top, 'made-up keys') }

  const free = net.createServer().listen(0, '127.0.0.1')
  await new Promise((done) => free.once('listening', done))
  port = (free.address() as net.AddressInfo).port
  await new Promise((done) => free.close(done))
  // Keystore is a process of its own: there the provider is stood in for, before anything else is loaded, and each call to one is noted.
  const standIn = join(top, 'provider.mjs')
  writeFileSync(standIn, `
    import { appendFileSync, readFileSync } from 'node:fs'
    const real = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith('https://')) return real(url, init)
      appendFileSync(${JSON.stringify(join(top, 'tried'))}, url + '\\n')
      return new Response(...JSON.parse(readFileSync(${JSON.stringify(join(top, 'answer.json'))}, 'utf8')))
    }`)
  provider(200, {})
  home = join(top, 'home')
  mkdirSync(join(home, '.wrangler/config'), { recursive: true })
  cloud = await startCloudflare(async (method, path, body) => (path === '/token' ? undefined : answerOf([{ id: 'aaaa1111', name: 'Made-up Studio' }], workers, [], method, path, body)))
  const started = { ...env, ...cloud.variables(home), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(standIn).href}`.trim() }
  keystore = spawn(process.execPath, ['-e', `import(${JSON.stringify(pathToFileURL(join(dir, 'scripts/start.mjs')).href)}).then(({ main }) => main({ port: ${port} }))`], { cwd: dir, env: started, stdio: ['ignore', 'pipe', 'pipe'] })
  await new Promise<void>((done, fail) => {
    for (const out of [keystore.stdout!, keystore.stderr!]) out.on('data', (part) => (said += part).includes('Keystore is open') && done())
    keystore.once('exit', () => fail(new Error(said)))
  })
  served = await (await at('/agent')).text()
}, 120_000)

afterAll(async () => {
  if (keystore && keystore.exitCode === null && keystore.signalCode === null) {
    const ended = new Promise((done) => keystore.once('exit', done))
    keystore.kill(WINDOWS ? 'SIGKILL' : 'SIGINT')
    await ended
  }
  cloud?.close()
  // The link first, so that nothing goes through it to the real packages.
  unlinkSync(join(dir, 'node_modules'))
  rmSync(top, { recursive: true, force: true, maxRetries: 10 })
})

/** What the provider answers from now on. */
const provider = (status: number, body: unknown) => writeFileSync(join(top, 'answer.json'), JSON.stringify([JSON.stringify(body), { status }]))
const at = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init)
/** The person's part, by the console's own calls. */
const paste = async (id: string, value = VALUE) => (await at(`/api/requests/${id}/save`, { method: 'POST', body: JSON.stringify({ value }) })).json()

/** The one call of the served text that holds these words; `put` fills it in. */
function call(words: string, put: Record<string, string> = {}): string {
  const found = [...served.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((match) => match[1]!).filter((text) => text.includes(words))
  expect(found, words).toHaveLength(1)
  return Object.entries(put).reduce((text, [from, to]) => {
    expect(text).toContain(from)
    return text.replaceAll(from, to)
  }, found[0]!.replaceAll(ADDRESS, `http://localhost:${port}`))
}
/** Every file under the test's folder that holds the text: the list, the logs and whatever else was left on the disk. */
function holding(text: string, folder = top): string[] {
  return readdirSync(folder).filter((name) => name !== 'node_modules').flatMap((name) => {
    const path = join(folder, name)
    if (statSync(path).isDirectory()) return holding(text, path)
    return readFileSync(path).includes(text) ? [path] : []
  })
}
/** In bash and in the agent's own folder. */
async function bash(text: string): Promise<{ code: number; out: string; err: string }> {
  const { stdout, stderr, code } = await promisify(execFile)('bash', ['-c', text], { cwd: project, env }).then((ended) => ({ ...ended, code: 0 }), (error) => error)
  printed.push(stdout, stderr)
  return { code, out: stdout, err: stderr }
}
const search = async () => JSON.parse((await bash(call('/api/agent/keys?q='))).out).keys as { name: string; app: string; envs: string[]; places: { kind: string; where_at: string; env: string }[] }[]
const ask = async (put?: Record<string, string>) => JSON.parse((await bash(call('"details"', put))).out) as { id: string; error?: string }
const wait = (id: string) => bash(call('THE_ID', { THE_ID: id })).then(({ out }) => JSON.parse(out) as { state: string; open: boolean; error: string | null; result: { tested: string } | null })
const askReplace = async () => JSON.parse((await bash(call('"kind": "replace"'))).out) as { id: string; error?: string }
/** What step 4 prints of a replace. */
const waitReplace = (id: string) => bash(call('THE_ID', { THE_ID: id })).then(({ out }) => JSON.parse(out) as { state: string; open: boolean; envs: { env: string; id: string; state: string; error: string | null; result: { tested: string } | null }[] })
/** The list as Home reads it, which takes the keys whose files were deleted off it. */
const openHome = async () => ((await (await at('/api/keys')).json()) as { keys: { id: string; key: string; app: string }[] }).keys
const rowsOf = async (group: string) => ((await (await at('/api/requests')).json()) as { requests: { id: string; group_id: string | null }[] }).requests.filter((row) => row.group_id === group)
const RUN = '=RESEND_API_KEY -- node'

describe('/agent', () => {
  it('is the file as plain text, with the real folder in place of the mark', async () => {
    const answer = await at('/agent')
    expect([answer.status, answer.headers.get('content-type')]).toEqual([200, 'text/plain; charset=utf-8'])
    const folder = WINDOWS ? dir.replaceAll('\\', '/') : dir
    expect(folder).toContain(' ')
    expect(await answer.text()).toBe(FILE.split('KEYSTORE_FOLDER').join(folder))
    expect(FILE).toContain('`KEYSTORE_FOLDER` is the folder you cloned')
    expect(served).toContain(`node "${folder}/run/keystore.mjs" run`)
  })

  it('leaves every other address to the console', async () => {
    for (const path of ['/', '/agents', '/history']) expect(await (await at(path)).text(), path).toContain('<div id="app">')
  })
})

describe('the calls of the text', () => {
  it('get a key from the ask to its use, and again after its file was deleted', async () => {
    expect(await search()).toEqual([])
    const first = await ask()
    const { requests } = (await (await at('/api/requests')).json()) as { requests: unknown[] }
    expect(requests).toMatchObject([{ id: first.id, key: 'resend', project: 'Newsletter', env: 'PROD', state: 'waiting' }])

    // The agent waits already when the person pastes.
    const waited = wait(first.id)
    await expect.poll(() => paste(first.id)).toEqual({ ok: true })
    expect(await waited).toMatchObject({ state: 'saved', result: { tested: 'works' } })
    expect(readFileSync(join(top, 'tried'), 'utf8')).toBe('https://api.resend.com/domains\n')
    expect(await bash(call(RUN))).toEqual({ code: 0, out: 'Bearer [key hidden]\n', err: '' })

    const file = join(env.KEYSTORE_KEYS!, 'prod', 'resend.local')
    expect(readFileSync(file, 'utf8')).toBe(VALUE)
    unlinkSync(file)
    expect(await search()).toMatchObject([{ name: 'resend', app: 'newsletter' }])
    const gone = await bash(call(RUN))
    expect(gone).toMatchObject({ code: 66, out: '' })
    // The text names this line and says what to do.
    expect(gone.err).toContain('there is no resend.local or resend.json in the prod folder')
    expect(flat(served)).toContain("`there is no resend.local or resend.json in the prod folder` (exit code 66) for a key that the list has: its file was deleted. Ask for that key again, step 3, for the project that the list names and under the same name.")

    const again = await ask()
    expect(await paste(again.id)).toEqual({ ok: true })
    expect(await wait(again.id)).toMatchObject({ state: 'saved' })
    expect(await bash(call(RUN))).toMatchObject({ code: 0, out: 'Bearer [key hidden]\n' })
  })

  it('print what the provider said of the key, and the text says what each word means', async () => {
    provider(400, { statusCode: 400, message: 'API key is invalid', name: 'validation_error' })
    const { id } = await ask()
    expect(await paste(id)).toEqual({ ok: true })
    provider(200, {})
    expect(await wait(id)).toMatchObject({ state: 'saved', result: { tested: 'refused' } })
    expect(printed.at(-2)).toContain('"tested":"refused"')
    for (const said of ['`"tested":"works"`: the provider takes the key.', '`"tested":"refused"`: the provider does not take the key. Tell the person, and ask again, step 3, when they are ready', '`"tested":"no test"` is no fault', 'Leave out `provider` also for a secret that is not an API key', 'If the secret is not an API key, the refusal says nothing about it: ask again without `provider`.']) expect(flat(served)).toContain(said)
  })

  it('use a key of dev', async () => {
    const { id } = await ask({ '"env": "prod"': '"env": "dev"' })
    expect(await paste(id)).toEqual({ ok: true })
    expect(await bash(call('--env dev'))).toEqual({ code: 0, out: 'Bearer [key hidden]\n', err: '' })
  })

  it('hold for a key that another project has: another name can be saved, the same one cannot', async () => {
    const shop = { '"app": "newsletter"': '"app": "shop"' }
    const refused = await ask(shop)
    await paste(refused.id)
    expect(await wait(refused.id)).toMatchObject({ state: 'failed', open: true, error: expect.stringContaining('Newsletter already has a key of this name') })
    const other = await ask({ ...shop, '"key": "resend"': '"key": "resend-shop"' })
    expect(await paste(other.id)).toEqual({ ok: true })
    expect(flat(served)).toContain('Another project has it: use it, step 5, if it is meant for this work too. Else ask for a key under another name, such as `resend-shop`.')
  })

  it.each(['expired', 'cancelled'])('print %s, and the text says to wait for the person', async (state) => {
    const { id } = await ask({ '"key": "resend"': '"key": "sendgrid"' })
    if (state === 'cancelled') await at(`/api/requests/${id}/cancel`, { method: 'POST' })
    else {
      const late = `UPDATE requests SET expires_at = '2026-01-01T00:00:00.000Z' WHERE id = '${id}'`
      await promisify(execFile)(process.execPath, [join(dir, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'execute', 'keystore', '--local', '--config', 'computer/wrangler.jsonc', '--persist-to', '.wrangler/computer', '--command', late], { cwd: dir, env: { ...env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
    }
    expect(await wait(id)).toMatchObject({ state, open: false })
    expect(flat(served)).toContain('`cancelled` or `expired`: nothing was saved. Tell the person, and do not ask again before they are back or say so.')
  })

  it('take the ends that the text gives for `details`', async () => {
    for (const end of ['3 Mar 2027', 'not known, asked 3 Mar 2027']) {
      expect(served).toContain(`\`${end}\``)
      expect((await ask({ '| never |': `| ${end} |`, '"key": "resend"': '"key": "sendgrid"' })).id, end).toBeTruthy()
    }
  })

  /** Only `resend`, of `prod` or the one named, saved with a made-up value of its own. */
  async function onlyResend(value: string, name = 'prod') {
    for (const folder of ['prod', 'dev']) for (const name of ['resend', 'resend-shop']) rmSync(join(env.KEYSTORE_KEYS!, folder, `${name}.local`), { force: true })
    expect((await openHome()).filter((one) => one.key.startsWith('resend'))).toEqual([])
    const { id } = await ask({ '"env": "prod"': `"env": "${name}"` })
    expect(await paste(id, value)).toEqual({ ok: true })
    return id
  }
  const inProd = () => join(env.KEYSTORE_KEYS!, 'prod', 'resend.local')

  const WHICH = "import { createHash } from 'node:crypto'\nconsole.log(createHash('sha256').update(process.env.RESEND_API_KEY).digest('hex'))\n"
  /** The call of step 5 for this environment, with a program that says which key it got: its fingerprint, as the value itself is hidden. */
  const runs = (name: string) => bash(call(name === 'dev' ? '--env dev' : RUN, { 'node send-newsletter.mjs': 'node which-key.mjs' }))
  const got = (value: string) => ({ code: 0, out: `${createHash('sha256').update(value).digest('hex')}\n`, err: '' })

  it.each([
    ['dev', 'prod', 'was never saved', ['prod']],
    ['prod', 'dev', 'had its file deleted', ['prod', 'dev']],
    ['prod', 'dev', 'had its file deleted and left the list', ['dev']],
  ])('ask for the key of %s when only the one of %s is there, as the other %s', async (needed, other, how, envs) => {
    writeFileSync(join(project, 'which-key.mjs'), WHICH)
    const file = (folder: string) => join(env.KEYSTORE_KEYS!, folder, 'resend.local')
    const old: Record<string, string> = { prod: 'madeup-live-0123456789', dev: 'madeup-develop-0123456789' }
    await onlyResend(old.prod!)
    if (needed === 'prod') {
      expect(await paste((await ask({ '"env": "prod"': '"env": "dev"' })).id, old.dev)).toEqual({ ok: true })
      // A key that has the environment is used at once.
      for (const one of ['prod', 'dev']) expect(await runs(one)).toEqual(got(old[one]!))
      unlinkSync(file('prod'))
      if (how.endsWith('list')) await openHome()
    }
    const listed = (await search()).find((one) => one.name === 'resend')!
    expect(listed.envs).toEqual(envs)
    const line = await runs(needed)
    expect(line).toMatchObject({ code: 66, out: '' })
    expect(line.err).toContain(`--env ${other} takes it from there`)
    expect(flat(served)).toContain('The work needs a key of one environment: `prod` for live work, `dev` to develop and to try something. Look whether the `envs` of the key hold it before you use the key.')
    expect(flat(served)).toContain('Only when it says that there is no such file, ask for the key, step 3, with the `env` that the work needs, for the project that the list names and under the same name.')
    expect(flat(served)).toContain(`\`--env ${other} takes it from there\``)
    expect(flat(served)).toContain('Do not switch to it by yourself. Ask for the key with the `env` that the work needs, step 3, for the project that the list names and under the same name. Use the other one only when the person says so.')

    const { id } = await ask({ '"app": "newsletter"': `"app": "${listed.app}"`, '"env": "prod"': `"env": "${needed}"` })
    expect(await paste(id, 'madeup-asked-0123456789')).toEqual({ ok: true })
    expect(await wait(id)).toMatchObject({ state: 'saved', result: { tested: 'works' } })
    expect(await runs(needed)).toEqual(got('madeup-asked-0123456789'))
    expect(await runs(other)).toEqual(got(old[other]!))
    expect(readFileSync(file(other), 'utf8')).toBe(old[other])
    expect((await search()).find((one) => one.name === 'resend')!.envs).toEqual(['prod', 'dev'])
  })

  it.each([['dev', 'prod'], ['prod', 'dev']])('use a key of %s that the person put there by hand, which the list does not show', async (needed, other) => {
    writeFileSync(join(project, 'which-key.mjs'), WHICH)
    await onlyResend('madeup-saved-0123456789', other)
    mkdirSync(join(env.KEYSTORE_KEYS!, needed), { recursive: true })
    writeFileSync(join(env.KEYSTORE_KEYS!, needed, 'resend.local'), 'madeup-by-hand-0123456789')
    await openHome()
    expect((await search()).find((one) => one.name === 'resend')!.envs).toEqual([other])
    expect(await runs(needed)).toEqual(got('madeup-by-hand-0123456789'))
    // An ask would end with nothing saved, so the text has the command run first.
    const { id } = await ask({ '"env": "prod"': `"env": "${needed}"` })
    await paste(id)
    expect(await wait(id)).toMatchObject({ state: 'failed', error: expect.stringContaining(`The keys folder already has a ${needed}/resend.local that Keystore does not know`) })
    await at(`/api/requests/${id}/cancel`, { method: 'POST' })
    expect(flat(served)).toContain('The key you would use has only the other environment: run the command of step 5 for the one that the work needs all the same, as the list does not show a file that the person put there by hand. Only when')
  })

  it('leave the live key in its Worker when the agent asks for one of dev', async () => {
    const live = 'madeup-live-0123456789'
    await onlyResend(live)
    const signIn = join(home, '.wrangler/config/keystore-push.toml')
    writeFileSync(signIn, signInFile(TOKEN))
    await at('/api/cloudflare')
    const { id: key } = (await openHome()).find((one) => one.key === 'resend')!
    expect(await (await at(`/api/keys/${key}/push`, { method: 'POST', body: JSON.stringify({ env: 'prod', account: 'aaaa1111', worker: 'website', name: 'RESEND_API_KEY', replace: false }) })).json()).toEqual({ ok: true })
    rmSync(signIn)
    const { id } = await ask({ '"env": "prod"': '"env": "dev"' })
    expect(await paste(id, 'madeup-develop-0123456789')).toEqual({ ok: true })
    expect(await bash(call('--env dev'))).toMatchObject({ code: 0 })
    expect(workers.aaaa1111!.website!.RESEND_API_KEY).toBe(live)
    // The `env` by which the text tells the Workers apart.
    expect((await search()).find((one) => one.name === 'resend')!.places).toContainEqual(expect.objectContaining({ kind: 'worker', where_at: 'website', env: 'prod' }))
    expect(flat(served)).toContain('The key it has stays as it is, and so does a Worker that has it, unless the person wants another key there, step 6.')
    expect(flat(served)).toContain('Do not have a key of the other environment pushed there by yourself, only when the person says so.')
    // Each sentence that sends a new key to a Worker, or lets it write over the old one, speaks of the same environment.
    const pushes = flat(served).split(/(?<=\.) /).filter((one) => /tell the person to push it|pushes them again|right when the Worker has/.test(one))
    expect(pushes).toHaveLength(5)
    for (const one of pushes) expect(one).toContain('of that same `env`')
  })

  it('take a Worker that was developed with the key of dev live, when the person wants it', async () => {
    const [develop, live] = ['madeup-develop-0123456789', 'madeup-live-0123456789']
    const there = () => workers.aaaa1111!.shop!.RESEND_API_KEY
    const place = async () => (await search()).find((one) => one.name === 'resend')!.places.filter((one) => one.kind === 'worker').map((one) => [one.where_at, one.env])
    const push = async (name: string, replace = false) => {
      const { id } = (await openHome()).find((one) => one.key === 'resend')!
      return (await at(`/api/keys/${id}/push`, { method: 'POST', body: JSON.stringify({ env: name, account: 'aaaa1111', worker: 'shop', name: 'RESEND_API_KEY', replace }) })).json()
    }
    await onlyResend(develop, 'dev')
    workers.aaaa1111!.shop = {}
    const signIn = join(home, '.wrangler/config/keystore-push.toml')
    writeFileSync(signIn, signInFile(TOKEN))
    await at('/api/cloudflare')
    expect(await push('dev')).toEqual({ ok: true })
    expect([await place(), there()]).toEqual([[['shop', 'dev']], develop])

    expect((await bash(call(RUN))).code).toBe(66)
    expect(await paste((await ask()).id, live)).toEqual({ ok: true })
    // The ask alone leaves the Worker as it is.
    expect([await place(), there()]).toEqual([[['shop', 'dev']], develop])
    expect(await push('prod')).toEqual({ ok: false, taken: true })
    expect(await push('prod', true)).toEqual({ ok: true })
    expect([await place(), there()]).toEqual([[['shop', 'prod']], live])
    rmSync(signIn)
    delete workers.aaaa1111!.shop
    expect(flat(served)).toContain('When they want a Worker that has the key of `dev` to go live, that is their word: it gets the key of `prod` in place of the other, under the same name.')
    expect(flat(served)).toContain('and when the person wants the key of the other environment there, such as to go live; otherwise tell the person which name to use.')
    // No ban stands in the way of it.
    expect(flat(served)).not.toMatch(/Never have a key/)
  })

  it('never have the agent change `--env` without the word of the person', () => {
    const points = served.replace(/^```bash\n[\s\S]*?^```$/gm, '').split(/\n\n|\n(?=- )/).map(flat).filter((point) => point.includes('--env'))
    expect(points).toEqual([
      'To develop, the key of `dev`. Without `--env dev` the command takes the live key:',
      expect.stringMatching(/Do not switch to it by yourself\..* Use the other one only when the person says so\.$/),
    ])
  })

  it('replace a key: how it went stands in `envs`, as the text says', async () => {
    const [before, after] = ['madeup-before-0123456789', 'madeup-after-0123456789']
    await onlyResend(before)
    const { id } = await askReplace()
    writeFileSync(inProd(), 'madeup-by-hand-0123456789')
    const [row] = await rowsOf(id)
    expect((await paste(row!.id, after)).ok).toBe(false)
    const failed = await waitReplace(id)
    expect(failed).toMatchObject({ state: 'failed', open: true, envs: [{ env: 'prod', state: 'failed', result: null, error: expect.stringContaining('The keys folder already has a prod/resend.local that Keystore does not know') }] })
    expect(failed).not.toHaveProperty('error')
    expect(failed).not.toHaveProperty('result')

    writeFileSync(inProd(), before)
    expect(await paste(row!.id, after)).toEqual({ ok: true })
    const saved = await waitReplace(id)
    expect(saved).toMatchObject({ state: 'saved', open: false, envs: [{ state: 'saved', error: null, result: { tested: 'works' } }] })
    expect(saved).not.toHaveProperty('result')

    provider(400, { statusCode: 400, message: 'API key is invalid', name: 'validation_error' })
    const next = await askReplace()
    expect(await paste((await rowsOf(next.id))[0]!.id, before)).toEqual({ ok: true })
    provider(200, {})
    expect(await waitReplace(next.id)).toMatchObject({ state: 'saved', envs: [{ state: 'saved', result: { tested: 'refused' } }] })
    expect(flat(served)).toContain('`tested` and `error` are not at the top: they stand in `envs`, one entry for each environment, with that environment\'s own `state`.')
    expect(flat(served)).toContain('- `failed`: tell the person what `error` in `envs[]` says.')
    expect(flat(served)).toContain('`"tested":"refused"` in `envs[].result`: the refused key is in the file, but it is not pushed, and the Worker keeps the old one.')
  })

  it('replace a key of another project under the project that the list names', async () => {
    await onlyResend('madeup-shared-0123456789')
    const from = async (app: string) => JSON.parse((await bash(call('"kind": "replace"', { '"app": "newsletter"': `"app": "${app}"` }))).out)
    expect(await from('shop')).toEqual({ error: 'no such key in that app' })
    const listed = (await search()).find((one) => one.name === 'resend')!.app
    expect((await from(listed)).id).toBeTruthy()
    expect(flat(served)).toContain('`app` is the project that the list names for the key, step 2, also when you work in another.')
    expect(flat(served)).toContain('Two keys are asked for with step 3 all the same, for that project too,')
    expect(flat(served)).toContain('When the provider refuses the key, tell the person and ask again, step 3, for the project that the list names and under the same name and `env`')
  })

  it.each(['prod', 'dev'])('replace the one environment that they name, and leave the other: %s', async (named) => {
    const file = (folder: string) => join(env.KEYSTORE_KEYS!, folder, 'resend.local')
    const old: Record<string, string> = { prod: 'madeup-live-0123456789', dev: 'madeup-develop-0123456789' }
    await onlyResend(old.prod!)
    expect(await paste((await ask({ '"env": "prod"': '"env": "dev"' })).id, old.dev)).toEqual({ ok: true })
    const { id } = JSON.parse((await bash(call('"kind": "replace"', named === 'prod' ? {} : { '["prod"]': '["dev"]' }))).out) as { id: string }
    // The person saves what the card has ticked, as the console does.
    const asked = (await (await at(`/api/agent/requests/${id}`)).json()) as { envs: { env: string; id: string; chosen: boolean }[] }
    const ticked = asked.envs.filter((one) => one.chosen)
    expect(ticked.map((one) => one.env)).toEqual([named])
    expect((await at(`/api/requests/groups/${id}/choose`, { method: 'POST', body: JSON.stringify({ envs: [named] }) })).status).toBe(200)
    expect(await paste(ticked[0]!.id, 'madeup-renewed-0123456789')).toEqual({ ok: true })
    const other = named === 'prod' ? 'dev' : 'prod'
    expect([readFileSync(file(named), 'utf8'), readFileSync(file(other), 'utf8')]).toEqual(['madeup-renewed-0123456789', old[other]])
    const answer = await waitReplace(id)
    expect(answer.state).toBe('saved')
    expect(answer.envs.find((one) => one.env === other)).toMatchObject({ state: 'cancelled', chosen: false })
    // Each place that leads to this call does so for a Worker of the same environment.
    expect(flat(served).match(/show a Worker with that same `env`, ask with the call of step 7 instead/g)).toHaveLength(2)
    expect(flat(served)).not.toMatch(/show a Worker, ask/)
    expect(flat(served)).toContain('Always send it: without it the card has both ticked')
  })

  it('go the whole way to a Worker, over a replace and a deleted file', { timeout: 120_000 }, async () => {
    const [first, second, third] = ['first', 'second', 'third'].map((one) => `madeup-${one}-0123456789`) as [string, string, string]
    const file = inProd()
    const there = () => workers.aaaa1111!.newsletter!.RESEND_API_KEY
    const places = async () => (await search()).filter((one) => one.name === 'resend').flatMap((one) => one.places.map((place) => [place.kind, place.kind === 'worker' ? place.where_at : place.env]))
    const names = async () => (await at('/api/cloudflare')).json()
    const push = async (replace = false) => {
      const { id } = (await openHome()).find((one) => one.key === 'resend')!
      return (await at(`/api/keys/${id}/push`, { method: 'POST', body: JSON.stringify({ env: 'prod', account: 'aaaa1111', worker: 'newsletter', name: 'RESEND_API_KEY', replace }) })).json()
    }

    expect(await wait(await onlyResend(first))).toMatchObject({ state: 'saved', result: { tested: 'works' } })
    expect(await bash(call(RUN))).toEqual({ code: 0, out: 'Bearer [key hidden]\n', err: '' })
    expect(await names()).toEqual({ signedIn: false })
    const signIn = join(home, '.wrangler/config/keystore-push.toml')
    writeFileSync(signIn, signInFile(TOKEN))
    expect(await names()).toMatchObject({ signedIn: true, workers: ['newsletter', 'website'] })
    expect(await push()).toEqual({ ok: true })
    expect(there()).toBe(first)
    expect(await places()).toEqual(expect.arrayContaining([['file', 'prod'], ['worker', 'newsletter']]))
    expect(holding(first)).toEqual([file])

    const { id } = await askReplace()
    const [row, ...more] = await rowsOf(id)
    expect(more).toEqual([])
    expect(await paste(row!.id, second)).toEqual({ ok: true })
    // `saved` speaks of the file alone.
    expect([(await waitReplace(id)).state, there()]).toEqual(['saved', first])
    expect(await push(true)).toEqual({ ok: true })
    expect(there()).toBe(second)
    expect([holding(first), holding(second)]).toEqual([[], [file]])

    unlinkSync(file)
    await openHome()
    expect([await places(), there()]).toEqual([[], second])
    expect(await paste((await ask()).id, third)).toEqual({ ok: true })
    expect([await places(), there()]).toEqual([[['file', 'prod']], second])
    const again = 'A Worker that the key of that same `env` was pushed to still has the old key, and the list may no longer show it: once the new key is saved, tell the person to push it again, step 6.'
    expect(flat(served)).toContain(`its file was deleted. Ask for that key again, step 3, for the project that the list names and under the same name. Then use it. ${again}`)
    expect(flat(served)).toContain(`ask again without \`provider\`. ${again}`)
    // The Worker has a secret of that name, which the page asks about.
    expect(await push()).toEqual({ ok: false, taken: true })
    expect(await push(true)).toEqual({ ok: true })
    expect(there()).toBe(third)

    expect([first, second, third].map((value) => holding(value))).toEqual([[], [], [file]])
    expect(holding(TOKEN)).toEqual([signIn])
    expect(said).toContain('Keystore is open')
    for (const secret of [first, second, third, TOKEN]) expect(said + printed.join('\n')).not.toContain(secret)
  })

  it('find the key in the keys folder that Keystore was started with, when the command looked in another', async () => {
    await onlyResend(VALUE)
    const elsewhere = (words: string) => bash(`export KEYSTORE_KEYS='${join(top, 'another keys')}'\n${words}`)
    const line = 'keystore: there is no resend.local or resend.json in the prod folder of the keys folder.'
    expect(await elsewhere(call(RUN))).toEqual({ code: 66, out: '', err: `${line}\n` })
    const file = (await search()).find((one) => one.name === 'resend')!.places.find((one) => one.kind === 'file')!.where_at
    expect(dirname(dirname(file))).toBe(env.KEYSTORE_KEYS)
    expect(await elsewhere(`export KEYSTORE_KEYS='${dirname(dirname(file))}'\n${call(RUN)}`)).toMatchObject({ code: 0, out: 'Bearer [key hidden]\n' })
    // This case stands before the deleted file.
    const [first, deleted] = [flat(served).indexOf(`- \`${line}\` (exit code 66) right after a save`), flat(served).indexOf('for a key that the list has: its file was deleted.')]
    expect(first).toBeGreaterThan(-1)
    expect(deleted).toBeGreaterThan(first)
    expect(flat(served)).toContain('Set `KEYSTORE_KEYS` for the command to the folder that holds `prod` and `dev` in the key\'s `where_at`.')
  })

  it('neither list nor overwrite a file that was in the keys folder before', async () => {
    const file = join(env.KEYSTORE_KEYS!, 'prod', 'postbox.local')
    writeFileSync(file, 'madeup-before-0123456789')
    await openHome()
    expect((await search()).map((one) => one.name)).not.toContain('postbox')
    const { id } = await ask({ '"key": "resend"': '"key": "postbox"' })
    expect(await paste(id)).toMatchObject({ ok: false })
    expect(readFileSync(file, 'utf8')).toBe('madeup-before-0123456789')
    await at(`/api/requests/${id}/cancel`, { method: 'POST' })
    expect(flat(served)).toContain('When a `keys` folder with files is there already, Keystore neither lists nor overwrites the files that it did not save itself.')
  })

  it('take only `file` as `where`, and give the exit code of a program whose key was refused', async () => {
    expect(await ask({ '"where": "file"': '"where": "cloudflare"' })).toEqual({ error: expect.stringContaining('ask with where "file"') })
    expect(flat(served)).toContain('`where` is where the key is kept: always `file` here')
    expect(flat(served)).toContain('When the project\'s folder and its script have different names, take the folder\'s name, also as the fifth part of `details`.')
    await onlyResend(VALUE)
    writeFileSync(join(project, 'refused.mjs'), "console.log('401 invalid key')\n")
    expect(await bash(call(RUN, { 'node send-newsletter.mjs': 'node refused.mjs' }))).toEqual({ code: 0, out: '401 invalid key\n', err: '' })
    expect(flat(served)).toContain('A script can end with 0 though the provider refused the key, so read what it printed.')
  })

  it.skipIf(WINDOWS)('open the page in the browser, and are no error where there is none', async () => {
    const opened = join(top, 'opened')
    mkdirSync(join(top, 'browser'))
    writeFileSync(join(top, 'browser/xdg-open'), `#!/bin/sh\necho "$@" > '${opened}'\n`, { mode: 0o755 })
    const open = call('xdg-open')
    expect(await bash(`PATH='${join(top, 'browser')}':"$PATH"\n${open}`)).toEqual({ code: 0, out: '', err: '' })
    await expect.poll(() => existsSync(opened) && readFileSync(opened, 'utf8')).toBe(`http://localhost:${port}\n`)
    // Only `setsid` is found: a browser of this computer stays closed.
    mkdirSync(join(top, 'no browser'))
    symlinkSync((await bash('command -v setsid')).out.trim(), join(top, 'no browser/setsid'))
    expect(await bash(`PATH='${join(top, 'no browser')}'\n${open}`)).toEqual({ code: 0, out: '', err: '' })
  })

  it('leave something in each place that the text names, and the text has nothing deleted', async () => {
    await onlyResend(VALUE)
    expect(await bash(call(RUN))).toMatchObject({ code: 0 })
    const key = (await search()).find((one) => one.name === 'resend')!
    expect(key.places.map((one) => resolve(one.where_at))).toContain(resolve(inProd()))
    const left = flat(served.slice(served.indexOf('## 8. ')))
    // The test's Keystore has its own home folder as `XDG_CONFIG_HOME`.
    expect(existsSync(join(home, 'cloudflare/dev-registry/v5/keystore-computer'))).toBe(true)
    expect(left).toContain('The entry `keystore-computer` of Cloudflare\'s tools, in `~/.config/cloudflare/dev-registry/v5`')
    if (WINDOWS) expect(existsSync(join(process.env.LOCALAPPDATA!, 'keystore-run'))).toBe(true)
    for (const said of [
      '`%LOCALAPPDATA%/keystore-run`',
      '`keystore-push.toml` in `~/.config/.wrangler/config`',
      'the list of key names with its history',
      'It holds every key, also files that Keystore did not save, and other programs may read them. There is no backup.',
      '`where_at`, step 2, is its path. There is no backup of it. The key works at its provider until the person ends it there',
      'Before you say that something is gone, look at each of its places.',
    ]) expect(left).toContain(said)
    expect(flat(served)).toContain('Never open, print, copy, search or delete a key file. The command in step 5 is the only way to use a key.')
    expect(left).not.toMatch(/\b(delete|remove|rm|uninstall)\b/i)
    expect(served.slice(served.indexOf('## 8. '))).not.toContain('```')
  })

  it('never printed the value', () => {
    expect(printed.length).toBeGreaterThan(20)
    expect(printed.join('\n')).not.toContain(VALUE)
  })
})

// Last of what needs Keystore: it is ended here.
describe('the call that ends Keystore', () => {
  const end = (at: number) => call(WINDOWS ? 'Stop-Process' : 'kill $(').replaceAll(String(port), '5173').replaceAll('5173', String(at))
  const answers = (at: number) => fetch(`http://127.0.0.1:${at}/agent`).then(() => true, () => false)

  it('ends the one at its address, and no other program', async () => {
    const other = spawn(process.execPath, ['-e', "const s = require('http').createServer((q, r) => r.end('another program')).listen(0, '127.0.0.1', () => console.log(s.address().port))"], { stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      const taken = Number(await new Promise((done) => other.stdout!.once('data', done)))
      expect((await bash(end(taken))).code).not.toBe(0)
      expect([await answers(taken), await answers(port)]).toEqual([true, true])

      const ended = new Promise((done) => keystore.once('exit', done))
      expect((await bash(end(port))).code).toBe(0)
      await ended
      expect([await answers(taken), await answers(port)]).toEqual([true, false])
      // With none there it ends nothing.
      expect((await bash(end(port))).code).not.toBe(0)
      expect(await answers(taken)).toBe(true)
    } finally {
      other.kill()
    }
  })
})

describe('what the guides say of deleting a file key', () => {
  it.each([['MORE.md', 2], ['DESIGN.md', 1]])('names each time that no other key may be in the file: %s', (name, times) => {
    const said = flat(readFileSync(name, 'utf8')).match(/every place (it has )?is a key file on the desktop.{0,25}/g)
    expect(said).toHaveLength(times)
    for (const one of said!) expect(one).toContain('desktop that no other key is in')
  })
})

describe('the README', () => {
  const readme = readFileSync('MORE.md', 'utf8').replaceAll('\r\n', '\n')
  const part = readme.slice(readme.indexOf('## Run it here'), readme.indexOf('### Work on Keystore itself'))

  it('names the providers that a new key is tried at', () => {
    expect(flat(part)).toContain('When you save a key of Resend, OpenAI, Anthropic or GitHub, Keystore tries it once at that provider, and a key of any other says `Not tested`.')
  })

  it('gives the text of Home, which the build has too, and names the file', () => {
    const give = /'(Read http:\/\/localhost:5173\/agent\. .*)'/.exec(readFileSync('src/lib/empty.ts', 'utf8'))![1]!
    expect(part).toContain(`\n${give}\n`)
    expect(part).toContain('`AGENT-INSTRUCTIONS.md`')
    const assets = join(dir, 'computer/dist/client/assets')
    expect(readdirSync(assets).some((name) => name.endsWith('.js') && readFileSync(join(assets, name), 'utf8').includes(give))).toBe(true)
  })

  it('says of a key file and of the sign-in what the instructions say', () => {
    for (const text of [part, FILE]) {
      expect(flat(text)).toContain('The key lies in a plain file, any program of your own account can read it, and Keystore stops accidents, not an agent that sets out to read it.')
      expect(flat(text)).toContain('`wrangler` keeps the sign-in; Keystore holds it only while it reads the names of the Workers, and never stores, shows or logs it.')
      expect(flat(text)).not.toMatch(/never (sees|reads|has|holds|gets)\b[^.]*sign-in/i)
    }
  })

  it('names the push, what a replace offers and what a deleted file leaves', () => {
    for (const said of [
      'press `Push to Cloudflare`: sign in there, pick the Worker, and it has the key as a secret. You need no Cloudflare account until then',
      '`Replace the key`: it offers the file and the Workers the key was pushed to.',
      'delete its file: the key leaves the list the next time Home is opened. A Worker it was pushed to still has it',
    ]) expect(flat(part)).toContain(said)
  })
})

describe('the instructions for the page', () => {
  it('have the agent open it after the start and before it waits, and say the address', () => {
    for (const said of [
      'clone that with `git clone` first',
      "Once it is ready, open it in the person's browser, and tell them the address, http://localhost:5173.",
      "powershell -NoProfile -Command 'Start-Process http://localhost:5173'",
      'When no browser opens, that is no error',
      "Then, before you wait, open http://localhost:5173 in the person's browser with the call of step 1, and tell them that the ask waits for the key there",
    ]) expect(flat(FILE)).toContain(said)
  })
})

describe('what the tools of Keystore keep of the cloned folder', () => {
  const left = flat(FILE.slice(FILE.indexOf('## 8. ')))

  it('is a link in the store of pnpm, where the text says that it is', () => {
    // As the install of this very folder left it.
    const packages = realpathSync.native('node_modules')
    const { storeDir } = JSON.parse(readFileSync(join(packages, '.modules.yaml'), 'utf8')) as { storeDir: string }
    const projects = join(storeDir, 'projects')
    // One that leads to a folder that is gone has no real path.
    const lead = readdirSync(projects).filter((name) => existsSync(join(projects, name))).map((name) => realpathSync.native(join(projects, name)))
    expect(lead).toContain(dirname(packages))
    expect(left).toContain("pnpm's store: a link in its folder `projects` that leads to the cloned folder. `storeDir` in `KEYSTORE_FOLDER/node_modules/.modules.yaml` is the path of the store")
  })

  it('is named with each other place of a real start', () => {
    for (const said of ['`lockfile-verified.jsonl`, in `~/.cache/pnpm`', '`~/.npm/_logs`', 'those of `wrangler`, in the folder `logs`', '`node-compile-cache`']) expect(left).toContain(said)
  })
})

describe('what a stranger gets', () => {
  it('has a licence, and the program names nothing of ours', () => {
    expect(readFileSync('LICENSE', 'utf8')).toMatch(/^MIT License\r?\n\r?\nCopyright \(c\) 2026 Max Tiong\r?\n/)
    for (const name of ['worker/failures.ts', 'worker/migrations/0015_failures.sql']) expect(readFileSync(name, 'utf8'), name).not.toMatch(/factory/i)
  })
})

describe('the instructions for a push', () => {
  it('name what only the person does, and what to do when it does not go through', () => {
    for (const said of [
      'Two things only the person does: paste a key, and sign in at Cloudflare. Do neither for them, and never ask for a key in the chat.',
      'Never press for the person',
      'Do not put the key there by a command of your own',
      '`The sign-in at Cloudflare did not finish.`, which it says after two minutes too: tell the person, who presses `Sign in at Cloudflare` again.',
      '`This Cloudflare account has no Worker yet.`: the Worker was not deployed yet, or it is in another account.',
    ]) expect(flat(FILE)).toContain(said)
  })

  it('quote the buttons and sentences of the console', () => {
    const [page, keyPage, replace, push] = ['components/PushPage.vue', 'components/KeyPage.vue', 'components/ReplaceSteps.vue', 'lib/push.ts'].map((name) => readFileSync(join('src', name), 'utf8')) as [string, string, string, string]
    const quoted: [string, string[]][] = [
      [page, ['Sign in at Cloudflare', 'Open the sign-in page', 'This Cloudflare account has no Worker yet.', 'Look again', 'Replace it']],
      [keyPage, ['Push to Cloudflare', 'Push again']], [replace, ['Save again']], [push, ['The sign-in at Cloudflare did not finish.']],
    ]
    for (const [source, words] of quoted) for (const one of words) {
      expect(source).toContain(one)
      expect(flat(FILE)).toContain(`\`${one}\``)
    }
  })
})
