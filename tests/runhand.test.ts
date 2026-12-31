import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { onWindows } from '../run/windows.mjs'

// A program starts and ends behind the command as by hand. The key is made up, in a made-up keys folder.
const VALUE = 'madeup-value-0123456789'
const WINDOWS = process.platform === 'win32'
const PATH = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH')!

let dir: string
let bin: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-runhand-'))
  bin = join(dir, 'bin')
  mkdirSync(join(dir, 'keys', 'prod'), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(dir, 'keys', 'prod', 'madeup-token.local'), VALUE)
  writeFileSync(join(bin, 'args.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)))')
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))

const env = () => ({ ...process.env, KEYSTORE_KEYS: join(dir, 'keys'), [PATH]: bin + delimiter + process.env[PATH] })
const line = (program: string[]) => ['run/keystore.mjs', 'run', '--key', 'madeup-token=T', '--', ...program]
const command = (program: string[], input = '') => {
  const words = program.length ? line(program) : ['run/keystore.mjs']
  const { status, stdout, stderr } = spawnSync(process.execPath, words, { env: env(), input, encoding: 'utf8' })
  return { status, stdout, stderr }
}
const node = (code: string) => [process.execPath, '-e', code]
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const gone = (pid: number) => expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false)
const tool = (name: string, ...lines: string[]) => writeFileSync(join(bin, name), ['@echo off', ...lines, ''].join('\r\n'))
const ARGS = `"${process.execPath}" "%~dp0args.mjs"`

describe('the line for cmd.exe', () => {
  const words = (...args: string[]) => {
    tool('madeup-tool.cmd')
    const { args: given } = onWindows('madeup-tool', args, { Path: bin, PATHEXT: '.COM;.EXE;.BAT;.CMD;.JS' })!
    return given.at(-1)!.slice(`""${join(bin, 'madeup-tool.cmd')}" `.length, -1)
  }

  it('leaves a harmless word bare and quotes every other one', () => {
    expect(words('go', '--help', 'C:\\a\\', 'a b', '', 'q"r', 'p^q', 'a b\\', 'a\\"b', '100%', '%OS%')).toBe(
      'go --help C:\\a\\ "a b" "" "q""r" "p^q" "a b\\\\" "a\\\\""b" "100%%cd:~,%" "%%cd:~,%OS%%cd:~,%"',
    )
  })

  it('is not made for an argument with a line break, which cmd would cut there', () => {
    expect(() => words('a\nb')).toThrow(expect.objectContaining({ exit: 64 }))
  })

  it('goes to the first folder of PATH and the first ending of PATHEXT, never to a file without one', () => {
    const second = join(dir, 'a;b')
    mkdirSync(second)
    for (const file of [join(bin, 'x'), join(bin, 'x.js'), join(second, 'x.exe'), join(second, 'x.com')]) writeFileSync(file, '')
    const found = (order?: string) => onWindows('x', [], { PATH: [bin, `"${second}"`].join(delimiter), ...(order && { PATHEXT: order }) })?.file
    expect(found()).toBe(join(second, 'x.com'))
    expect(found('.EXE;.COM')).toBe(join(second, 'x.exe'))
    expect(onWindows('x', [], { PATH: bin })).toBeUndefined()
  })
})

describe.runIf(WINDOWS)('on Windows', () => {
  it('npm starts by its bare name and as npm.cmd', () => {
    const byHand = spawnSync('npm --version', { shell: true, encoding: 'utf8' }).stdout
    expect(byHand).toMatch(/^\d+\./)
    for (const name of ['npm', 'npm.cmd']) expect(command([name, '--version'])).toEqual({ status: 0, stdout: byHand, stderr: '' })
  })

  const HARD = ['go', 'a b', 'x&y', 'q"r', 'p^q', '%OS%', '100%', 'end\\', '', 'C:\\a\\', '!x!', 'a|b>c', 'a=b', 'a,b;c', '*.js', '(z)', 'a b\\']

  it('a .cmd that hands on %* gets every argument as given, also from a folder with a blank in its name', () => {
    tool('madeup-all.cmd', `${ARGS} %*`)
    expect(JSON.parse(command(['madeup-all', ...HARD]).stdout)).toEqual(HARD)
    bin = join(dir, 'a folder')
    mkdirSync(bin)
    writeFileSync(join(bin, 'args.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)))')
    tool('madeup-all.cmd', `${ARGS} %*`)
    for (const path of [join(bin, 'madeup-all.cmd'), join(bin, 'madeup-all').replaceAll('\\', '/')])
      expect(JSON.parse(command([path, ...HARD]).stdout)).toEqual(HARD)
  })

  it.each(['a b', 'x&y', 'p^q', '%OS%'])('a .cmd that uses %%~1 and %%~2 gets %s as given', (word) => {
    tool('madeup-two.cmd', `if "%~1"=="go" ${ARGS} "%~2"`)
    expect(JSON.parse(command(['madeup-two', 'go', word]).stdout)).toEqual([word])
  })

  it.each([
    ['if "%1"=="go" goto g', 'go'],
    ['if %1==go goto g', 'go'],
    ['if /i "%1"=="--help" goto g', '--help'],
  ])('a .cmd finds true: %s', (compare, word) => {
    tool('madeup-if.cmd', compare, 'echo no', 'exit /b 1', ':g', 'echo yes')
    expect(command(['madeup-if', word])).toEqual({ status: 0, stdout: 'yes\r\n', stderr: '' })
  })

  it('a .cmd has the key, blanked, standard input and its own exit code', () => {
    tool('madeup-key.cmd', 'set /p LINE=', 'echo %T% %LINE%', 'exit /b 7')
    expect(command(['madeup-key'], 'typed\r\n')).toEqual({ status: 7, stdout: '[key hidden] typed\r\n', stderr: '' })
  })

  it('a name that is nowhere, or only a .js, starts nothing and says what is started', () => {
    writeFileSync(join(bin, 'madeup-script.js'), `require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'made'))}, '')`)
    for (const name of ['madeup-nowhere', 'madeup-script', 'madeup-script.js', join(bin, 'madeup-script.js'), join(bin, 'madeup-script')])
      expect(command([name])).toEqual({ status: 64, stdout: '', stderr: `keystore: ${name} could not be started: only .com, .exe, .bat and .cmd programs are.\n` })
    expect(existsSync(join(dir, 'made'))).toBe(false)
  })
})

describe('the end', () => {
  it('on Ctrl+C or Ctrl+Break is the end of the program, with its last line and its exit code', () => {
    // Python can send Ctrl+Break to one group of processes only; elsewhere the signal goes to the command alone.
    const sender = `
import signal, subprocess, sys
windows = sys.platform == 'win32'
group = {'creationflags': subprocess.CREATE_NEW_PROCESS_GROUP} if windows else {}
command = subprocess.Popen(sys.argv[1:], stdout=subprocess.PIPE, **group)
command.stdout.readline()
command.send_signal(signal.CTRL_BREAK_EVENT if windows else signal.SIGINT)
print(command.stdout.read().decode().strip(), command.wait())`
    const code = `
      const timer = setInterval(() => {}, 1000)
      process.on('${WINDOWS ? 'SIGBREAK' : 'SIGINT'}', () => setTimeout(() => { console.log('last words'); clearInterval(timer); process.exitCode = 5 }, 200))
      console.log('ready')`
    for (let time = 0; time < 3; time++) {
      const { stdout, stderr } = spawnSync('python', ['-c', sender, process.execPath, ...line(node(code))], { env: env(), encoding: 'utf8' })
      expect({ stdout: stdout.trim(), stderr }).toEqual({ stdout: 'last words 5', stderr: '' })
    }
  })

  /** Starts a leftover that ends by itself at last, prints its number, the time and the key, and ends with 7. */
  const leaves = (leftover: string) =>
    node(`
      const left = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => process.exit(), 15000);${leftover}`)}], { stdio: 'inherit' })
      left.unref()
      left.once('spawn', () => { console.log([left.pid, Date.now(), process.env.T].join(' ')); process.exitCode = 7 })`)

  it.each([
    ['is silent', ''],
    ['prints the key without end', "const more = () => process.stdout.write((process.env.T + ' ').repeat(3000), (error) => error ? process.exit() : setImmediate(more)); more()"],
  ])('does not wait for a leftover that holds the output and %s', async (_, leftover) => {
    const { status, stdout, stderr } = command(leaves(leftover))
    const now = Date.now()
    const [, pid, time] = /(\d+) (\d{13}) \[key hidden\]/.exec(stdout)!
    try {
      expect({ status, stderr }).toEqual({ status: 7, stderr: '' })
      expect(now - Number(time)).toBeLessThan(2000)
      expect(stdout).not.toContain('madeup')
      await gone(Number(pid))
    } finally {
      if (alive(Number(pid))) process.kill(Number(pid))
    }
  })

  it('comes for a program that prints without end when its reader closes, with no error text', async () => {
    const child = spawn(process.execPath, line(node("console.log(process.pid); setInterval(() => console.log('more'), 1)")), { env: env() })
    let errors = ''
    child.stderr.on('data', (piece) => (errors += piece))
    const first = await new Promise<string>((resolve) => child.stdout.once('data', (piece) => resolve(String(piece))))
    child.stdout.destroy()
    await new Promise((resolve) => child.once('close', resolve))
    expect(errors).toBe('')
    await gone(parseInt(first))
  })

  it('loses nothing for a reader that is slow', async () => {
    const child = spawn(process.execPath, line(node("process.stdout.write('x'.repeat(300000) + process.env.T)")), { env: env() })
    await new Promise((resolve) => setTimeout(resolve, 2000))
    let length = 0
    child.stdout.on('data', (piece) => (length += piece.length))
    expect(await new Promise((resolve) => child.once('close', resolve))).toBe(0)
    expect(length).toBe(300000 + '[key hidden]'.length)
  })

  it.skipIf(WINDOWS)('by a signal does not wait for a reader that takes nothing', async () => {
    const child = spawn(process.execPath, line(node("console.log('x'.repeat(1000000))")), { env: env() })
    await new Promise((resolve) => child.stdout.once('readable', resolve))
    child.kill('SIGTERM')
    expect(await new Promise((resolve) => child.once('exit', resolve))).toBe(143)
    child.stdout.destroy()
  })

  it.skipIf(WINDOWS).each([['SIGTERM', 143], ['SIGHUP', 129]] as const)('by %s ends what the program started too', async (signal, status) => {
    const child = spawn(process.execPath, line(['bash', '-c', 'sleep 30 & echo $! $$; wait']), { env: env() })
    const pids = await new Promise<string>((resolve) => child.stdout.once('data', (piece) => resolve(String(piece))))
    child.kill(signal)
    expect(await new Promise((resolve) => child.once('close', resolve))).toBe(status)
    for (const pid of pids.trim().split(' ')) await gone(Number(pid))
  })
})

it('is told by the help and the README, with no word that a .cmd is not started', () => {
  for (const text of [command([]).stdout, readFileSync('run/README.md', 'utf8').replaceAll('`', '')]) {
    expect(text).toContain('.com, .exe, .bat and .cmd programs are started')
    expect(text).not.toMatch(/not \.cmd|only \.exe/)
  }
})
