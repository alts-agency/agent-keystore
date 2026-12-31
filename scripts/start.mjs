// `npm start`: does all that a computer's own Keystore is missing, opens it, and says where. A second start only opens it.
// An old Node has to load this file to be told that it is too old, so only modules of Node itself are imported up here.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect, createServer } from 'node:net'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** What `wrangler` and the locked packages need. */
const NODE = [22, 12]
/** With the lockfile, all that goes into the build. */
const BUILT_FROM = ['computer', 'src', 'shared', 'worker', 'public']
/** What a build or a server leaves in one of them. */
const LEFT = ['dist', '.wrangler', 'node_modules']
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']

/** A sentence for the person; `output` is what the failed step printed. */
class Stop extends Error {
  constructor(say, output = '') {
    super(say)
    this.output = output
  }
}

let child

/** Runs one program to its end. Outside Windows it leads a group of its own, so that all it started can be ended with it. */
function run(file, args, options) {
  return new Promise((resolve, reject) => {
    let output = ''
    child = spawn(file, args, { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], ...options })
    for (const out of [child.stdout, child.stderr]) out.on('data', (part) => (output += part))
    child.on('error', (error) => reject(new Stop(error.message)))
    child.on('close', (code) => {
      child = undefined
      if (code === 0) resolve()
      else reject(new Stop(`it ended with ${code}`, output))
    })
  })
}

function endChild() {
  if (!child) return
  try {
    if (process.platform === 'win32') child.kill()
    else process.kill(-child.pid, 'SIGKILL')
  } catch {
    // It has just ended by itself.
  }
}

const VITE = 'node_modules/vite/bin/vite.js'
const WRANGLER = 'node_modules/wrangler/bin/wrangler.js'

const steps = {
  // With npm alone: newer versions of Node bring no corepack. It asks the network, so it only runs when it has to.
  async install(dir) {
    const args = ['--yes', 'corepack@latest', 'pnpm', 'install', '--frozen-lockfile']
    if (process.platform !== 'win32') return run('npx', args, { cwd: dir })
    const { onWindows } = await import('../run/windows.mjs')
    const npx = onWindows('npx', args, process.env)
    if (!npx) throw new Stop('there is no npx')
    return run(npx.file, npx.args, { cwd: dir, ...npx.options })
  },
  migrate: (dir) =>
    run(
      process.execPath,
      [join(dir, WRANGLER), 'd1', 'migrations', 'apply', 'keystore', '--local', '--config', 'computer/wrangler.jsonc', '--persist-to', '.wrangler/computer'],
      { cwd: dir },
    ),
  build: (dir) => run(process.execPath, [join(dir, VITE), 'build', '--config', 'computer/vite.config.ts'], { cwd: dir }),
  // In this process, so that the port is free as soon as it ends, however it ends.
  async serve(dir, port, log) {
    const { preview } = await import('vite')
    const customLogger = { info: log, warn: log, warnOnce: log, error: log, clearScreen() {}, hasErrorLogged: () => false, hasWarned: false }
    return preview({ configFile: join(dir, 'computer/vite.config.ts'), customLogger, preview: { port } })
  },
}

/** `localhost` leads to either address: with another program on one of them, a key could be pasted there. */
async function needFree(port) {
  for (const host of ['127.0.0.1', '::1']) {
    // Asked first, as Windows lets a program listen on an address beside one that listens on all of them.
    const answered = await new Promise((resolve) => {
      const socket = connect({ host, port, timeout: 3000 })
      const end = (answer) => () => (socket.destroy(), resolve(answer))
      socket.on('connect', end(true)).on('error', end(false)).on('timeout', end(false))
    })
    const code = answered
      ? 'EADDRINUSE'
      : await new Promise((resolve) => {
          const server = createServer()
          server.on('error', (error) => resolve(error.code))
          server.listen({ host, port, exclusive: true }, () => server.close(() => resolve()))
        })
    if (code === 'EADDRINUSE') throw new Stop(`Port ${port} is taken, by another program or by a Keystore that is already open.`)
    // Of a machine without IPv6 only the first address has to be free.
    if (code && !(host === '::1' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(code))) throw new Stop(`This computer does not let Keystore open port ${port} (${code}).`)
  }
}

/** Until the console and its list answer, as themselves. */
async function answers(port) {
  const ask = () =>
    new Promise((resolve) => {
      const sent = request({ host: '127.0.0.1', port, path: '/api/bootstrap', headers: { host: `localhost:${port}` }, agent: false, timeout: 10_000 }, (res) => {
        let text = ''
        res.on('data', (part) => (text += part))
        res.on('error', () => resolve(false))
        res.on('end', () => resolve(res.statusCode === 200 && text.includes('"environment":"computer"')))
      })
      sent.on('timeout', () => sent.destroy())
      sent.on('error', () => resolve(false))
      sent.end()
    })
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await ask()) return
  throw new Stop('it does not answer')
}

/** One hash over all that goes into the build, names and contents. A time would miss a deleted file and an older version. */
function source(dir) {
  const hash = createHash('sha256')
  const add = (path) => {
    hash.update(`${path}\0`).update(readFileSync(join(dir, path))).update('\0')
  }
  const walk = (folder) => {
    const entries = readdirSync(join(dir, folder), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    for (const entry of entries) {
      if (LEFT.includes(entry.name)) continue
      if (entry.isDirectory()) walk(`${folder}/${entry.name}`)
      else add(`${folder}/${entry.name}`)
    }
  }
  BUILT_FROM.forEach(walk)
  add('pnpm-lock.yaml')
  return hash.digest('hex')
}

/** A file's text, without the line ends that git writes on Windows; empty when there is none. */
const text = (path) => (existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : '')

/** Opens Keystore, or throws a `Stop`. */
async function open(dir, port, version) {
  const [major, minor] = version.split('.').map(Number)
  if (major < NODE[0] || (major === NODE[0] && minor < NODE[1])) throw new Stop(`Keystore needs Node ${NODE.join('.')} or newer, and this is Node ${version}.`)
  await needFree(port)

  // Also what decides whether a step has to run stands in it: a file that cannot be read is that step's failure.
  const step = async (failed, work) => {
    try {
      await work()
    } catch (error) {
      throw new Stop(`Keystore did not start: ${failed}.`, error.output ?? error.message)
    }
  }

  await step('installing the packages failed', async () => {
    // pnpm keeps the lockfile it installed, but also after an install in which a package's own script failed: so the mark.
    const broken = join(dir, '.wrangler/computer-install')
    const tools = [VITE, WRANGLER].every((tool) => existsSync(join(dir, tool)))
    if (tools && !existsSync(broken) && text(join(dir, 'node_modules/.pnpm/lock.yaml')) === text(join(dir, 'pnpm-lock.yaml'))) return
    console.log('Installing the packages. The first time this takes a minute or more.')
    mkdirSync(join(dir, '.wrangler'), { recursive: true })
    writeFileSync(broken, '')
    await steps.install(dir)
    rmSync(broken)
  })

  await step('preparing the list of keys failed (its migrations)', () => {
    console.log('Preparing the list of keys.')
    return steps.migrate(dir)
  })

  await step('building the console failed', async () => {
    const stamp = join(dir, 'computer/dist/built-from')
    const now = source(dir)
    if (text(stamp) === now) return
    console.log('Building the console.')
    rmSync(stamp, { force: true })
    await steps.build(dir)
    mkdirSync(join(dir, 'computer/dist'), { recursive: true })
    writeFileSync(stamp, now)
  })

  // The steps can take minutes, and another start may have been quicker.
  await needFree(port)
  let lines = []
  await step('its server failed', async () => {
    try {
      await steps.serve(dir, port, (line) => void lines?.push(line))
      await answers(port)
    } catch (error) {
      throw new Stop(error.message, [...lines, error.stack].join('\n'))
    }
  })
  // From here on the server's lines go nowhere: the address stays the last one.
  lines = undefined
  console.log(`Keystore is open at http://localhost:${port}`)
}

/** The whole command: opens Keystore and ends it on Ctrl+C, or says in one last sentence why not and ends with 1. A test gives a folder, a port and a version. */
export async function main({ dir = fileURLToPath(new URL('..', import.meta.url)), port = 5173, version = process.versions.node } = {}) {
  // `wrangler` asks no question and sends no usage data, corepack asks none and leaves package.json as it is.
  Object.assign(process.env, { CI: '1', WRANGLER_SEND_METRICS: 'false', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', COREPACK_ENABLE_AUTO_PIN: '0' })
  // With `production` pnpm leaves out the tools, with `development` the build is another one.
  delete process.env.NODE_ENV

  // The server ends its own processes when this one ends.
  const end = () => {
    endChild()
    process.exit(130)
  }
  for (const signal of SIGNALS) process.on(signal, end)

  try {
    await open(dir, port, version)
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    if (error.output) console.error(error.output.trimEnd())
    console.error(error.message)
    process.exit(1)
  }
}

if (basename(process.argv[1] ?? '') === 'start.mjs') main()
