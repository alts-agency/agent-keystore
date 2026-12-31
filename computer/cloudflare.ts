// The Node part of a computer's own Keystore that signs in at Cloudflare and puts a key into a Worker. `wrangler` does both: the sign-in on
// Cloudflare's own page, kept in a profile of its own, apart from the user's. Its token is held here only while the names of the Workers are read.
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath, URL } from 'node:url'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const WRANGLER = at('../node_modules/wrangler/bin/wrangler.js')
/** Its own: `wrangler` reads the `.env` of the folder it runs in, and looks upwards for a config, whose account would win. */
const FOLDER = at('../.wrangler/push')

const SET = {
  CI: '1',
  WRANGLER_WRITE_LOGS: 'false',
  WRANGLER_SEND_METRICS: 'false',
  // The banner asks npm for a newer version. It takes only `true` and `false`.
  WRANGLER_HIDE_BANNER: 'true',
}
/** Another key or account than the sign-in's, and a log level that prints more. */
const TAKEN_OUT = [
  'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'CLOUDFLARE_ACCOUNT_ID',
  'CF_API_TOKEN', 'CF_API_KEY', 'CF_EMAIL', 'CF_ACCOUNT_ID', 'WRANGLER_LOG',
]

/** Windows takes a name in any case, so both lists are held against it in capitals. */
function environment(): NodeJS.ProcessEnv {
  const not = [...TAKEN_OUT, ...Object.keys(SET)]
  return { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !not.includes(name.toUpperCase()))), ...SET }
}

interface Run {
  /** Ends it from outside. */
  signal?: AbortSignal
  limitMs?: number
  /** Called with all it printed so far, each time it prints. */
  heard?: (output: string) => void
  /** Handed to its input. A key goes this way alone: arguments and variables can be read from outside. */
  input?: string
  /** The id of the account it works in. */
  account?: string
  /** It prints all it does, a token perhaps too: for a look at how it failed, never for its result. */
  debug?: boolean
}

interface Ran {
  code: number | null
  output: string
  /** `output` without its warnings. */
  stdout: string
}

/** Runs the installed `wrangler` to its end. `code` is null when it was ended. What it printed is for this Node part alone. */
export async function wrangler(args: string[], { signal, limitMs = 60_000, heard, input, account, debug }: Run = {}): Promise<Ran> {
  await mkdir(FOLDER, { recursive: true })
  const config = join(FOLDER, 'wrangler.json')
  await writeFile(config, '{}')
  if (signal?.aborted) return { code: null, output: '', stdout: '' }
  return new Promise((done, fail) => {
    let output = ''
    let stdout = ''
    let ended = false
    // `wrangler` starts a second process. Outside Windows both are a group of their own, to be ended together; Windows ends the second with the first.
    const child = spawn(process.execPath, [WRANGLER, ...args, '--config', config], {
      cwd: FOLDER, env: { ...environment(), ...(account && { CLOUDFLARE_ACCOUNT_ID: account }), ...(debug && { WRANGLER_LOG: 'debug' }) },
      detached: process.platform !== 'win32', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
    // One that ended before it read all of it says so by its code.
    child.stdin?.on('error', () => {}).end(input)
    const end = () => {
      ended = true
      try {
        if (process.platform === 'win32') child.kill()
        else process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // It has just ended by itself.
      }
    }
    const limit = setTimeout(end, limitMs)
    signal?.addEventListener('abort', end)
    // When Keystore ends, so does it.
    process.on('exit', end)
    const over = () => {
      clearTimeout(limit)
      signal?.removeEventListener('abort', end)
      process.off('exit', end)
    }
    for (const out of [child.stdout!, child.stderr!]) {
      out.setEncoding('utf8').on('data', (part) => {
        output += part
        if (out === child.stdout) stdout += part
        heard?.(output)
      })
    }
    child.on('error', (error) => (over(), fail(error)))
    // Not before both processes are gone, and the port of a sign-in with them.
    child.on('close', (code) => (over(), done({ code: ended ? null : code, output, stdout })))
  })
}

/** With the fewest rights a push works with; `wrangler` adds `offline_access`. The name comes first, as `--scopes` takes a list. */
const SIGN_IN = ['auth', 'create', 'keystore-push', '--scopes', 'account:read', 'user:read', 'workers_scripts:write']
/** `wrangler` gives up after 120 seconds by itself. */
const SIGN_IN_MS = 130_000
/** Only a whole line, as what it prints comes in parts. */
const ADDRESS = /(?:Opening a link in your default browser|Visit this link to authenticate): (\S+)\s/

let running: { stop: AbortController; over: Promise<unknown>; address?: string } | undefined

/** Where the person signs in, while a sign-in runs: for when no browser opened. It holds no token. */
export const signInAddress = (): string | undefined => running?.address

/** Whether the sign-in ended well. One that still runs is ended first: `wrangler` takes the way back on port 8976 alone. */
export async function signIn({ args = [], signal, limitMs = SIGN_IN_MS }: { args?: string[]; signal?: AbortSignal; limitMs?: number } = {}): Promise<boolean> {
  const before = running
  before?.stop.abort()
  const stop = new AbortController()
  const run = async () => {
    await before?.over
    const { code } = await wrangler([...SIGN_IN, ...args], {
      signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
      limitMs,
      heard: (output) => void (mine.address ??= ADDRESS.exec(output)?.[1]),
    })
    return code === 0
  }
  const mine: NonNullable<typeof running> = { stop, over: Promise.resolve() }
  running = mine
  const over = run().catch(() => false)
  mine.over = over
  const well = await over
  if (running === mine) running = undefined
  return well
}

function say(res: ServerResponse, body: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const NOT_FINISHED = 'The sign-in at Cloudflare did not finish.'

/** Answers the two calls of the sign-in, and says whether it was one of them. Nothing that `wrangler` prints goes out but the address. */
export function signInCalls(run: (how: { signal: AbortSignal }) => Promise<boolean> = signIn, address = signInAddress) {
  return (req: IncomingMessage, res: ServerResponse, pathname: string): boolean => {
    if (pathname !== '/api/cloudflare/sign-in' || (req.method !== 'GET' && req.method !== 'POST')) return false
    if (req.method === 'GET') {
      say(res, { address: address() })
      return true
    }
    // A body is not read, but one that is left there would hide that the caller closes the connection.
    req.resume()
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    void run({ signal: gone.signal }).then((well) => say(res, well ? { ok: true } : { ok: false, error: NOT_FINISHED }))
    return true
  }
}

const PROFILE = ['--profile', 'keystore-push']

/** A renewal that Cloudflare refused, as against one that got no answer, or a page in place of one. */
const REFUSED = /Failed to fetch auth token: 40[013]\b/
const NO_JSON = /Invalid JSON in response/

/**
 * The sign-in's token, renewed by `wrangler` where it ran out; undefined when there is no sign-in or it was refused. Throws when
 * nobody knows, as the renewal got no answer. Always `--json`: without it `wrangler` writes the token into its log file.
 */
async function readToken(signal?: AbortSignal): Promise<string | undefined> {
  const args = ['auth', 'token', '--json', ...PROFILE]
  const { code, stdout } = await wrangler(args, { signal })
  if (code === 0) {
    try {
      const { type, token } = JSON.parse(stdout)
      // Any other type is a key from elsewhere on this computer, perhaps with more rights.
      return type === 'oauth' && typeof token === 'string' ? token : undefined
    } catch {
      return undefined
    }
  }
  // It says `Not logged in` to all of these, and only in its debug lines why.
  const why = code === null ? undefined : await wrangler(args, { signal, debug: true })
  // Ended from outside, or renewed by this second try: its token is not looked for among the debug lines.
  if (!why?.code) throw new Error(NO_ANSWER)
  const refused = REFUSED.test(why.output) && !NO_JSON.test(why.output)
  if (why.output.includes('Fetching auth token from') && !refused) throw new Error(NO_ANSWER)
  return undefined
}

let lastToken: Promise<unknown> = Promise.resolve()
/** One after the other: a renewal uses the sign-in's refresh token up, so a second one beside it would be refused. `signal` also ends the wait. */
function tokenInTurn(signal?: AbortSignal): Promise<string | undefined> {
  const before = lastToken
  const ended = new Promise<unknown>((done) => (signal?.aborted ? done(null) : signal?.addEventListener('abort', done, { once: true })))
  const token = Promise.race([before, ended]).then(() => readToken(signal))
  lastToken = Promise.allSettled([before, token])
  return token
}

/** For all calls of one read together. */
const READ_MS = 15_000
const NOT_LET = 'Cloudflare did not let Keystore read your Workers.'
const NO_ANSWER = 'Cloudflare did not answer.'

type Names = { signedIn: false } | { signedIn: true; error: string } | { signedIn: true; accounts: { id: string; name: string }[]; workers?: string[] }

/** The user's accounts, and the Workers of `account`, or of the only one there is. What went wrong is told in one of two sentences alone. */
export async function readNames(account?: string | null, limitMs = READ_MS, ended?: AbortSignal): Promise<Names> {
  let token: string | undefined
  try {
    token = await tokenInTurn(ended)
  } catch {
    return { signedIn: true, error: NO_ANSWER }
  }
  if (!token) return { signedIn: false }
  const signal = ended ? AbortSignal.any([ended, AbortSignal.timeout(limitMs)]) : AbortSignal.timeout(limitMs)
  let refused = false
  // `wrangler` follows the same variable, by its old name too, so a push goes to the Cloudflare that is read here.
  const base = process.env.CLOUDFLARE_API_BASE_URL ?? process.env.CF_API_BASE_URL ?? 'https://api.cloudflare.com/client/v4'
  const read = async (path: string) => {
    const res = await fetch(base + path, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal })
    refused = res.status === 401 || res.status === 403
    const body: any = await res.json()
    if (!res.ok || !body.success || !body.result.every((one: any) => typeof one.id === 'string')) throw new Error(NO_ANSWER)
    return body
  }
  try {
    const accounts: { id: string; name: string }[] = []
    for (let page = 1, more = true; more; page++) {
      const { result, result_info: info } = await read(`/accounts?page=${page}`)
      for (const { id, name } of result) accounts.push({ id, name })
      more = info?.page * info?.per_page < info?.total_count
    }
    const of = accounts.length === 1 ? accounts[0] : accounts.find(({ id }) => id === account)
    if (!of) return { signedIn: true, accounts }
    const { result } = await read(`/accounts/${encodeURIComponent(of.id)}/workers/scripts`)
    return { signedIn: true, accounts, workers: result.map(({ id }: { id: string }) => id).sort() }
  } catch {
    // What was thrown is dropped: it could name the header.
    return { signedIn: true, error: refused ? NOT_LET : NO_ANSWER }
  }
}

/** Answers the read of the names, and says whether it was that. A caller that goes away ends nothing: a renewal cut off could cost the sign-in. */
export function namesCall(req: IncomingMessage, res: ServerResponse, { pathname, searchParams }: URL): boolean {
  if (pathname !== '/api/cloudflare' || req.method !== 'GET') return false
  void readNames(searchParams.get('account')).then((names) => say(res, names))
  return true
}

const NOTHING = 'Nothing was pushed.'
const NOT_THERE = `This Worker is not in your account any more. ${NOTHING}`
const NOT_DEPLOYED = 'Cloudflare takes no key for this Worker while its latest version is not deployed. Deploy it, then push again.'
const NOT_CONFIRMED = 'Cloudflare did not confirm the key. Push it again.'
/** The pauses before each look for the secret after the put: Cloudflare can list it a moment late. */
const LOOKS = [0, 500, 1500, 3000]

/** The answer of a push that did not go through. It holds no value, no token and none of wrangler's words. */
export class NotPushed extends Error {
  /** `unsure`: the Worker may have the key, or has it. Without it nothing was changed there. */
  constructor(readonly answer: { ok: false } & ({ signedIn: false } | { taken: true } | { error: string; unsure?: true })) {
    super()
  }
}
const failed = (error: string) => new NotPushed({ ok: false, error })
const notConfirmed = () => new NotPushed({ ok: false, error: NOT_CONFIRMED, unsure: true })

export interface Target {
  account: string
  worker: string
  name: string
}

/** One command for the secrets of a Worker. One that could not even start is told as one that failed. */
const secrets = (args: string[], { account, worker }: Target, signal: AbortSignal, input?: string) =>
  wrangler(['secret', ...args, '--name', worker, ...PROFILE], { account, signal, input }).catch((): Ran => ({ code: null, output: '', stdout: '' }))

/** Whether the Worker lists a secret of that name; undefined, with what `wrangler` printed, when there was no list. */
async function lists(target: Target, signal: AbortSignal): Promise<{ named?: boolean; output: string }> {
  const { code, output, stdout } = await secrets(['list', '--format', 'json'], target, signal)
  if (code !== 0) return { output }
  try {
    return { named: JSON.parse(stdout).some((one: { name: string }) => one.name === target.name), output }
  } catch {
    return { output }
  }
}

/** Throws unless Cloudflare lists that Worker for that account now. */
export async function needWorker({ account, worker }: Target, signal: AbortSignal): Promise<void> {
  const names = await readNames(account, READ_MS, signal)
  if (!names.signedIn) throw new NotPushed({ ok: false, signedIn: false })
  if ('error' in names) throw failed(`${names.error} ${NOTHING}`)
  // The Workers of an only account are read whatever account was named.
  if (!names.accounts.some(({ id }) => id === account) || !names.workers?.includes(worker)) throw failed(NOT_THERE)
}

/**
 * Puts the value into the Worker as a secret, and throws unless the Worker lists it after that. The list comes right before the
 * put too: `secret put` makes a Worker that is not there without asking, and writes over a secret.
 */
export async function putSecret(target: Target, value: string, replace: boolean, signal: AbortSignal): Promise<void> {
  const { named, output } = await lists(target, signal)
  if (named === undefined) throw failed(/^.*Worker "[^"]*" not found\./m.test(output) ? NOT_THERE : `${NO_ANSWER} ${NOTHING}`)
  if (named && !replace) throw new NotPushed({ ok: false, taken: true })
  if (signal.aborted) throw failed(`${NO_ANSWER} ${NOTHING}`)
  const put = await secrets(['put', target.name], target, signal, value)
  // A secret that was there before is listed after a failed put as well.
  if (put.code !== 0) throw /isn't currently deployed/.test(put.output) ? failed(NOT_DEPLOYED) : notConfirmed()
  for (const pause of LOOKS) {
    await wait(pause, undefined, { signal }).catch(() => {})
    if (signal.aborted) break
    if ((await lists(target, signal)).named) return
  }
  throw notConfirmed()
}
