import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// `npm start` in a folder with a space in its path, on a free port. The script is the real one; npx, wrangler and vite are stand-ins
// in that folder which note that they were called, but for the last check, which opens the real Keystore.
const WINDOWS = process.platform === 'win32'
const PATH = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH')!
const SOURCE = ['computer', 'src', 'shared', 'worker', 'public']

let dir: string
let port: number
let linked = false
const started: ChildProcess[] = []
const servers: net.Server[] = []
const at = (path: string) => join(dir, path)

const listen = (host: string, on = 0) =>
  new Promise<net.Server>((done, fail) => {
    const server = net.createServer().on('error', fail).listen(on, host, () => done(server))
    servers.push(server)
  })
const isFree = (host: string) =>
  new Promise<boolean>((done) => {
    const server = net.createServer().on('error', () => done(false)).listen(port, host, () => server.close(() => done(true)))
  })

/** A tool that notes its call and its words, and ends with 1 while there is a file `fail-<name>`. */
const tool = (name: string, then = '') => `
import { appendFileSync, cpSync, existsSync, mkdirSync } from 'node:fs'
appendFileSync('calls', ${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' ') + '\\n')
${then}
process.exitCode = existsSync('fail-${name}') ? 1 : 0
`

beforeEach(async () => {
  dir = join(mkdtempSync(join(tmpdir(), 'keystore-start-')), 'a folder')
  for (const name of ['scripts', 'run', 'package.json', 'pnpm-lock.yaml']) cpSync(name, at(name), { recursive: true })
  const free = await listen('127.0.0.1')
  port = (free.address() as net.AddressInfo).port
  await new Promise((done) => free.close(done))
})
afterEach(async () => {
  for (const child of started.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    child.kill('SIGKILL')
    await new Promise((done) => child.once('exit', done))
  }
  for (const server of servers.splice(0)) server.close()
  // The link first, so that nothing goes through it to the real packages.
  if (linked) unlinkSync(at('node_modules'))
  linked = false
  rmSync(join(dir, '..'), { recursive: true, force: true, maxRetries: 10 })
})

/** A fresh clone, with an npx that installs as pnpm does: its record of the lockfile is there also when it ends with 1. */
function standIns() {
  for (const name of SOURCE) {
    mkdirSync(at(name))
    writeFileSync(at(`${name}/made-up.ts`), name)
  }
  mkdirSync(at('packages/vite/bin'), { recursive: true })
  mkdirSync(at('packages/wrangler/bin'), { recursive: true })
  mkdirSync(at('bin'))
  for (const name of ['vite', 'wrangler']) writeFileSync(at(`packages/${name}/package.json`), JSON.stringify({ name, type: 'module', exports: './index.js' }))
  writeFileSync(at('packages/wrangler/bin/wrangler.js'), tool('wrangler'))
  writeFileSync(at('packages/vite/bin/vite.js'), tool('vite'))
  writeFileSync(at('packages/vite/index.js'), `
    import http from 'node:http'
    export const preview = async ({ preview: { port } }) =>
      http.createServer((req, res) => res.end('{"environment":"computer"}')).listen(port, '127.0.0.1')`)
  writeFileSync(at('bin/npx.mjs'), tool('npx', `
    mkdirSync('node_modules/.pnpm', { recursive: true })
    cpSync('packages', 'node_modules', { recursive: true })
    cpSync('pnpm-lock.yaml', 'node_modules/.pnpm/lock.yaml')`))
  writeFileSync(at('bin/npx.cmd'), `@"${process.execPath}" "%~dp0npx.mjs" %*\r\n`)
  writeFileSync(at('bin/npx'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/npx.mjs" "$@"\n`)
  chmodSync(at('bin/npx'), 0o755)
}

/** Starts it and waits until it is open or has ended. `pids` are the processes that it started and that still run. */
async function start(version?: string) {
  const code = `import(${JSON.stringify(pathToFileURL(at('scripts/start.mjs')).href)})
    .then(({ main }) => main(${JSON.stringify({ port, version })}))
    .then(() => process.send(process._getActiveHandles().map(({ pid }) => pid).filter(Boolean)))`
  const child = spawn(process.execPath, ['-e', code], {
    cwd: dir,
    env: { ...process.env, KEYSTORE_KEYS: at('made-up-keys'), [PATH]: at('bin') + delimiter + process.env[PATH] },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  started.push(child)
  let [out, err] = ['', '']
  child.stdout!.on('data', (part) => (out += part))
  child.stderr!.on('data', (part) => (err += part))
  const ended = new Promise<number | null>((done) => child.once('close', done))
  const pids = await Promise.race([new Promise<number[]>((done) => child.once('message', (list) => done(list as number[]))), ended.then(() => [])])
  const stop = () => (child.kill('SIGINT'), ended)
  return { code: child.exitCode, last: out.trimEnd().split('\n').at(-1), out, err, pids, stop }
}
const calls = () => {
  const lines = existsSync(at('calls')) ? readFileSync(at('calls'), 'utf8').trimEnd().split('\n') : []
  rmSync(at('calls'), { force: true })
  return lines
}
const names = () => calls().map((line) => line.split(' ')[0])
const OPEN = () => `Keystore is open at http://localhost:${port}`

describe('with stand-ins for the tools', () => {
  beforeEach(standIns)

  it('does all that a fresh clone is missing, and the next time only what has changed', async () => {
    const first = await start()
    expect(first).toMatchObject({ code: null, err: '', last: OPEN() })
    expect(calls()).toEqual([
      'npx --yes corepack@latest pnpm install --frozen-lockfile',
      'wrangler d1 migrations apply keystore --local --config computer/wrangler.jsonc --persist-to .wrangler/computer',
      'vite build --config computer/vite.config.ts',
    ])
    await first.stop()

    const again = async () => {
      const { last, stop } = await start()
      expect(last).toBe(OPEN())
      await stop()
      return names()
    }
    // What an ordinary build, a server and git on Windows leave is no change.
    mkdirSync(at('dist'))
    writeFileSync(at('computer/dist/made-up.js'), '')
    const lock = readFileSync(at('pnpm-lock.yaml'), 'utf8')
    writeFileSync(at('node_modules/.pnpm/lock.yaml'), lock.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'))
    expect(await again()).toEqual(['wrangler'])
    for (const name of SOURCE) {
      appendFileSync(at(`${name}/made-up.ts`), ' ')
      expect(await again(), name).toEqual(['wrangler', 'vite'])
    }
    rmSync(at('src/made-up.ts'))
    expect(await again()).toEqual(['wrangler', 'vite'])
    appendFileSync(at('pnpm-lock.yaml'), '\n# changed\n')
    expect(await again()).toEqual(['npx', 'wrangler', 'vite'])
    expect(await again()).toEqual(['wrangler'])
  })

  it.each([
    ['npx', 'installing the packages failed', ['npx']],
    ['wrangler', 'preparing the list of keys failed (its migrations)', ['npx', 'wrangler']],
    ['vite', 'building the console failed', ['npx', 'wrangler', 'vite']],
  ])('says in one sentence that %s failed, and does that step again', async (name, sentence, before) => {
    writeFileSync(at(`fail-${name}`), '')
    const { code, out, err } = await start()
    expect({ code, err }).toEqual({ code: 1, err: `Keystore did not start: ${sentence}.\n` })
    expect(out).not.toContain('is open')
    expect(names()).toEqual(before)
    rmSync(at(`fail-${name}`))
    expect((await start()).last).toBe(OPEN())
    expect(names()).toContain(name)
  })

  it.each([
    // As Emacs leaves for a file with unsaved changes. Windows makes a link only for a junction, so it is one there.
    ['src/.#made-up.ts', 'building the console failed', ['npx', 'wrangler']],
    ['computer/dist/built-from', 'building the console failed', ['npx', 'wrangler']],
    ['node_modules/.pnpm/lock.yaml', 'installing the packages failed', []],
  ])('says in one last sentence which step failed when it cannot read %s, and opens once it can', async (path, sentence, before) => {
    mkdirSync(at(join(path, '..')), { recursive: true })
    if (path.startsWith('src')) symlinkSync(at('nowhere'), at(path), 'junction')
    else mkdirSync(at(path))
    if (path.startsWith('node_modules')) cpSync(at('packages'), at('node_modules'), { recursive: true })
    const { code, out, err } = await start()
    expect({ code, last: err.trimEnd().split('\n').at(-1) }).toEqual({ code: 1, last: `Keystore did not start: ${sentence}.` })
    expect(out).not.toContain('is open')
    expect(err).not.toMatch(/^ +at /m)
    expect(names().filter(Boolean)).toEqual(before)
    if (path.startsWith('src')) unlinkSync(at(path))
    else rmSync(at(path), { recursive: true })
    expect((await start()).last).toBe(OPEN())
  })

  it.each(['20.19.0', '22.11.0'])('needs a newer Node than %s, and touches nothing', async (version) => {
    expect(await start(version)).toMatchObject({ code: 1, out: '', err: `Keystore needs Node 22.12 or newer, and this is Node ${version}.\n` })
    expect(names()).toEqual([])
    for (const made of ['node_modules', '.wrangler']) expect(existsSync(at(made))).toBe(false)
  })

  it.each(['127.0.0.1', '::1', '0.0.0.0'])('stops when a program listens on %s at that port', async (host) => {
    // A machine without IPv6 has nobody there.
    if (await listen(host, port).then(() => false, () => true)) return expect(host).toBe('::1')
    const taken = { code: 1, out: '', err: `Port ${port} is taken, by another program or by a Keystore that is already open.\n` }
    expect(await start()).toMatchObject(taken)
    expect(names()).toEqual([])
  })
})

it('opens the real Keystore, and leaves neither a process nor the port after Ctrl+C', async () => {
  for (const name of SOURCE) cpSync(name, at(name), { recursive: true, filter: (from) => !/[\\/](dist|\.wrangler|\.dev\.vars|\.env[^\\/]*)$/.test(from) })
  symlinkSync(resolve('node_modules'), at('node_modules'), 'junction')
  linked = true
  const { err, last, out, pids, stop } = await start()
  expect({ err, last }).toEqual({ err: '', last: OPEN() })
  expect(out).not.toContain('Installing')
  const page = await fetch(`http://127.0.0.1:${port}/`).then((res) => res.text())
  expect(page).toContain('<div id="app">')
  expect(await fetch(`http://127.0.0.1:${port}/api/bootstrap`).then((res) => res.json())).toMatchObject({ environment: 'computer', apps: [] })
  expect(pids.length).toBeGreaterThan(0)
  const code = await stop()
  // Windows has no Ctrl+C to send from here: there the command is ended hard.
  if (!WINDOWS) expect(code).toBe(130)
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  await expect.poll(() => pids.filter(alive), { timeout: 5000 }).toEqual([])
  expect(await isFree('127.0.0.1')).toBe(true)
}, 120_000)

it('runs on tools without a ws that a caller can bring down', () => {
  const locked = [...readFileSync('pnpm-lock.yaml', 'utf8').matchAll(/^ {2}ws@(\d+)\.(\d+)\.(\d+):/gm)].map((found) => found.slice(1).map(Number))
  expect(locked).not.toEqual([])
  const faulty = locked.filter(([major, minor, patch]) => major < 8 || (major === 8 && (minor < 23 || (minor === 23 && patch < 4))))
  expect(faulty.map((version) => version.join('.'))).toEqual([])
})
