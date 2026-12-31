import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { blank } from '../run/blank.mjs'

// The command as an agent starts it, with a made-up value in a made-up keys folder; the real one is never looked at.
const VALUE = 'madeup-value-0123456789'
const WINDOWS = process.platform === 'win32'
const PATH = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH')!

let dir: string
let keys: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-run-'))
  keys = join(dir, 'keys')
  mkdirSync(join(keys, 'prod'), { recursive: true })
  mkdirSync(join(keys, 'dev'))
  key('madeup-token', `\uFEFF${VALUE}\n`)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const key = (name: string, text: string) => writeFileSync(join(keys, 'prod', `${name}.local`), text)
const envOf = (over: Record<string, string> = {}) => ({ ...process.env, KEYSTORE_KEYS: keys, ...over })
const command = (words: string[], { env = {}, input = '' }: { env?: Record<string, string>; input?: string | Buffer } = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, ['run/keystore.mjs', ...words], { env: envOf(env), input, maxBuffer: 64 * 1024 * 1024 })
  return { status, stdout: stdout.toString(), stderr: stderr.toString(), bytes: stdout }
}
const withKey = (...program: string[]) => ['run', '--key', 'madeup-token=T', '--', ...program]
const node = (code: string) => [process.execPath, '-e', code]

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

describe('the program', () => {
  it('has the key in Python, and its print is blanked', () => {
    const { status, stdout, stderr } = command(withKey('python', '-c', "import os;print(len(os.environ['T']));print('Bearer '+os.environ['T'])"))
    expect({ status, lines: stdout.split(/\r?\n/), stderr }).toEqual({ status: 0, lines: ['23', 'Bearer [key hidden]', ''], stderr: '' })
  })

  it('has the key in an address in bash, and ends with its own exit code', () => {
    const { status, stdout } = command(withKey('bash', '-c', 'echo "https://a.example/signin/$T"; exit 7'), { env: gitsBashFirst() })
    expect({ status, stdout }).toEqual({ status: 7, stdout: 'https://a.example/signin/[key hidden]\n' })
  })

  it('reads standard input, the other variables and the folder as by hand', () => {
    const code = "process.stdin.on('data', (text) => process.stdout.write(text + process.env.OTHER + process.cwd()))"
    expect(command(withKey(...node(code)), { env: { OTHER: ' other ' }, input: 'typed' }).stdout).toBe(`typed other ${process.cwd()}`)
  })

  it('gets the new value when the variable is there already, in any case on Windows', () => {
    const code = "process.stdout.write(String(process.env.cf_token === '" + VALUE + "'))"
    const { stdout } = command(['run', '--key', 'madeup-token=cf_token', '--', ...node(code)], { env: { [WINDOWS ? 'CF_TOKEN' : 'cf_token']: 'old' } })
    expect(stdout).toBe('true')
  })

  it('has its line seen while it still runs', async () => {
    // It ends only when its standard input does, and that is closed only once the line was seen.
    const child = spawn(process.execPath, ['run/keystore.mjs', ...withKey(...node("console.log('a line'); process.stdin.resume()"))], { env: envOf() })
    const seen = await new Promise<string>((resolve) => child.stdout.once('data', (piece) => resolve(String(piece))))
    expect(seen).toBe('a line\n')
    expect(child.exitCode).toBeNull()
    child.stdin.end()
    expect(await new Promise((resolve) => child.once('close', resolve))).toBe(0)
  })

  it.runIf(WINDOWS)('is started when it is a .com', () => {
    expect(command(withKey('chcp')).status).toBe(0)
  })
})

describe('the output', () => {
  it('never shows a part of the key, wherever it is cut between two writes', () => {
    const code = `
      const { setTimeout: wait } = require('node:timers/promises')
      const value = process.env.T
      ;(async () => {
        for (let cut = 0; cut <= value.length; cut++) {
          for (const out of [process.stdout, process.stderr]) out.write('<' + value.slice(0, cut))
          await wait(15)
          for (const out of [process.stdout, process.stderr]) out.write(value.slice(cut) + '>')
          await wait(15)
        }
        process.exitCode = 3
      })()`
    const hidden = '<[key hidden]>'.repeat(VALUE.length + 1)
    expect(command(withKey(...node(code)))).toMatchObject({ status: 3, stdout: hidden, stderr: hidden })
  })

  it.each(['child_process', '*'])("holds no key from Node's own debug output with NODE_DEBUG=%s", (sections) => {
    const { status, stdout, stderr } = command(withKey('python', '-c', "import os;print(os.environ['T'], os.environ['NODE_DEBUG'])"), { env: { NODE_DEBUG: sections } })
    expect({ status, stdout: stdout.trimEnd() }).toEqual({ status: 0, stdout: `[key hidden] ${sections}` })
    // As it is, and as the bytes of a piece.
    expect(stderr).not.toContain(VALUE)
    expect(stderr).not.toContain(Buffer.from('madeup-val').toString('hex').replace(/..(?=.)/g, '$& '))
  })

  it.skipIf(WINDOWS)('can be opened by its path, as by hand, and is blanked there too', () => {
    const code = 'echo "hi $T" > /dev/stdout; echo rc $?; echo "a $T" | tee /dev/stderr'
    expect(command(withKey('bash', '-c', code))).toMatchObject({ status: 0, stdout: 'hi [key hidden]\nrc 0\na [key hidden]\n', stderr: 'a [key hidden]\n' })
  })

  const through = (values: string[], pieces: (string | Buffer)[]) => {
    const stream = blank(values)
    const seen: Buffer[] = []
    stream.on('data', (piece: Buffer) => seen.push(piece))
    for (const piece of pieces) stream.write(piece)
    return new Promise<string>((resolve) => stream.on('end', () => resolve(Buffer.concat(seen).toString())).end())
  }

  it('is blanked in pieces of any size, and a start that is not the key is let go', async () => {
    const text = `${VALUE}${VALUE} madeup-madeup-value-01234 ${VALUE} madeup-val`
    for (let size = 1; size <= text.length; size++) {
      const pieces = Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size))
      expect(await through([VALUE], pieces)).toBe('[key hidden][key hidden] madeup-madeup-value-01234 [key hidden] madeup-val')
    }
  })

  it('hides the longer of two values that begin alike', async () => {
    expect(await through(['madeup-one', 'madeup-one-more'], ['a madeup-one', '-more b madeup-one', ' c'])).toBe('a [key hidden] b [key hidden] c')
  })

  it('of 5 MB of random bytes arrives the same', () => {
    const bytes = randomBytes(5 * 1024 * 1024)
    writeFileSync(join(dir, 'bytes'), bytes)
    const answer = command(withKey(...node("require('node:fs').createReadStream(process.argv[1]).pipe(process.stdout)"), join(dir, 'bytes')))
    expect(answer.status).toBe(0)
    expect(answer.bytes.equals(bytes)).toBe(true)
  })
})

describe('nothing is started', () => {
  const refused = (words: string[], exit: number, env: Record<string, string> = {}) => {
    const { status, stdout, stderr } = command(words, { env })
    expect({ status, stdout }).toEqual({ status: exit, stdout: '' })
    expect(stderr).toMatch(/^keystore: [^\n]+\n$/)
    expect(stderr).not.toContain('madeup-val')
    expect(existsSync(join(dir, 'made'))).toBe(false)
    return stderr
  }
  const maker = () => [...node("require('node:fs').writeFileSync(process.argv[1], '')"), join(dir, 'made')]
  const line = (pair: string) => ['run', '--key', pair, '--', ...maker()]

  it('but the program of these checks does make its file when the key is good', () => {
    expect(command(line('madeup-token=T')).status).toBe(0)
    expect(existsSync(join(dir, 'made'))).toBe(true)
  })

  it.each(['../x=T', 'a..b=T', 'a/b=T', '=T', 'madeup-token', 'madeup-token=', 'madeup-token=1X', 'madeup-token=T=U'])('for the bad pair %s', (pair) => {
    refused(line(pair), 64)
  })

  it('for wrong words', () => {
    refused(['run', '--key', 'madeup-token=T', ...maker()], 64)
    refused(['run', '--key', 'madeup-token=T', '--'], 64)
    refused(['run', '--', ...maker()], 64)
    refused(['walk', '--key', 'madeup-token=T', '--', ...maker()], 64)
  })

  it('for a key that is not there in prod, and says what was looked for', () => {
    expect(refused(line('madeup-nowhere=T'), 66)).toBe('keystore: there is no madeup-nowhere.local or madeup-nowhere.json in the prod folder of the keys folder.\n')
    refused(line('madeup-token=T'), 66, { KEYSTORE_KEYS: join(dir, 'nowhere') })
  })

  it('for a file of 7 characters', () => {
    key('madeup-odd', ' 1234567\n')
    expect(refused(line('madeup-odd=T'), 66)).toContain('shorter than 8')
  })

  it('for a prod folder that leads out of the keys folder', () => {
    rmSync(join(keys, 'prod'), { recursive: true })
    mkdirSync(join(dir, 'outside'))
    writeFileSync(join(dir, 'outside', 'madeup-token.local'), VALUE)
    symlinkSync(join(dir, 'outside'), join(keys, 'prod'), 'junction')
    expect(refused(line('madeup-token=T'), 66)).toContain('outside the keys folder')
  })

  it('for a program that is not there', () => {
    expect(refused(withKey('madeup-program'), 64)).toMatch(/^keystore: madeup-program could not be started: /)
  })

  it('for a value with a NUL byte, which Node would print in its own error', () => {
    key('madeup-nul', 'madeup\0secret-value')
    expect(refused(line('madeup-nul=T'), 70)).not.toMatch(/madeup|secret/)
  })
})

it('without a word prints what is served and what is not, as the README does', () => {
  const { status, stdout, stderr } = command([])
  expect({ status, stderr }).toEqual({ status: 0, stderr: '' })
  for (const text of [stdout, readFileSync('run/README.md', 'utf8')])
    for (const word of ['<name>.local', '[key hidden]', 'ssh', '.cmd', '.bat', "must be Git's", 'PowerShell session is WSL', 'C:/Program Files/Git/bin/bash.exe'])
      expect(text).toContain(word)
})
