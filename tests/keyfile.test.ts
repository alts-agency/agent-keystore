import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fingerprint } from '../worker/core'
import type { TryKey } from '../computer/checks'
import { keySaves, type Call } from '../computer/keyfile'

const cloudflare = vi.hoisted(() => ({ putSecret: vi.fn() }))
vi.mock('../computer/cloudflare', async (original) => ({ ...(await original<typeof import('../computer/cloudflare')>()), needWorker: async () => {}, ...cloudflare }))

// How the Node part writes a key's file, beside a stand-in for the Worker and with steps of the disk that fail. The same against the
// real Worker is in owncomputer.test.ts. Every name and value is made up.
const failing = vi.hoisted(() => ({ step: '', before: undefined as (() => void) | undefined }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const step = (name: 'link' | 'rename' | 'open' | 'mkdir') =>
    (async (...args: unknown[]) => {
      if (failing.step === name) throw Object.assign(new Error(`EIO: ${VALUE}`), { code: 'EIO' })
      if (name === 'link' || name === 'rename') failing.before?.()
      return (real[name] as (...all: unknown[]) => unknown)(...args)
    }) as never
  return { ...real, link: step('link'), rename: step('rename'), open: step('open'), mkdir: step('mkdir') }
})

const VALUE = 'madeup-value-0123456789'
const OLD = 'madeup-older-0123456789'
const NOT_WRITTEN = 'Keystore could not write prod/resend.local, perhaps because its folder is read-only or the disk is full, so nothing was saved.'
const THERE = 'The keys folder already has a prod/resend.local that Keystore does not know: it stays until you move it away, so nothing was saved.'

let folder: string
let file: string
let ask: { state: string; app: string; key: string; env: string; where: string; provider?: string; result?: unknown; error?: string }
let keys: unknown[]
const calls: string[] = []
const worker: Call = async (method, path, body: any) => {
  calls.push(`${method} ${path} ${JSON.stringify(body)}`)
  if (path === '/api/keys') return { status: 200, body: { keys } }
  if (path.endsWith('/progress')) ask.state = 'saving'
  else if (path.endsWith('/result')) Object.assign(ask, { state: body.state, result: body.result, error: body.error })
  return { status: 200, body: ask }
}
const listed = async (value: string, over = {}) => ({
  key: 'resend', app: 'newsletter', appName: 'Newsletter', places: [{ where_at: file, machine: 'this computer', fingerprint: await fingerprint(value) }], ...over,
})

beforeEach(() => {
  folder = join(mkdtempSync(join(tmpdir(), 'keystore-keyfile-')), 'keys')
  file = join(folder, 'prod', 'resend.local')
  vi.stubEnv('KEYSTORE_KEYS', folder)
  ask = { state: 'waiting', app: 'newsletter', key: 'resend', env: 'prod', where: 'file' }
  keys = []
  calls.length = 0
})
afterEach(() => {
  Object.assign(failing, { step: '', before: undefined })
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  expect(calls.join('\n')).not.toMatch(/madeup-(value|older)/)
  rmSync(join(folder, '..'), { recursive: true, force: true, maxRetries: 10 })
})

describe('a step of the disk that fails', () => {
  it.each(['mkdir', 'open', 'link'])('leaves no file of a new key: %s', async (step) => {
    failing.step = step
    expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: false, error: NOT_WRITTEN })
    expect(ask).toMatchObject({ state: 'failed', error: NOT_WRITTEN })
    expect(existsSync(join(folder, 'prod')) ? readdirSync(join(folder, 'prod')) : []).toEqual([])
  })

  it.each(['open', 'rename'])('leaves the old file whole: %s', async (step) => {
    mkdirSync(join(folder, 'prod'), { recursive: true })
    writeFileSync(file, OLD)
    keys = [await listed(OLD)]
    failing.step = step
    expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: false, error: NOT_WRITTEN })
    expect(ask.state).toBe('failed')
    expect(readdirSync(join(folder, 'prod'))).toEqual(['resend.local'])
    expect(readFileSync(file, 'utf8')).toBe(OLD)
    failing.step = ''
    expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toBe(VALUE)
  })
})

describe('a file whose report was lost, after a restart', () => {
  const NOT_NOTED = "The key is in its file, but Keystore's list did not take it down: save it again."
  const deaf: Call = async (method, path, body) => (path.endsWith('/result') ? { status: 0, body: null } : worker(method, path, body))
  const notes = () => join(folder, '..', 'notes', 'unnoted.json')
  /** A new one each time, as after a start. */
  const save = (call: Call, value: string) => keySaves(call, notes()).save('abc', value)
  const text = () => readFileSync(file, 'utf8')
  beforeEach(async () => {
    mkdirSync(join(folder, 'prod'), { recursive: true })
    writeFileSync(file, OLD)
    keys = [await listed(OLD)]
    expect(await save(deaf, VALUE)).toEqual({ ok: false, error: NOT_NOTED })
    expect(text()).toBe(VALUE)
    expect(readFileSync(notes(), 'utf8')).not.toMatch(/madeup-/)
  })

  it('is still its own, and is no more once the list has it', async () => {
    expect(await save(worker, OLD)).toEqual({ ok: true })
    expect(readFileSync(notes(), 'utf8')).toBe('{}')
    writeFileSync(file, VALUE)
    expect(await save(worker, OLD)).toEqual({ ok: false, error: THERE })
  })

  it('is still its own when the next save breaks off, or is lost too', async () => {
    failing.step = 'open'
    expect(await save(worker, OLD)).toEqual({ ok: false, error: NOT_WRITTEN })
    failing.step = ''
    expect(await save(deaf, 'madeup-value-the-third')).toEqual({ ok: false, error: NOT_NOTED })
    expect(await save(worker, VALUE)).toEqual({ ok: true })
    expect(text()).toBe(VALUE)
  })

  it('is not its own when it was changed by hand, or for another project', async () => {
    writeFileSync(file, 'written-by-hand-1')
    expect(await save(worker, OLD)).toEqual({ ok: false, error: THERE })
    writeFileSync(file, VALUE)
    keys = []
    ask.app = 'shop'
    expect(await save(worker, OLD)).toEqual({ ok: false, error: THERE })
  })

  it('stands in no way when the note cannot be read', async () => {
    writeFileSync(notes(), '{"broken')
    expect(await save(worker, OLD)).toEqual({ ok: false, error: THERE })
    writeFileSync(file, OLD)
    expect(await save(worker, VALUE)).toEqual({ ok: true })
  })
})

describe('the try at the provider', () => {
  const trial = vi.fn<TryKey>()
  const save = (call = worker) => keySaves(call, undefined, trial).save('abc', VALUE)
  beforeEach(() => {
    ask.provider = 'resend'
    trial.mockReset().mockResolvedValue('works')
  })

  it('comes before the file, and its verdict goes with the report', async () => {
    trial.mockImplementation(async (...given) => {
      expect(given).toEqual(['resend', VALUE])
      expect(calls.at(-1)).toBe('POST /api/agent/requests/abc/progress {"done":0,"steps":["Testing","Saving"]}')
      expect(existsSync(folder)).toBe(false)
      return 'refused'
    })
    expect(await save()).toEqual({ ok: true })
    expect(trial).toHaveBeenCalledTimes(1)
    expect(calls.slice(-2)).toEqual([expect.stringContaining('/progress {"done":1,"steps":["Testing","Saving"]}'), expect.stringContaining('/result')])
    expect(ask).toMatchObject({ state: 'saved', result: { tested: 'refused' } })
    expect(readFileSync(file, 'utf8')).toBe(VALUE)
  })

  it('is not made for a save that is refused, or for another provider', async () => {
    ask.provider = 'acme'
    expect(await save()).toEqual({ ok: true })
    ask.provider = 'resend'
    writeFileSync(file, 'written-by-hand-1')
    expect(await save()).toEqual({ ok: false, error: THERE })
    keys = [await listed(OLD, { app: 'shop', appName: 'Shop' })]
    expect((await save()).ok).toBe(false)
    keys = []
    vi.stubEnv('KEYSTORE_KEYS', join(folder, 'a'.repeat(200)))
    expect((await save()).ok).toBe(false)
    expect(trial).not.toHaveBeenCalled()
  })

  it('writes nothing over a file that appears meanwhile', async () => {
    mkdirSync(join(folder, 'prod'), { recursive: true })
    trial.mockImplementation(async () => (writeFileSync(file, 'written-by-hand-1'), 'works'))
    expect(await save()).toEqual({ ok: false, error: THERE })
    expect(readdirSync(join(folder, 'prod'))).toEqual(['resend.local'])
    expect(readFileSync(file, 'utf8')).toBe('written-by-hand-1')
  })

  it('writes nothing for an ask that ended meanwhile, or when the list is gone', async () => {
    for (const [status, body, error] of [[400, { error: 'that request is already cancelled' }, 'that request is already cancelled'], [0, null, "Keystore's list did not answer, so nothing was saved."]] as const) {
      expect(await save(async (method, path, sent: any) => (sent?.done === 1 ? { status, body } : worker(method, path, sent)))).toEqual({ ok: false, error })
    }
    expect(existsSync(folder)).toBe(false)
  })
})

describe('a push', () => {
  const FIELDS = { env: 'prod', account: 'acc1', worker: 'newsletter', name: 'RESEND_API_KEY' }
  const place = async () => ({ kind: 'file', where_at: file, machine: 'this computer', env: 'prod', fingerprint: await fingerprint(VALUE) })
  beforeEach(async () => {
    mkdirSync(join(folder, 'prod'), { recursive: true })
    writeFileSync(file, `${VALUE}\n`)
    keys = [await listed(VALUE, { id: 'sec_1', places: [await place()] })]
    cloudflare.putSecret.mockReset()
  })

  it('has 60 seconds from its turn on, not from the call', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const node = keySaves(worker)
    const saving = node.save('abc', VALUE)
    const pushing = node.push('sec_1', FIELDS)
    await Promise.resolve()
    expect(timeout).not.toHaveBeenCalled()
    expect(await saving).toEqual({ ok: true })
    await pushing
    expect(timeout.mock.calls).toEqual([[60_000]])
    // What `run/` would hand over: without the end of the line.
    expect(cloudflare.putSecret).toHaveBeenCalledWith({ account: 'acc1', worker: 'newsletter', name: 'RESEND_API_KEY' }, VALUE, false, timeout.mock.results[0]!.value)
  })

  it('has no words of an error that it does not know, and lets the next one through', async () => {
    cloudflare.putSecret.mockRejectedValueOnce(new Error(VALUE))
    const node = keySaves(worker)
    expect(await node.push('sec_1', FIELDS)).toEqual({ ok: false, error: 'Something failed in Keystore. Nothing was pushed.' })
    await node.push('sec_1', FIELDS)
    expect(cloudflare.putSecret).toHaveBeenCalledTimes(2)
  })

  it.runIf(process.platform !== 'win32')('follows no link', async () => {
    writeFileSync(join(folder, 'elsewhere'), VALUE)
    rmSync(file)
    symlinkSync(join(folder, 'elsewhere'), file)
    expect(await keySaves(worker).push('sec_1', FIELDS)).toMatchObject({ ok: false, error: expect.stringContaining('changed by hand') })
    expect(cloudflare.putSecret).not.toHaveBeenCalled()
  })
})

it('never replaces a file that appears while it writes', async () => {
  failing.before = () => writeFileSync(file, 'written-by-hand-1')
  expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: false, error: THERE })
  expect(readFileSync(file, 'utf8')).toBe('written-by-hand-1')
  expect(readdirSync(join(folder, 'prod'))).toEqual(['resend.local'])
})

it.runIf(process.platform !== 'win32')('takes a link at that name for a file that is not its own', async () => {
  mkdirSync(join(folder, 'prod'), { recursive: true })
  const elsewhere = join(folder, 'elsewhere')
  writeFileSync(elsewhere, OLD)
  symlinkSync(elsewhere, file)
  keys = [await listed(OLD)]
  expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: false, error: THERE })
  expect(readFileSync(elsewhere, 'utf8')).toBe(OLD)
})

it('knows a path in any case of letters on Windows, and only there and on a Mac', async () => {
  keys = [await listed(OLD, { key: 'Resend', app: 'shop', appName: 'Shop', places: [{ where_at: file.toUpperCase(), machine: 'this computer', fingerprint: null }] })]
  const taken = { ok: false, error: 'Shop already has a key of this name: your agent can ask under another name, so nothing was saved.' }
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  expect(await keySaves(worker).save('abc', VALUE)).toEqual(taken)
  expect(existsSync(folder)).toBe(false)
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }))
  expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: true })
})

it('refuses a folder whose path the list would cut', async () => {
  vi.stubEnv('KEYSTORE_KEYS', join(folder, 'a'.repeat(200)))
  expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: false, error: 'The path of the keys folder is too long, so nothing was saved.' })
  expect(existsSync(folder)).toBe(false)
})

it('says whole sentences also of the longest names, as the list keeps 200 characters', async () => {
  ask.key = 'k'.repeat(63)
  file = join(folder, 'prod', `${ask.key}.local`)
  mkdirSync(join(folder, 'prod'), { recursive: true })
  writeFileSync(file, 'written-by-hand-1')
  const said = [await keySaves(worker).save('abc', VALUE)]
  rmSync(file)
  failing.step = 'open'
  said.push(await keySaves(worker).save('abc', VALUE))
  keys = [await listed(OLD, { app: 'shop', appName: 'S'.repeat(60) })]
  said.push(await keySaves(worker).save('abc', VALUE))
  for (const one of said) {
    expect(one).toEqual({ ok: false, error: expect.stringMatching(/so nothing was saved\.$/) })
    expect((one as { error: string }).error.length).toBeLessThanOrEqual(200)
  }
})

it('says so when the list does not answer, writes nothing, and still ends the ask', async () => {
  const error = "Keystore's list did not answer, so nothing was saved."
  const without = (end: string): Call => async (method, path, body) => (path.endsWith(end) ? (await worker(method, path, body), { status: 0, body: null }) : worker(method, path, body))
  for (const end of ['/progress', '/api/keys']) {
    expect(await keySaves(without(end)).save('abc', VALUE), end).toEqual({ ok: false, error })
    expect(ask, end).toMatchObject({ state: 'failed', error })
  }
  expect(await keySaves(async () => ({ status: 0, body: null })).save('abc', VALUE)).toEqual({ ok: false, error })
  expect(existsSync(folder)).toBe(false)
})

it('believes the ask when only the answer to a report was lost', async () => {
  const deaf: Call = async (method, path, body) => {
    const answer = await worker(method, path, body)
    return path.endsWith('/result') ? { status: 0, body: null } : answer
  }
  expect(await keySaves(deaf).save('abc', VALUE)).toEqual({ ok: true })
  expect(ask.state).toBe('saved')
})

it('takes away what a stopped save left, and nothing else', async () => {
  mkdirSync(join(folder, 'prod'), { recursive: true })
  for (const name of ['.resend.local.keystore-part', 'resend.local', '.other.local.part']) writeFileSync(join(folder, 'prod', name), OLD)
  await keySaves(async () => ({ status: 200, body: { requests: [], groups: [] } })).recover()
  expect(readdirSync(join(folder, 'prod')).sort()).toEqual(['.other.local.part', 'resend.local'])
})

it.runIf(process.platform === 'linux')('makes the file and its folders readable by this user alone, also over a file that was open to others', async () => {
  const before = process.umask(0)
  try {
    expect(await keySaves(worker).save('abc', VALUE)).toEqual({ ok: true })
  } finally {
    process.umask(before)
  }
  expect([folder, join(folder, 'prod'), file].map((path) => (statSync(path).mode & 0o777).toString(8))).toEqual(['700', '700', '600'])
})
