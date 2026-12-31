import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { blank } from '../run/blank.mjs'

// Several keys at once and keys of `dev`, with made-up values in a made-up keys folder; the real one is never looked at.
const WINDOWS = process.platform === 'win32'
const SHORT = 'madeup-value-0123'
const LONG = 'madeup-value-0123456789'
const AROUND = 'x-madeup-value-0123-rest-of-it'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-runkeys-'))
  for (const env of ['prod', 'dev']) mkdirSync(join(dir, 'keys', env), { recursive: true })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const key = (file: string, text: string) => writeFileSync(join(dir, 'keys', file), text)
const run = (options: string[], code: string) => {
  const env = { ...process.env, KEYSTORE_KEYS: join(dir, 'keys') }
  const { status, stdout, stderr } = spawnSync(process.execPath, ['run/keystore.mjs', 'run', ...options, '--', process.execPath, '-e', code, join(dir, 'made')], { env, encoding: 'utf8' })
  return { status, stdout, stderr }
}
const refused = (options: string[], exit: number) => {
  const { status, stdout, stderr } = run(options, "require('node:fs').writeFileSync(process.argv[1], '')")
  expect({ status, stdout, started: existsSync(join(dir, 'made')) }).toEqual({ status: exit, stdout: '', started: false })
  expect(stderr).toMatch(/^keystore: [^\n]+\n$/)
  expect(stderr).not.toContain('madeup-value')
  return stderr
}

describe('several keys', () => {
  it('are all read by the program and all blanked on both outputs', () => {
    key('prod/madeup-a.local', 'madeup-value-of-a')
    key('prod/madeup-b.local', 'other-madeup-value')
    const code = "const { A, B } = process.env; for (const out of [process.stdout, process.stderr]) out.write([A.length, B.length, A, B].join(' '))"
    const seen = '17 18 [key hidden] [key hidden]'
    expect(run(['--key', 'madeup-a=A', '--key', 'madeup-b=B'], code)).toEqual({ status: 0, stdout: seen, stderr: seen })
  })

  it('start nothing when one of them is not there', () => {
    key('prod/madeup-a.local', LONG)
    for (const options of [['--key', 'madeup-a=A', '--key', 'madeup-b=B'], ['--key', 'madeup-b=B', '--key', 'madeup-a=A']])
      expect(refused(options, 66)).toContain('madeup-b.local')
  })

  it('are refused for the same variable twice, on Windows in any case', () => {
    key('prod/madeup-a.local', LONG)
    key('prod/madeup-b.local', SHORT)
    refused(['--key', 'madeup-a=T', '--key', 'madeup-b=T'], 64)
    const both = ['--key', 'madeup-a=T', '--key', 'madeup-b=t']
    if (WINDOWS) refused(both, 64)
    else expect(run(both, 'console.log(process.env.T.length, process.env.t.length)').stdout).toBe('23 17\n')
  })
})

describe('--env', () => {
  const length = 'process.stdout.write(String(process.env.T.length))'

  it('says where the keys are looked for, prod when left out, before or behind --key', () => {
    key('prod/madeup-both.local', SHORT)
    key('dev/madeup-both.local', LONG)
    const pair = ['--key', 'madeup-both=T']
    expect(run(pair, length).stdout).toBe('17')
    expect(run([...pair, '--env', 'prod'], length).stdout).toBe('17')
    expect(run([...pair, '--env', 'dev'], length).stdout).toBe('23')
    expect(run(['--env', 'dev', ...pair], length).stdout).toBe('23')
  })

  it.each([
    ['dev', 'prod', []],
    ['prod', 'dev', ['--env', 'dev']],
  ])('of a key that is only in %s is named and not taken when %s is asked for', (there, asked, options) => {
    key(`${there}/madeup-one.local`, LONG)
    const pair = ['--key', 'madeup-one=T']
    expect(refused([...pair, ...options], 66)).toBe(
      `keystore: there is no madeup-one.local or madeup-one.json in the ${asked} folder of the keys folder, but there is one in the ${there} folder: --env ${there} takes it from there.\n`,
    )
    expect(run([...pair, '--env', there], length)).toEqual({ status: 0, stdout: '23', stderr: '' })
  })

  it('names what was looked for when the key is nowhere', () => {
    expect(refused(['--key', 'madeup-only=T', '--env', 'dev'], 66)).toBe(
      'keystore: there is no madeup-only.local or madeup-only.json in the dev folder of the keys folder.\n',
    )
  })

  it('takes one word, prod or dev', () => {
    key('prod/madeup-a.local', LONG)
    const pair = ['--key', 'madeup-a=T']
    expect(refused([...pair, '--env', 'test'], 64)).toContain('prod or dev')
    refused([...pair, '--env'], 64)
    refused([...pair, '--env', 'prod', '--env', 'dev'], 64)
    refused(['--env', 'prod'], 64)
  })
})

describe('values that share text', () => {
  const through = (values: string[], pieces: string[]) => {
    const stream = blank(values)
    const seen: Buffer[] = []
    stream.on('data', (piece: Buffer) => seen.push(piece))
    for (const piece of pieces) stream.write(piece)
    return new Promise<string>((resolve) => stream.on('end', () => resolve(Buffer.concat(seen).toString())).end())
  }

  it.each([
    ['the longer of two that begin alike', [SHORT, LONG], `<${LONG}>`, '<[key hidden]>'],
    ['the shorter of two that begin alike', [SHORT, LONG], `<${SHORT}>`, '<[key hidden]>'],
    ['one that holds the other', [SHORT, AROUND], `<${AROUND}>`, '<[key hidden]>'],
    ['the end of one that is the beginning of the other', ['madeup-aaaa-shared', 'shared-bbbb-madeup'], '<madeup-aaaa-shared-bbbb-madeup>', '<[key hidden]>'],
    ['one behind the other', [SHORT, AROUND], `<${SHORT}${AROUND}>`, '<[key hidden][key hidden]>'],
    ['a start of the longer that goes on differently', [SHORT, AROUND], '<x-madeup-value-0123-rest-of-all>', '<x-[key hidden]-rest-of-all>'],
    ['a start of the longer at the end of the output', [SHORT, LONG], `<${LONG.slice(0, -1)}`, '<[key hidden]45678'],
  ])('%s, cut at every place', async (_, values, text, seen) => {
    for (let cut = 0; cut <= text.length; cut++) expect(await through(values, [text.slice(0, cut), text.slice(cut)])).toBe(seen)
    expect(await through(values, [...text])).toBe(seen)
  })

  it.each([
    ['one value that overlaps itself', ['00000000'], '0'],
    ['two values that overlap each other', ['madeup-aaaa-shared-', 'shared-bbbb-madeup-'], 'madeup-aaaa-shared-bbbb-'],
  ])('%s, over and over in small pieces, takes no longer the longer it goes on', async (_, values, part) => {
    const pieces = Array.from({ length: 2000 }, () => part.repeat(Math.ceil(100 / part.length)))
    const start = performance.now()
    expect(await through(values, ['<', ...pieces, values[0], '>'])).toBe('<[key hidden]>')
    // A few hundredths of a second; several seconds when each piece is looked at from the start of the stretch.
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('are blanked in a program that cuts them between two writes', () => {
    key('prod/madeup-a.local', SHORT)
    key('prod/madeup-b.local', AROUND)
    const code = `
      const { setTimeout: wait } = require('node:timers/promises')
      const text = '<' + process.env.B + '>'
      ;(async () => {
        for (let cut = 0; cut <= text.length; cut++) {
          process.stdout.write(text.slice(0, cut))
          await wait(15)
          process.stdout.write(text.slice(cut))
          await wait(15)
        }
      })()`
    expect(run(['--key', 'madeup-a=A', '--key', 'madeup-b=B'], code)).toEqual({ status: 0, stdout: '<[key hidden]>'.repeat(AROUND.length + 3), stderr: '' })
  })
})

it('the help and the README name several --key and --env', () => {
  const { stdout } = spawnSync(process.execPath, ['run/keystore.mjs'], { encoding: 'utf8' })
  for (const text of [stdout, readFileSync('run/README.md', 'utf8')])
    for (const word of ['[--key ...]', '[--env prod|dev]', '--env dev', 'a variable of its own']) expect(text).toContain(word)
})
