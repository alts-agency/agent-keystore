import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Nothing that the program started outlives the command, and then the whole way once, from a made-up key to a made-up
// service. Processes are looked at and stopped by their numbers only: others run on this machine.
const VALUE = 'madeup-value-0123456789'
const HIDDEN = '[key hidden]'
const WINDOWS = process.platform === 'win32'
const PATH = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH')!

let dir: string
let keys: string
let started: number[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-runends-'))
  keys = join(dir, 'keys')
  mkdirSync(join(keys, 'prod'), { recursive: true })
  key('madeup-token.local', VALUE)
  started = []
})
afterEach(() => {
  for (const pid of started.filter(alive)) process.kill(pid, 'SIGKILL')
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
})

const key = (file: string, text: string) => writeFileSync(join(keys, 'prod', file), text)

/** On Windows the `bash` of a PowerShell session is WSL, which does not get the variable: Git's goes first. */
function gitsBashFirst(): Record<string, string> {
  if (!WINDOWS) return {}
  let folder = spawnSync('where', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]
  while (!existsSync(join(folder, 'bin', 'bash.exe'))) {
    if (dirname(folder) === folder) throw new Error("Git's bash was not found")
    folder = dirname(folder)
  }
  return { [PATH]: join(folder, 'bin') + delimiter + process.env[PATH] }
}
const bashFirst = gitsBashFirst()

const start = (options: string[], program: string[], over: Record<string, string> = {}) =>
  spawn(process.execPath, ['run/keystore.mjs', 'run', ...options, '--', ...program], {
    env: { ...process.env, ...bashFirst, no_proxy: '127.0.0.1', KEYSTORE_KEYS: keys, ...over },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
/** Not `spawnSync`: the made-up service answers from this process. */
const run = async (options: string[], program: string[], over: Record<string, string> = {}) => {
  const child = start(options, program, over)
  const out: Buffer[] = []
  const err: Buffer[] = []
  child.stdout.on('data', (piece) => out.push(piece))
  child.stderr.on('data', (piece) => err.push(piece))
  const status = await new Promise((resolve) => child.once('close', resolve))
  return { status, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), bytes: Buffer.concat(out) }
}
const KEY = ['--key', 'madeup-token=T']
const node = (code: string, ...args: string[]) => [process.execPath, '-e', code, ...args]
const maker = () => node("require('node:fs').writeFileSync(process.argv[1], '')", join(dir, 'made'))
const refused = async (exit: number, options: string[], over: Record<string, string> = {}) => {
  const { status, stdout, stderr } = await run(options, maker(), over)
  expect({ status, stdout, started: existsSync(join(dir, 'made')) }).toEqual({ status: exit, stdout: '', started: false })
  expect(stderr).toMatch(/^keystore: [^\n]+\n$/)
  expect(stderr).not.toContain('madeup-val')
  return stderr
}

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const allGone = () => expect.poll(() => started.filter(alive), { timeout: 2000 }).toEqual([])

/** The Windows numbers of all that a bash of Git's started, by its own list: the parents that Windows knows are broken there. */
function below(bash: number) {
  const { stdout } = spawnSync('bash', ['-c', 'ps -e'], { env: { ...process.env, ...bashFirst }, encoding: 'utf8' })
  const rows = [...stdout.matchAll(/^\W*(?:[A-Z]\s+)?(\d+)\s+(\d+)\s+\d+\s+(\d+)\s.*?(\S+)\s*$/gm)].map(([, pid, parent, windows, name]) => ({ pid: +pid, parent: +parent, windows: +windows, name }))
  const family = rows.filter(({ pid }) => pid === bash)
  for (const one of family) family.push(...rows.filter(({ pid, parent }) => parent === one.pid && pid !== one.pid))
  return family
}

describe.runIf(WINDOWS)('when the command is ended from outside', () => {
  const PYTHON = `
import os, subprocess, sys
print(os.getpid(), flush=True)
subprocess.Popen([sys.executable, '-c', 'import os, time; print(os.getpid(), flush=True); time.sleep(40)']).wait()`

  // What prints the numbers, and how many `sleep` are below a bash.
  const programs: [string, string[], number][] = [
    ['Python that starts Python', ['python', '-c', PYTHON], 0],
    ['bash with one in the background', ['bash', '-c', 'echo $$; sleep 40 & sleep 40'], 2],
    ['bash with a group and a pipe', ['bash', '-c', 'echo $$; (sleep 40; echo x) | cat'], 1],
  ]
  const ways: [string, (pid: number) => void][] = [
    ['killed hard alone', (pid) => process.kill(pid, 'SIGKILL')],
    ['ended by taskkill /T /F', (pid) => spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)])],
  ]
  it.each(programs.flatMap(([name, program, sleeps]) => ways.map(([way, end]) => [name, way, program, sleeps, end] as const)))('nothing is left of %s, %s', async (_, __, program, sleeps, end) => {
    const child = start(KEY, program)
    let printed = ''
    child.stdout.on('data', (piece) => (printed += piece))
    const numbers = () => (printed.match(/\d+(?=\r?\n)/g) ?? []).map(Number)
    await expect.poll(() => numbers().length, { timeout: 15_000 }).toBe(sleeps ? 1 : 2)
    if (!sleeps) started = numbers()
    else {
      // The same list twice: a process of bash gets another number when it becomes `sleep` or `cat`.
      let before = ''
      const settled = () => {
        const family = below(numbers()[0])
        const now = JSON.stringify(family)
        const same = now === before
        before = now
        started = family.map(({ windows }) => windows)
        return same && family.filter(({ name }) => /(^|\/)sleep(\.exe)?$/.test(name)).length === sleeps
      }
      await expect.poll(settled, { timeout: 15_000, interval: 300 }).toBe(true)
    }
    expect(started.length).toBeGreaterThan(1)
    expect(started.filter(alive)).toEqual(started)
    end(child.pid!)
    await allGone()
  })
})

describe('when the program ends', () => {
  it.each([
    ['bash', ['bash', '-c', 'sleep 40 & sleep 0.5; echo $(cat /proc/$!/winpid 2>/dev/null || echo $!) $(date +%s%3N); exit 7']],
    [
      'Python',
      [
        'python',
        '-c',
        `
import subprocess, sys, time
left = subprocess.Popen([sys.executable, '-c', 'import os, time; print(os.getpid(), flush=True); time.sleep(40)'], stdout=subprocess.PIPE)
print(int(left.stdout.readline()), int(time.time() * 1000), flush=True)
sys.exit(7)`,
      ],
    ],
  ])('what %s left in the background is ended, and the exit code is the program\'s', async (_, program) => {
    const { status, stdout, stderr } = await run(KEY, program)
    const now = Date.now()
    const [pid, time] = stdout.trim().split(' ').map(Number)
    started = [pid]
    expect({ status, stderr }).toEqual({ status: 7, stderr: '' })
    expect(pid).toBeGreaterThan(0)
    expect(now - time).toBeLessThan(2000)
    await allGone()
  })

  it('its exit code comes 20 times of 20', async () => {
    const codes = []
    for (let time = 0; time < 20; time++) codes.push((await run(KEY, node('process.exit(7)'))).status)
    expect(codes).toEqual(Array(20).fill(7))
  })

  // Again when the machine was busy with something else.
  it('it was started at most half a second later than by hand', { retry: 2 }, async () => {
    const program = node('0')
    const took = async (begin: () => Promise<unknown>) => {
      const from = performance.now()
      await begin()
      return performance.now() - from
    }
    const byHand = () => new Promise((resolve) => spawn(program[0], program.slice(1), { stdio: 'ignore' }).once('close', resolve))
    const behind = () => run(KEY, program)
    await behind()
    const times: [number, number][] = []
    for (let time = 0; time < 9; time++) times.push([await took(byHand), await took(behind)])
    const [hand, command] = [0, 1].map((which) => Math.round(times.map((pair) => pair[which]).sort((a, b) => a - b)[4]))
    console.log(`median of 9 starts: ${hand} ms by hand, ${command} ms behind the command`)
    expect(command - hand).toBeLessThanOrEqual(500)
  })
})

describe.runIf(WINDOWS)('the helper', () => {
  it('that cannot be made starts nothing', async () => {
    writeFileSync(join(dir, 'a file'), '')
    expect(await refused(70, KEY, { LOCALAPPDATA: join(dir, 'a file') })).toContain('helper')
  })

  it('is made once, also by two commands at once, and one that does not answer starts nothing', async () => {
    const over = { LOCALAPPDATA: join(dir, 'a folder é') }
    mkdirSync(over.LOCALAPPDATA)
    const both = await Promise.all([1, 2].map(() => run(KEY, node('process.exit(7)'), over)))
    expect(both.map(({ status, stderr }) => ({ status, stderr }))).toEqual(Array(2).fill({ status: 7, stderr: '' }))
    const folder = join(over.LOCALAPPDATA, 'keystore-run')
    const files = readdirSync(folder)
    expect(files).toEqual([expect.stringMatching(/^[0-9a-f]{16}\.exe$/)])
    // A program of Windows that ends without the word.
    await expect.poll(() => copied(join(folder, files[0])), { timeout: 5000 }).toBe(true)
    expect(await refused(70, KEY, over)).toContain('helper')
  })

  /** False while the last helper still runs from that file. */
  const copied = (file: string) => {
    try {
      copyFileSync(join(process.env.SystemRoot!, 'System32', 'where.exe'), file)
      return true
    } catch {
      return false
    }
  }
})

describe('the whole way', () => {
  let service: ReturnType<typeof createServer>
  let address: string
  const ID = 'madeup-id-0123456789'
  const SECRET = 'madeup-secret-0123456789'

  beforeAll(async () => {
    service = createServer(({ headers }, answer) => {
      const good = headers.authorization === `Bearer ${VALUE}` || (headers['cf-access-client-id'] === ID && headers['cf-access-client-secret'] === SECRET)
      answer.writeHead(good ? 200 : 401).end(good ? 'the made-up answer' : 'no')
    })
    await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve))
    address = `http://127.0.0.1:${(service.address() as AddressInfo).port}/`
  })
  afterAll(() => new Promise((resolve) => service.close(resolve)))

  const BEARER = `
import os, sys, urllib.request
ask = urllib.request.Request(sys.argv[1], headers={'Authorization': 'Bearer ' + os.environ['T']})
headers = '\\n'.join(f'{name}: {value}' for name, value in ask.header_items())
try:
    print(urllib.request.urlopen(ask).read().decode())
except Exception as error:
    raise SystemExit(f'{error}\\n{headers}')
print(headers)`

  it('a few lines of Python call the service with the key and print its answer, then the headers', async () => {
    const { status, stdout, stderr } = await run(KEY, ['python', '-c', BEARER, address])
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' })
    expect(stdout.split(/\r?\n/)).toEqual(expect.arrayContaining(['the made-up answer', `Authorization: Bearer ${HIDDEN}`]))
    expect(stdout).not.toContain(VALUE)
  })

  it('with a wrong key the error that prints the whole header is blanked', async () => {
    key('madeup-token.local', 'madeup-wrong-0123456789')
    const { status, stdout, stderr } = await run(KEY, ['python', '-c', BEARER, address])
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' })
    expect(stderr).toContain('401')
    expect(stderr).toContain(`Authorization: Bearer ${HIDDEN}`)
    expect(stderr).not.toContain('madeup-wrong')
  })

  it('two fields of a JSON key are two headers', async () => {
    key('madeup-access.json', JSON.stringify({ 'CF-Access-Client-Id': ID, 'CF-Access-Client-Secret': SECRET }))
    const code = `
import os, sys, urllib.request
headers = {'CF-Access-Client-Id': os.environ['ID'], 'CF-Access-Client-Secret': os.environ['SECRET']}
print(urllib.request.urlopen(urllib.request.Request(sys.argv[1], headers=headers)).read().decode())
print(*headers.values())`
    const fields = ['--key', 'madeup-access.CF-Access-Client-Id=ID', '--key', 'madeup-access.CF-Access-Client-Secret=SECRET']
    const { status, stdout, stderr } = await run(fields, ['python', '-c', code, address])
    expect({ status, lines: stdout.trim().split(/\r?\n/), stderr }).toEqual({ status: 0, lines: ['the made-up answer', `${HIDDEN} ${HIDDEN}`], stderr: '' })
  })

  it('bash prints an address with the key in it back blanked', async () => {
    const { status, stdout } = await run(KEY, ['bash', '-c', 'echo "https://a.example/signin/$T"'])
    expect({ status, stdout }).toEqual({ status: 0, stdout: `https://a.example/signin/${HIDDEN}\n` })
  })

  it('every form of the key is blanked on both outputs, cut between two writes', async () => {
    const odd = 'https://a.example/x?k=Zm9v+/%20é"q&t=1'
    key('madeup-odd.local', odd)
    const code = `
      const { setTimeout: wait } = require('node:timers/promises')
      const { T } = process.env
      const base64 = (text) => Buffer.from(text).toString('base64')
      const forms = [T, encodeURIComponent(T), encodeURI(T), JSON.stringify(T), ...['', 'u:', 'us:', 'use:'].map((user) => base64(user + T))]
      ;(async () => {
        for (const form of forms) {
          const cut = form.length >> 1
          for (const out of [process.stdout, process.stderr]) out.write(form.slice(0, cut))
          await wait(20)
          for (const out of [process.stdout, process.stderr]) out.write(form.slice(cut) + '\\n')
          await wait(20)
        }
        process.exitCode = 3
      })()`
    const seen = [HIDDEN, HIDDEN, HIDDEN, `"${HIDDEN}"`, HIDDEN, `dT${HIDDEN}`, `dXM6${HIDDEN}`, `dXNlO${HIDDEN}`, ''].join('\n')
    expect(await run(['--key', 'madeup-odd=T'], node(code))).toMatchObject({ status: 3, stdout: seen, stderr: seen })
  })

  it('5 MB of random bytes without the key arrive the same', async () => {
    const bytes = randomBytes(5 * 1024 * 1024)
    writeFileSync(join(dir, 'bytes'), bytes)
    const { status, bytes: seen } = await run(KEY, node("require('node:fs').createReadStream(process.argv[1]).pipe(process.stdout)", join(dir, 'bytes')))
    expect(status).toBe(0)
    expect(seen.equals(bytes)).toBe(true)
  })

  it('nothing is started for a key that is not there, a name with .., a value of 7 characters and a folder that leads out', async () => {
    key('madeup-short.local', '1234567')
    expect(await refused(66, ['--key', 'madeup-nowhere=T'])).toContain('there is no madeup-nowhere.local')
    expect(await refused(64, ['--key', '../madeup-token=T'])).toContain("no '..'")
    expect(await refused(66, ['--key', 'madeup-short=T'])).toContain('shorter than 8')
    mkdirSync(join(dir, 'outside'))
    writeFileSync(join(dir, 'outside', 'madeup-token.local'), VALUE)
    symlinkSync(join(dir, 'outside'), join(keys, 'dev'), 'junction')
    expect(await refused(66, [...KEY, '--env', 'dev'])).toContain('outside the keys folder')
  })
})

it('the help and the README tell that what is left ends with the command, also on Windows', () => {
  const help = spawnSync(process.execPath, ['run/keystore.mjs'], { encoding: 'utf8' }).stdout
  const readme = readFileSync('run/README.md', 'utf8')
  expect(help).toContain('What it leaves in the background is ended with it.')
  expect(readme).toContain('On Windows all that the program started is ended with the command')
  expect(readme).toContain('The first start on a Windows machine takes about a second longer')
  for (const text of [help, readme]) expect(text).not.toMatch(/not on Windows|can go on running/)
})
