import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { blank } from '../run/blank.mjs'
import { readKey } from '../run/key.mjs'

// The forms a key comes back in, keys of several lines and JSON keys, with made-up values in a made-up keys folder; the
// real one is never looked at.
const ODD = 'https://a.example/x?k=Zm9v+/%20é"q&t=1'
const SPACED = 'my made+up key'
const ID = 'madeup-id-0123456789'
const SECRET = 'madeup-secret-0123456789'
const ACCESS = JSON.stringify({ 'CF-Access-Client-Id': ID, 'CF-Access-Client-Secret': SECRET })
const LINES = ['-- made-up private text --', 'bWFkZXVwLWxpbmUtb25l+/0123456789', 'bWFkZXVwLWxpbmUtdHdv+/0123456789', '-- end of made-up text --']
const HIDDEN = '[key hidden]'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-runforms-'))
  for (const env of ['prod', 'dev']) mkdirSync(join(dir, 'keys', env), { recursive: true })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const key = (file: string, text: string) => writeFileSync(join(dir, 'keys', file), text)
const run = (options: string[], ...program: string[]) => {
  const env = { ...process.env, KEYSTORE_KEYS: join(dir, 'keys') }
  const { status, stdout, stderr } = spawnSync(process.execPath, ['run/keystore.mjs', 'run', ...options, '--', ...program], { env, maxBuffer: 64 * 1024 * 1024 })
  return { status, stdout: stdout.toString(), stderr: stderr.toString(), bytes: stdout }
}
const node = (code: string, ...args: string[]) => [process.execPath, '-e', code, ...args]
const refused = (word: string, ...options: string[]) => {
  const { status, stdout, stderr } = run(['--key', `${word}=T`, ...options], ...node("require('node:fs').writeFileSync(process.argv[1], '')", join(dir, 'made')))
  expect({ status, stdout, started: existsSync(join(dir, 'made')) }).toEqual({ status: 66, stdout: '', started: false })
  expect(stderr).toMatch(/^keystore: [^\n]+\n$/)
  return stderr
}

const through = (values: string[], pieces: (string | Buffer)[]) => {
  const stream = blank(values)
  const seen: Buffer[] = []
  stream.on('data', (piece: Buffer) => seen.push(piece))
  for (const piece of pieces) stream.write(piece)
  return new Promise<string>((resolve) => stream.on('end', () => resolve(Buffer.concat(seen).toString())).end())
}
/** Cut between two writes at every byte, and in single bytes. */
const atEveryCut = async (values: string[], text: string, seen: string) => {
  const bytes = Buffer.from(text)
  for (let cut = 0; cut <= bytes.length; cut++) expect(await through(values, [bytes.subarray(0, cut), bytes.subarray(cut)])).toBe(seen)
  expect(await through(values, Array.from(bytes, (byte) => Buffer.from([byte])))).toBe(seen)
}

const lower = (text: string) => text.replace(/%../g, (code) => code.toLowerCase())
const base64 = (text: string) => Buffer.from(text).toString('base64')

describe('a value is hidden', () => {
  it.each([
    ['as it is', ODD, HIDDEN],
    ['by encodeURIComponent', encodeURIComponent(ODD), HIDDEN],
    ['by encodeURIComponent in lower case', lower(encodeURIComponent(ODD)), HIDDEN],
    ['by encodeURI', encodeURI(ODD), HIDDEN],
    ["by Python's quote", encodeURIComponent(ODD).replaceAll('%2F', '/'), HIDDEN],
    ['by JSON.stringify', JSON.stringify(ODD), `"${HIDDEN}"`],
    ['by JSON.stringify with \\/', JSON.stringify(ODD).replaceAll('/', '\\/'), `"${HIDDEN}"`],
    ['by a JSON writer that escapes & and é', JSON.stringify(ODD).replaceAll('&', '\\u0026').replaceAll('é', '\\u00E9'), `"${HIDDEN}"`],
    ['in base64', base64(ODD), HIDDEN],
    ['in base64 behind u:', base64(`u:${ODD}`), `dT${HIDDEN}`],
    ['in base64 behind us:', base64(`us:${ODD}`), `dXM6${HIDDEN}`],
    ['in base64 behind use:', base64(`use:${ODD}`), `dXNlO${HIDDEN}`],
  ])('%s, cut at every place', async (_, text, seen) => {
    await atEveryCut([ODD], `<${text}>`, `<${seen}>`)
  })

  it.each([
    ["by Python's quote_plus", 'my+made%2Bup+key', HIDDEN],
    ["by Python's quote_plus in lower case", 'my+made%2bup+key', HIDDEN],
    ['by URLSearchParams', String(new URLSearchParams({ k: SPACED, more: '1 2' })), `k=${HIDDEN}&more=1+2`],
    ['by encodeURIComponent', 'my%20made%2Bup%20key', HIDDEN],
    ['by JSON.stringify', JSON.stringify(SPACED), `"${HIDDEN}"`],
    ['in base64', base64(SPACED), HIDDEN],
    ['as it is', SPACED, HIDDEN],
  ])('with blanks inside %s, cut at every place', async (_, text, seen) => {
    await atEveryCut([SPACED], `<+ ${text} +>`, `<+ ${seen} +>`)
  })

  it('and a value without a blank is not hidden where a + stands inside it', async () => {
    await atEveryCut(['madeup-value-0123'], 'madeup+value+0123 madeup-+value-0123', 'madeup+value+0123 madeup-+value-0123')
  })

  it('in JSON and percent-encoded when a character takes two units', async () => {
    const value = 'madeup-\u{1F511}\t\\-value'
    await atEveryCut([value], `${JSON.stringify(value)} "madeup-\\ud83d\\udd11\\t\\\\-value" ${encodeURIComponent(value)}`, `"${HIDDEN}" "${HIDDEN}" ${HIDDEN}`)
  })

  it.each([
    ['', ODD],
    [' of a value with blanks', SPACED],
  ])('in every form that Python prints%s, on both outputs', (_, value) => {
    key('prod/madeup-odd.local', value)
    const code = `
import base64, json, os, sys, urllib.parse
T = os.environ['T']
for out in (sys.stdout, sys.stderr):
    for text in (urllib.parse.quote(T), urllib.parse.quote(T, safe=''), urllib.parse.quote_plus(T), urllib.parse.urlencode({'k': T}), json.dumps(T), json.dumps({'k': T})):
        print(text, file=out)
    for before in ('', 'u:', 'us:', 'use:'):
        print(base64.b64encode((before + T).encode()).decode(), file=out)
sys.exit(3)`
    const seen = [HIDDEN, HIDDEN, HIDDEN, `k=${HIDDEN}`, `"${HIDDEN}"`, `{"k": "${HIDDEN}"}`, HIDDEN, `dT${HIDDEN}`, `dXM6${HIDDEN}`, `dXNlO${HIDDEN}`, '']
    const { status, stdout, stderr } = run(['--key', 'madeup-odd=T'], 'python', '-c', code)
    expect({ status, stdout: stdout.split(/\r?\n/), stderr: stderr.split(/\r?\n/) }).toEqual({ status: 3, stdout: seen, stderr: seen })
  })

  it('percent-encoded in the middle of the percent-encoded address of another', async () => {
    const inner = 'madeup/inner+value'
    const address = `https://a.example/${inner}/x?y=1`
    for (const text of [encodeURIComponent(address), lower(encodeURIComponent(address)), encodeURI(address)]) await atEveryCut([inner, address], `<${text}>`, `<${HIDDEN}>`)
  })

  it('and what only begins like one of its forms is let go', async () => {
    const text = `100% \\ "\\u00" ${encodeURIComponent(ODD).slice(0, -1)}`
    await atEveryCut([ODD], text, text)
  })
})

describe('a JSON key', () => {
  const both = ['--key', 'madeup-access.CF-Access-Client-Id=ID', '--key', 'madeup-access.CF-Access-Client-Secret=SECRET']

  it('gives its fields, and both are hidden', () => {
    key('prod/madeup-access.json', ACCESS)
    const code = 'const { ID, SECRET } = process.env; console.log(ID.length, SECRET.length, ID, SECRET)'
    expect(run(both, ...node(code))).toMatchObject({ status: 0, stdout: `20 24 ${HIDDEN} ${HIDDEN}\n`, stderr: '' })
  })

  it('has its other field hidden too when the program opens the file itself', () => {
    key('prod/madeup-access.json', ACCESS)
    const code = "console.log(JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'))['CF-Access-Client-Secret'])"
    expect(run(both.slice(0, 2), ...node(code, join(dir, 'keys/prod/madeup-access.json')))).toMatchObject({ status: 0, stdout: `${HIDDEN}\n` })
  })

  it('gives its whole text without a field, hidden as one, cut at every place', async () => {
    key('prod/madeup-access.json', `\uFEFF${ACCESS}\n`)
    expect(run(['--key', 'madeup-access=ALL'], ...node('console.log(process.env.ALL.length, process.env.ALL)')).stdout).toBe(`${ACCESS.length} ${HIDDEN}\n`)
    process.env.KEYSTORE_KEYS = join(dir, 'keys')
    try {
      const { value, hidden } = readKey('madeup-access', 'prod')
      expect(value).toBe(ACCESS)
      await atEveryCut(hidden, `<${ACCESS}>`, `<${HIDDEN}>`)
    } finally {
      delete process.env.KEYSTORE_KEYS
    }
  })

  it('has string values at any depth hidden, and a short field that was asked for', () => {
    key('prod/madeup-deep.local', JSON.stringify({ short: 'ab-45678', other: 'cd-45678', list: [{ deep: SECRET }] }, null, 2))
    const code = `console.log(process.env.T, 'cd-45678', '${SECRET}')`
    expect(run(['--key', 'madeup-deep.short=T'], ...node(code)).stdout).toBe(`${HIDDEN} cd-45678 ${HIDDEN}\n`)
  })

  it('is taken from .local when both are there', () => {
    key('prod/madeup-two.json', ACCESS)
    key('prod/madeup-two.local', 'madeup-value-0123')
    expect(run(['--key', 'madeup-two=T'], ...node('console.log(process.env.T.length)')).stdout).toBe('17\n')
  })

  it('that is only in dev is named and not taken, also when a field is asked for', () => {
    key('dev/madeup-access.json', ACCESS)
    const there = ' in the prod folder of the keys folder, but there is one in the dev folder: --env dev takes it from there.\n'
    expect(refused('madeup-access')).toBe(`keystore: there is no madeup-access.local or madeup-access.json${there}`)
    expect(refused('madeup-access.id')).toBe(`keystore: there is no madeup-access.id.local, madeup-access.id.json, madeup-access.local or madeup-access.json${there}`)
    expect(run([...both, '--env', 'dev'], ...node('console.log(process.env.ID.length)')).stdout).toBe('20\n')
  })
})

describe('a key of several lines', () => {
  const python = "import os,sys;t=os.environ['T'];sys.stdout.reconfigure(newline='\\r\\n');print(t);[print('>', line) for line in t.splitlines()]"
  const check = (word: string) => {
    const { status, stdout } = run(['--key', `${word}=T`], 'python', '-c', python)
    expect(status).toBe(0)
    // Whole and line by line, with the line ends that Python writes on Windows.
    expect(stdout).toBe([...LINES.map(() => HIDDEN), ...LINES.map(() => `> ${HIDDEN}`), ''].join('\r\n'))
  }

  it.each(['\n', '\r\n'])('is given whole and hidden whole and by its lines, as a file with %j', (end) => {
    key('prod/madeup-lines.local', LINES.join(end) + end)
    expect(run(['--key', 'madeup-lines=T'], ...node('console.log(process.env.T.length, process.env.T)')).stdout).toBe(`${LINES.join(end).length} ${HIDDEN}\n`)
    if (end === '\n') check('madeup-lines')
  })

  it('is hidden by its lines as a string value inside a JSON key', () => {
    key('prod/madeup-inside.json', JSON.stringify({ id: ID, private: `${LINES.join('\n')}\n` }))
    check('madeup-inside.private')
  })

  it('of 28 lines lets 5 MB of random bytes through the same', () => {
    key('prod/madeup-long.local', Array.from({ length: 28 }, (_, i) => `madeup-${i}-${'0123456789'.repeat(5)}`).join('\n'))
    const bytes = randomBytes(5 * 1024 * 1024)
    writeFileSync(join(dir, 'bytes'), bytes)
    const answer = run(['--key', 'madeup-long=T'], ...node("require('node:fs').createReadStream(process.argv[1]).pipe(process.stdout)", join(dir, 'bytes')))
    expect(answer.status).toBe(0)
    expect(answer.bytes.equals(bytes)).toBe(true)
  })
})

describe('a dot', () => {
  const length = node('console.log(process.env.T.length)')

  it('belongs to the name of a key before it leads to a field', () => {
    key('prod/madeup.json', JSON.stringify({ dotted: ID, 'dotted.more': SECRET }))
    expect(run(['--key', 'madeup.dotted=T'], ...length).stdout).toBe('20\n')
    expect(run(['--key', 'madeup.dotted.more=T'], ...length).stdout).toBe('24\n')
    key('prod/madeup.dotted.local', JSON.stringify({ more: 'madeup-value-0123' }))
    expect(run(['--key', 'madeup.dotted=T'], ...length).stdout).toBe('28\n')
    expect(run(['--key', 'madeup.dotted.more=T'], ...length).stdout).toBe('17\n')
  })

  it.each([
    ['a plain key', 'madeup-value-0123'],
    ['a JSON key without that field', ACCESS],
    ['a JSON key with a number there', '{"bar":1234567890123,"bar.more":1234567890123}'],
  ])('in the name of a key that is only in the other folder is said so when its first part is %s', (_, text) => {
    const pairs: [string, string, string[]][] = [
      ['prod', 'dev', []],
      ['dev', 'prod', ['--env', 'dev']],
    ]
    for (const [asked, there, options] of pairs) {
      for (const env of ['prod', 'dev']) rmSync(join(dir, 'keys', env, 'foo.bar.json'), { force: true })
      key(`${asked}/foo.local`, text)
      key(`${there}/foo.bar.json`, JSON.stringify({ more: SECRET }))
      const say = `in the ${asked} folder of the keys folder, but there is one in the ${there} folder: --env ${there} takes it from there.\n`
      expect(refused('foo.bar', ...options)).toBe(`keystore: there is no foo.bar.local or foo.bar.json ${say}`)
      expect(refused('foo.bar.more', ...options)).toBe(`keystore: there is no foo.bar.more.local, foo.bar.more.json, foo.bar.local or foo.bar.json ${say}`)
      expect(run(['--key', 'foo.bar.more=T', '--env', there], ...length).stdout).toBe('24\n')
    }
  })

  it('leads to a field that is there, also when a key with the whole name is in dev', () => {
    key('prod/foo.json', JSON.stringify({ bar: ID }))
    key('dev/foo.bar.local', 'madeup-value-0123')
    expect(run(['--key', 'foo.bar=T'], ...length).stdout).toBe('20\n')
    // The same key in both folders is not one that is only in dev.
    key('dev/foo.json', JSON.stringify({ nowhere: ID }))
    expect(refused('foo.nowhere')).toBe('keystore: foo.json has no field nowhere.\n')
  })

  it.each([
    ['is not there', 'madeup-odd.nowhere', 'madeup-odd.json has no field nowhere.'],
    ['is only what every object has', 'madeup-odd.constructor', 'madeup-odd.json has no field constructor.'],
    ['is a number', 'madeup-odd.number', 'the field number of madeup-odd.json is not a string.'],
    ['has 7 characters', 'madeup-odd.seven', 'the value in madeup-odd.json is shorter than 8 characters, too short to be hidden in the output.'],
    ['is asked of a plain key', 'madeup-plain.field', 'madeup-plain.local is no JSON object, so it has no field field.'],
    ['is asked of a JSON list', 'madeup-list.0', 'madeup-list.json is no JSON object, so it has no field 0.'],
  ])('starts nothing for a field that %s', (_, word, say) => {
    key('prod/madeup-odd.json', JSON.stringify({ id: ID, number: 1234567890123, seven: ' 1234567 ' }))
    key('prod/madeup-plain.local', '{madeup-value-0123')
    key('prod/madeup-list.json', JSON.stringify([ID]))
    expect(refused(word)).toBe(`keystore: ${say}\n`)
  })
})

it('the help and the README name the endings, the field and the hidden forms', () => {
  const { stdout } = spawnSync(process.execPath, ['run/keystore.mjs'], { encoding: 'utf8' })
  for (const text of [stdout, readFileSync('run/README.md', 'utf8')])
    for (const word of ['<name>.json', '--key <name>.<field>=<VARIABLE>', 'percent-encoded', 'as a JSON string writes it', 'base64', '<anything>:<value>', '12 characters'])
      expect(text).toContain(word)
})
