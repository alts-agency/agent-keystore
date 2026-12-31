// The Node part of a computer's own Keystore that takes the save of an ask: the pasted value goes from the call into the key's
// file and nowhere else, but for one try at its own provider before that (checks.ts). The Worker cannot write files, and is told only
// what it keeps: length, fingerprint, place and what the provider said. It also tells the Worker which key files were deleted by hand.
// A push reads such a file here, and hands its value to cloudflare.ts alone.
import type { IncomingMessage } from 'node:http'
import { request } from 'node:http'
import { link, lstat, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { THIS_COMPUTER } from '../shared/own'
import { BadRequest, cleanName, cleanValue, fingerprint, VALUE_LIMIT } from '../worker/core'
import { hasCheck, tryKey, type TryKey, type Verdict } from './checks'
import { needWorker, NotPushed, putSecret } from './cloudflare'

/** One call to the Worker. Status 0: it did not answer, so nobody knows whether it did what was asked. */
export type Call = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<{ status: number; body: any }>
export type Saved = { ok: true } | { ok: false; error: string }
export type Pushed = { ok: true } | NotPushed['answer']

/** What `run/` refuses to use. */
const SHORTEST = 8
/** The Worker cuts a longer path, and then the list would name another file. */
const PATH_MAX = 200
const BODY_MAX = 100_000
const CALL_MS = 8_000
/** The pauses before each try of a report. */
const TRIES = [0, 300, 1000]
/** For all of a push, but the report that the list takes. The console gives a save 120 seconds, and one can wait behind it. */
const PUSH_MS = 60_000
/** Among the ids of the asks that are being saved; no id has a slash. */
const PUSH = '/push'
/** A file that is being written. `run/` takes no name with this end for a key. */
const PART = '.keystore-part'

const TOO_LONG = 'That is over 5 KB, too long for a key. Copy only the key.'
const NO_LIST = "Keystore's list did not answer, so nothing was saved."
const NOT_NOTED = "The key is in its file, but Keystore's list did not take it down: save it again."
const STOPPED = 'Keystore was stopped while it saved this key: save it again.'
const LONG_PATH = 'The path of the keys folder is too long, so nothing was saved.'
const BUSY = 'This key is already being saved.'
const PUSHING = 'A key is being pushed right now. Try again in a minute.'
const FILE_GONE = 'The file of this key is gone.'
const BY_HAND = 'The file of this key was changed by hand, so Keystore does not know what is in it. Nothing was pushed.'
const ELSEWHERE = 'The file of this key is in another keys folder. Nothing was pushed.'
const NO_LIST_TO_PUSH = "Keystore's list did not answer. Nothing was pushed."
const NOT_LISTED = "The Worker has the key, but Keystore's list did not take it down. Push it again."
const takenBy = (project: string) => `${project} already has a key of this name: your agent can ask under another name, so nothing was saved.`
const isThere = (file: string) => `The keys folder already has a ${file} that Keystore does not know: it stays until you move it away, so nothing was saved.`
const notWritten = (file: string) => `Keystore could not write ${file}, perhaps because its folder is read-only or the disk is full, so nothing was saved.`

/** A sentence for the card. Any other error is not for showing. */
class Refused extends Error {}

/** Calls the Worker through this computer's own Keystore at `port`. */
export const callAt =
  (port: number, headers: Record<string, string> = {}): Call =>
  (method, path, body) =>
    new Promise((done) => {
      const none = () => done({ status: 0, body: null })
      const sent = request(
        { host: '127.0.0.1', port, path, method, agent: false, signal: AbortSignal.timeout(CALL_MS), headers: { 'content-type': 'application/json', ...headers } },
        (res) => {
          let text = ''
          res.setEncoding('utf8').on('data', (part) => (text += part)).on('error', none)
          res.on('end', () => {
            try {
              done({ status: res.statusCode!, body: JSON.parse(text) })
            } catch {
              none()
            }
          })
        },
      )
      sent.on('error', none)
      sent.end(body === undefined ? undefined : JSON.stringify(body))
    })

/** The fields of a call's body, or none. The words of a JSON error quote the text, so they go no further. */
export async function fieldsIn(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) if ((size += part.length) <= BODY_MAX) parts.push(part)
  // Too long for a key in any spelling: `cleaned` says so.
  if (size > BODY_MAX) return { value: 'x'.repeat(VALUE_LIMIT + 1) }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8')) ?? {}
  } catch {
    return {}
  }
}

function cleaned(value: unknown): string {
  if (typeof value === 'string' && Buffer.byteLength(value.replace(/\r\n/g, '\n').trim()) > VALUE_LIMIT) throw new Refused(TOO_LONG)
  const text = cleanValue(value)
  if (text.length < SHORTEST) throw new Refused('That is too short to be a key. Copy the whole key.')
  return text
}

/** Where `run/` looks. */
export const keysFolder = () => resolve(process.env.KEYSTORE_KEYS || join(homedir(), 'keys'))

/** Windows and a Mac open the same file under any case of letters. */
const samePath = (a: string, b: string) => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase())

/** The text of the file there; null when there is none, and undefined for what is no readable file. */
async function textAt(path: string): Promise<string | null | undefined> {
  try {
    // A link is not followed: the file it leads to is not ours.
    if (!(await lstat(path)).isFile()) return undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return readFile(path, 'utf8').catch(() => undefined)
}

/** The fingerprint of the file there; null when there is none, and '' for what is no readable file. */
async function printOf(path: string): Promise<string | null> {
  const text = await textAt(path)
  return typeof text === 'string' ? fingerprint(text) : text === null ? null : ''
}

/** Whether a file there is replaced; refused when it is none of `own`, the fingerprints of a file that may be. */
async function mayWrite(path: string, name: string, own: string[]): Promise<boolean> {
  const print = await printOf(path).catch(() => {
    throw new Refused(notWritten(name))
  })
  if (print !== null && !own.includes(print)) throw new Refused(isThere(name))
  return print !== null
}

/**
 * The file is whole or not there: written beside its goal, it takes the name in one step. What stands there is looked at again
 * right before that step, and a new file never replaces one that appeared meanwhile.
 * `note` runs before both: once it is there, the file is known as Keystore's own, whatever stops it next.
 */
async function write(path: string, name: string, value: string, own: string[], note: () => Promise<void>): Promise<void> {
  const part = join(dirname(path), `.${name.slice(name.indexOf('/') + 1)}${PART}`)
  try {
    await mayWrite(path, name, own)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await rm(part, { force: true })
    const file = await open(part, 'wx', 0o600)
    try {
      await file.writeFile(value)
      // Else a power cut could leave the name with an empty file.
      await file.sync()
    } finally {
      await file.close()
    }
    await note()
    if (await mayWrite(path, name, own)) await rename(part, path)
    else await link(part, path)
  } catch (error) {
    if (error instanceof Refused) throw error
    throw new Refused((error as NodeJS.ErrnoException).code === 'EEXIST' && (await printOf(path).catch(() => null)) !== null ? isThere(name) : notWritten(name))
  } finally {
    await rm(part, { force: true }).catch(() => {})
  }
}

interface Unnoted {
  app: string
  key: string
  /** Of each value the file may hold: a save may have been stopped before or after it took the name. */
  prints: string[]
}

/**
 * The files whose save the list may not have taken down, by path: whose they are and the fingerprints, never a value. Kept in
 * the file `at`, as Keystore may be stopped before the report gets through, and would then take its own file for another's.
 */
function unnotedFiles(at?: string) {
  let files: Map<string, Unnoted> | undefined
  const read = async () =>
    (files ??= new Map(at ? await readFile(at, 'utf8').then((text) => Object.entries(JSON.parse(text) as Record<string, Unnoted>)).catch(() => []) : []))
  return {
    get: async (path: string) => (await read()).get(path),
    async set(path: string, one: Unnoted | undefined): Promise<void> {
      const all = await read()
      if (one) all.set(path, one)
      else all.delete(path)
      if (!at) return
      await mkdir(dirname(at), { recursive: true })
      await writeFile(`${at}.part`, JSON.stringify(Object.fromEntries(all)))
      await rename(`${at}.part`, at)
    },
  }
}

/** What a stopped save left: it holds a value. */
async function sweep(): Promise<void> {
  for (const env of ['prod', 'dev']) {
    const folder = join(keysFolder(), env)
    for (const name of await readdir(folder).catch(() => [])) {
      if (name.startsWith('.') && name.endsWith(`.local${PART}`)) await rm(join(folder, name), { force: true }).catch(() => {})
    }
  }
}

interface FilePlace {
  kind: string
  where_at: string
  machine: string
  env: string
}

/**
 * Whether the file of a place was deleted: it is not there while its keys folder, two levels above it, is. A folder that is
 * away too may be on a drive that is, and any other trouble says nothing. A path that no save here writes is not judged.
 */
async function isGone({ kind, machine, where_at }: FilePlace): Promise<boolean> {
  if (kind !== 'file' || machine !== THIS_COMPUTER || !isAbsolute(where_at) || !/[\\/](prod|dev)[\\/][^\\/]+\.local$/.test(where_at)) return false
  const missing = await lstat(where_at).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT')
  return missing && (await stat(dirname(dirname(where_at))).then((folder) => folder.isDirectory(), () => false))
}

async function goneOf(places: FilePlace[]): Promise<FilePlace[]> {
  const gone = await Promise.all(places.map(isGone))
  return places.filter((_, i) => gone[i])
}

interface ListedKey {
  id: string
  key: string
  app: string
  appName: string
  places: (FilePlace & { fingerprint: string | null; elsewhere?: boolean })[]
}

/** `notes`: where it keeps what the list does not know yet; without it, only while it runs. `trial` asks the provider. */
export function keySaves(call: Call, notes?: string, trial: TryKey = tryKey, pushMs = PUSH_MS) {
  /** The saves and the push that wait or run. */
  const running = new Set<string>()
  const unnoted = unnotedFiles(notes)
  /** One save after the other: two asks can mean the same file. What takes a deleted file off the list waits here too, and so does a push. */
  let last: Promise<unknown> = Promise.resolve()

  /** Tells the Worker how a save ended. An answer can be lost after the report was taken, so the ask is read as well. */
  async function report(id: string, body: { state: 'saved' | 'failed'; error?: string; result?: { fingerprint: string } & Record<string, unknown>; places?: unknown[] }): Promise<boolean> {
    const ask = `/api/agent/requests/${id}`
    for (const pause of TRIES) {
      await new Promise((done) => setTimeout(done, pause))
      if ((await call('POST', `${ask}/result`, body)).status === 200) return true
      const now = await call('GET', ask)
      if (now.status === 200 && now.body.state === body.state && (body.state === 'failed' || now.body.result?.fingerprint === body.result!.fingerprint)) return true
    }
    return false
  }

  const progress = (id: string, done: number, steps: string[]) => call('POST', `/api/agent/requests/${id}/progress`, { done, steps })

  async function saveNow(id: string, given: unknown): Promise<Saved> {
    const value = cleaned(given)
    const path = `/api/agent/requests/${id}`
    const { status, body: ask } = await call('GET', path)
    if (status !== 200) throw new Refused(ask?.error ?? NO_LIST)
    // The claim: the Worker refuses it for an ask that was cancelled or ran out, and then nothing is written.
    const claim = await progress(id, 0, ['Saving'])
    if (claim.status === 400) throw new Refused(claim.body?.error ?? NO_LIST)
    // From here on the ask says `saving`, or may: whatever happens, it is told how it ended.
    try {
      if (claim.status !== 200) throw new Refused(NO_LIST)
      await keep(id, ask, value)
      return { ok: true }
    } catch (error) {
      const said = error instanceof Refused ? error.message : 'Something failed in Keystore: save it again.'
      await report(id, { state: 'failed', error: said })
      throw new Refused(said)
    }
  }

  async function keep(id: string, ask: { app: string; key: string; env: string; provider: string | null }, value: string): Promise<void> {
    const env = ask.env === 'prod' ? 'prod' : 'dev'
    const name = `${env}/${ask.key}.local`
    const path = join(keysFolder(), env, `${ask.key}.local`)
    if (path.length > PATH_MAX) throw new Refused(LONG_PATH)

    const list = await call('GET', '/api/keys')
    if (list.status !== 200) throw new Refused(NO_LIST)
    const isAsked = (one: { app: string; key: string }) => one.app === ask.app && one.key === ask.key
    const at = (key: ListedKey) => key.places.filter((place) => place.machine === THIS_COMPUTER && samePath(place.where_at, path))
    const keys = (list.body.keys as ListedKey[]).filter((key) => at(key).length)
    // Whose path it is comes first, also when its file is gone: one file cannot be two keys.
    const other = keys.find((key) => !isAsked(key))
    if (other) throw new Refused(takenBy(other.appName))
    const left = await unnoted.get(path)
    const mine = left && isAsked(left) ? left.prints : []
    const own = [...keys.flatMap(at).map((place) => place.fingerprint), ...mine].filter((print) => !!print) as string[]

    await mayWrite(path, name, own)

    // Before the file is written, never between the file and its report: a stop there leaves a file that the list does not know.
    let tested: Verdict = 'no test'
    if (hasCheck(ask.provider, value)) {
      const steps = ['Testing', 'Saving']
      await progress(id, 0, steps)
      tested = await trial(ask.provider, value)
      // The try takes seconds: the ask is claimed again, as it may have ended meanwhile.
      const claim = await progress(id, 1, steps)
      if (claim.status !== 200) throw new Refused((claim.status === 400 && claim.body?.error) || NO_LIST)
    }

    const print = await fingerprint(value)
    try {
      await write(path, name, value, own, () => unnoted.set(path, { app: ask.app, key: ask.key, prints: [...new Set([...mine, print])] }))
    } catch (error) {
      await unnoted.set(path, left).catch(() => {})
      throw error
    }
    const noted = await report(id, {
      state: 'saved',
      result: { length: value.length, fingerprint: print, tested },
      places: [{ kind: 'file', where_at: path, machine: THIS_COMPUTER, env, fingerprint: print }],
    })
    if (!noted) throw new Refused(NOT_NOTED)
    // The list has it. A note that stays names only a value that was this key's.
    await unnoted.set(path, undefined).catch(() => {})
  }

  /** The value to push, of the very text whose fingerprint the list has, with that fingerprint. */
  async function valueOf(id: string, env: string): Promise<{ value: string; print: string }> {
    const { status, body } = await call('GET', '/api/keys')
    if (status !== 200) throw new Refused(NO_LIST_TO_PUSH)
    const key = (body.keys as ListedKey[]).find((one) => one.id === id)
    const files = key?.places.filter((place) => place.kind === 'file' && place.machine === THIS_COMPUTER && place.env === env) ?? []
    const here = files.find((place) => !place.elsewhere)
    if (!key || !here) throw new Refused(files.length ? ELSEWHERE : FILE_GONE)
    const path = join(keysFolder(), env, `${key.key}.local`)
    const text = await textAt(path)
    if (text === null) throw new Refused(FILE_GONE)
    if (text === undefined) throw new Refused(BY_HAND)
    const print = await fingerprint(text)
    if (print === here.fingerprint) return { value: text.trim(), print }
    const left = await unnoted.get(path)
    throw new Refused(left?.app === key.app && left.key === key.key && left.prints.includes(print) ? NOT_NOTED : BY_HAND)
  }

  async function pushNow(id: string, { env, account, worker, name: given, replace }: Record<string, unknown>): Promise<void> {
    const signal = AbortSignal.timeout(pushMs)
    if (env !== 'prod' && env !== 'dev') throw new BadRequest('an environment is dev or prod')
    const target = { account: String(account), worker: String(worker), name: cleanName(given) }
    await needWorker(target, signal)
    const { value, print } = await valueOf(id, env)
    await putSecret(target, value, replace === true, signal)
    // Once only: a second report would be a second line in History. It may end after the limit, by the few seconds a call has.
    if ((await call('POST', `/api/keys/${id}/pushed`, { env, ...target, fingerprint: print })).status !== 201) throw new NotPushed({ ok: false, error: NOT_LISTED, unsure: true })
  }

  /**
   * One step in the queue of saves. The order carries the places as they are now, maybe of a save that ended since the first look,
   * so its files are looked at again. It is always ended, also with nothing gone.
   */
  async function takeOff(id: string): Promise<void> {
    const made = await call('POST', `/api/keys/${id}/delete`, {})
    if (made.status !== 200 && made.status !== 201) return
    const order = `/api/agent/deletes/${made.body.id}`
    const { status, body } = await call('GET', order)
    const gone = status === 200 ? await goneOf(body.places) : []
    await call('POST', `${order}/result`, { gone: gone.map(({ where_at, env }) => ({ where_at, env })) })
  }

  return {
    /** Takes the files deleted by hand off the list. Never throws, and never waits for a save: the next call looks again. */
    async dropDeleted(): Promise<void> {
      try {
        const { status, body } = await call('GET', '/api/keys')
        if (status !== 200) return
        const keys = body.keys as ListedKey[]
        const gone = await Promise.all(keys.map(async (key) => (await goneOf(key.places)).length > 0))
        const ids = keys.filter((_, i) => gone[i]).map((key) => key.id)
        if (!ids.length || running.size) return
        const mine = last.then(async () => {
          for (const id of ids) await takeOff(id)
        })
        last = mine.catch(() => {})
        await mine
      } catch {
        // The list is answered as it is.
      }
    },
    /**
     * At a start no save can be running: what an earlier one left is ended, and its ask can be saved again. Only at a start can the
     * keys folder be another one: a replace with a place that no save reaches now is over, or it would stand in the way of a new one.
     */
    async recover(): Promise<void> {
      await sweep()
      for (const pause of TRIES) {
        await new Promise((done) => setTimeout(done, pause))
        const { status, body } = await call('GET', '/api/requests')
        if (status !== 200) continue
        const hung = (body.requests as { id: string; state: string; where: string }[]).filter((ask) => ask.where === 'file' && ask.state === 'saving')
        for (const { id } of hung) await report(id, { state: 'failed', error: STOPPED })
        for (const { id, places } of body.groups as { id: string; places: { env: string; elsewhere: boolean }[] }[]) {
          const open = (body.requests as { group_id: string | null; env: string; state: string; superseded: boolean }[]).filter(
            (row) => row.group_id === id && !row.superseded && ['waiting', 'saving', 'failed'].includes(row.state),
          )
          const reached = (env: string) => places.some((place) => !place.elsewhere && place.env === env.toLowerCase())
          if (open.some((row) => !reached(row.env))) await call('POST', `/api/requests/groups/${id}/cancel`)
        }
        return
      }
    },
    /**
     * Puts the key's file into a Worker. It waits its turn with the saves, as a save could change the file between the read and the
     * report; a second push is refused, or a save could wait behind many. Never throws, like `save`.
     */
    async push(id: string, fields: Record<string, unknown>): Promise<Pushed> {
      if (running.has(PUSH)) return { ok: false, error: PUSHING }
      running.add(PUSH)
      const mine = last.then(() => pushNow(id, fields))
      last = mine.catch(() => {})
      try {
        await mine
        return { ok: true }
      } catch (error) {
        if (error instanceof NotPushed) return error.answer
        return { ok: false, error: error instanceof Refused || error instanceof BadRequest ? error.message : 'Something failed in Keystore. Nothing was pushed.' }
      } finally {
        running.delete(PUSH)
      }
    },
    /** Never throws, and no sentence carries the value or Node's own words. */
    async save(id: string, value: unknown): Promise<Saved> {
      if (running.has(id)) return { ok: false, error: BUSY }
      running.add(id)
      const mine = last.then(() => saveNow(id, value))
      last = mine.catch(() => {})
      try {
        return await mine
      } catch (error) {
        return { ok: false, error: error instanceof Refused || error instanceof BadRequest ? error.message : 'Something failed in Keystore: save it again.' }
      } finally {
        running.delete(id)
      }
    },
  }
}
