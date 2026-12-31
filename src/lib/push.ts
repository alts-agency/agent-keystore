import { computed, reactive } from 'vue'
import { envName } from '../../shared/types'
import { api } from './api'
import { onComputer } from './computer'
import type { ConsoleKey, KeyPlace } from './console-types'
import { inKeysFolder } from './keypage'
import { projectName } from './keys'
import { saveWords } from './saving'
import { refresh, state as store, toast, type PushEnv } from './store'

// One push of a key's file into a Worker, without a browser: the sign-in at Cloudflare, the choice of the Worker and what became of
// it. On a computer's own Keystore alone. Neither the value nor the sign-in is ever here: the Node part has both.

/** The key's file in the keys folder for one environment: only such a file is pushed, and only from a computer's own Keystore. */
export const keyFile = (key: ConsoleKey, env: string): KeyPlace | undefined =>
  onComputer() ? key.places.find((p) => p.env.toLowerCase() === env.toLowerCase() && inKeysFolder(key, p)) : undefined
const onCloudflare = (key: ConsoleKey, env: string) => key.places.filter((p) => p.machine === 'cloudflare' && p.env.toLowerCase() === env)
const sameKey = (p: KeyPlace, file: KeyPlace | undefined) => !!p.fingerprint && p.fingerprint === file?.fingerprint

/** The button on a place's line: none on any but a file that can be pushed, and a quiet one once every place on Cloudflare has the file's key. */
export function pushButton(key: ConsoleKey, id: string): { env: PushEnv; again: boolean; spoken?: string } | null {
  const env = (['prod', 'dev'] as const).find((one) => keyFile(key, one)?.id === id)
  if (!env) return null
  const there = onCloudflare(key, env)
  const again = there.length > 0 && there.every((p) => sameKey(p, keyFile(key, env)))
  const both = keyFile(key, 'prod') && keyFile(key, 'dev')
  return { env, again, ...(both ? { spoken: `${again ? 'Push again' : 'Push to Cloudflare'}, ${envName(env)}` } : {}) }
}

const NAME_MAX = 63
/** What `cleanName` in worker/core.ts takes. */
const NAME = /^[A-Z][A-Z0-9_]{0,62}$/
const NAME_FAULT = 'A name has only capital letters, digits and\u00a0_, starts with a letter and is at most 63 long.'

/** The name in the Worker, from the key's own name alone: a description holds free text. */
export function proposedName(key: string): string {
  const plain = key.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^[^A-Z]+|_+$/g, '')
  const end = /_(KEY|TOKEN|SECRET|PASSWORD)$/.exec(plain)?.[0] ?? '_API_KEY'
  const start = (plain.endsWith(end) ? plain.slice(0, -end.length) : plain).slice(0, NAME_MAX - end.length).replace(/_+$/, '')
  return start ? start + end : end.slice(1)
}

export const pace = { tick: 1000 }
const NOT_FINISHED = 'The sign-in at Cloudflare did not finish.'
const NO_ACCOUNT = 'This sign-in has no Cloudflare account.'
const said = (error: unknown) => saveWords((error as Error).message)

/** `unread`: the names could not be read. `none`: the account has no Worker. */
type Phase = 'reading' | 'signin' | 'waiting' | 'account' | 'choice' | 'none' | 'unread'

export function createPush(keyId: string, env: PushEnv) {
  const s = reactive({
    phase: 'reading' as Phase,
    /** What went wrong, a whole sentence. */
    fault: null as string | null,
    /** Cloudflare's page of the sign-in that waits, once it is known. */
    address: null as string | null,
    accounts: [] as { id: string; name: string }[],
    account: null as string | null,
    /** The account whose Workers are listed. */
    listed: null as string | null,
    workers: [] as string[],
    worker: null as string | null,
    /** The names he typed, by the Worker that was picked then; '' for none. */
    typed: {} as Record<string, string>,
    pushing: false,
    /** The Worker has a secret of that name already. */
    taken: false,
  })
  const key = computed(() => store.keys.find((k) => k.id === keyId))
  const file = computed(() => key.value && keyFile(key.value, env))

  /** The key's Workers in this environment, first those that still have another key than the file. */
  const places = computed(() => {
    const all = key.value ? onCloudflare(key.value, env).filter((p) => p.kind === 'worker') : []
    return [...all.filter((p) => !sameKey(p, file.value)), ...all.filter((p) => sameKey(p, file.value))]
  })
  /** A place that was not pushed from here names no account. */
  const inListed = (p: KeyPlace) => !p.cloudflare_account || p.cloudflare_account === s.listed
  const at = computed(() => places.value.find((p) => p.where_at === s.worker))
  const name = computed(() => {
    const had = at.value && inListed(at.value) ? at.value.cloudflare_name : null
    return s.typed[s.worker ?? ''] ?? had ?? s.typed[''] ?? proposedName(key.value?.key ?? '')
  })
  const nameFault = computed(() => (NAME.test(name.value.trim()) ? null : NAME_FAULT))

  /** The secret from before that a push of this choice leaves at Cloudflare: one Worker's name is one place of a key and environment. */
  const leaves = computed(() => {
    const p = at.value
    if (!p || nameFault.value) return null
    if (!inListed(p)) return `The key in ${p.where_at} of the other account stays there, and Keystore no longer lists it.`
    if (!p.cloudflare_name || p.cloudflare_name === name.value.trim()) return null
    return `The key it has as ${p.cloudflare_name} stays there, and Keystore no longer lists it.`
  })
  /** What stands there under that name, and whose it is when the list knows: that one loses its place. */
  const takenWords = computed(() => {
    if (!s.taken) return null
    const named = name.value.trim()
    const holds = (k: ConsoleKey) =>
      k.places.find((p) => p.kind === 'worker' && p.where_at === s.worker && p.cloudflare_name === named && p.cloudflare_account === s.listed && !(k.id === keyId && p.env.toLowerCase() === env))
    const holder = store.keys.find(holds)
    const whose = holder && ` It is ${holder.key} of ${holder.appName ?? projectName(store.apps, holder.app)} in ${envName(holds(holder)!.env)}, which ${s.worker} then no longer has.`
    return `${s.worker} already has ${named}.${whose ?? ''}`
  })

  let left = false
  let waits: AbortController | undefined

  /** Reads the accounts, and the Workers of `account` or of the only one. `after`: a sign-in has just worked. */
  async function read(account?: string | null, after = false): Promise<void> {
    Object.assign(s, { phase: 'reading', fault: null, taken: false })
    const names = await api.cloudflare(account).catch((error) => ({ signedIn: true as const, error: said(error) }))
    if (left) return
    if (!names.signedIn) return void Object.assign(s, { phase: 'signin', fault: after ? NOT_FINISHED : null })
    if ('error' in names) return void Object.assign(s, { phase: 'unread', fault: names.error })
    s.accounts = names.accounts
    if (!names.accounts.length) return void Object.assign(s, { phase: 'unread', fault: NO_ACCOUNT })
    const known = (id?: string | null) => names.accounts.find((one) => one.id === id)?.id
    if (!names.workers) {
      s.account = known(s.account) ?? places.value.map((p) => known(p.cloudflare_account)).find(Boolean) ?? null
      s.phase = 'account'
      return
    }
    s.account = names.accounts.length === 1 ? names.accounts[0]!.id : account!
    if (s.account !== s.listed) Object.assign(s, { listed: s.account, worker: null, typed: {} })
    const { workers } = names
    s.workers = workers
    if (!s.worker || !workers.includes(s.worker)) {
      s.worker = places.value.find((p) => inListed(p) && workers.includes(p.where_at))?.where_at ?? workers.find((one) => one === key.value?.app) ?? null
    }
    s.phase = workers.length ? 'choice' : 'none'
  }

  /** `wrangler` opens the page itself, and nobody hears of it when it cannot: so its address is asked for until it is known. */
  async function findAddress(signal: AbortSignal): Promise<void> {
    while (!s.address) {
      await new Promise((resolve) => setTimeout(resolve, pace.tick))
      if (signal.aborted) return
      const { address } = await api.signInAddress().catch(() => ({ address: undefined }))
      if (signal.aborted) return
      s.address = address ?? null
    }
  }

  async function signIn(): Promise<void> {
    if (s.phase === 'waiting' || s.pushing) return
    const mine = (waits = new AbortController())
    Object.assign(s, { phase: 'waiting', fault: null, taken: false, address: null })
    void findAddress(mine.signal)
    const fault = await api.signIn(mine.signal).then((out) => (out.ok ? null : (out.error ?? NOT_FINISHED)), said)
    mine.abort()
    if (left) return
    if (fault) Object.assign(s, { phase: 'signin', fault })
    else await read(null, true)
  }

  /** Another choice than the one that was answered: it asks again. */
  const chosenAnew = () => Object.assign(s, { taken: false, fault: null })

  /** Whether the Worker has it now. Only the press on `Replace it` sends `replace`. After he left, a message says how it went. */
  async function push(replace = false): Promise<boolean> {
    if (s.phase !== 'choice' || s.pushing || !s.worker || nameFault.value) return false
    const [keyName, worker, named] = [key.value?.key, s.worker, name.value.trim()]
    Object.assign(s, { pushing: true, fault: null, taken: false })
    const out = await api.push(keyId, { env, account: s.listed!, worker, name: named, replace }).catch((error) => ({ ok: false as const, error: said(error) }))
    // Whose key is there is said from the list, which another page may have changed.
    if (out.ok || 'taken' in out) await refresh(!out.ok)
    s.pushing = false
    if (left) {
      const why = 'error' in out ? out.error : 'taken' in out ? `${worker} already has ${named}.` : 'Keystore is not signed in at Cloudflare, so nothing was pushed.'
      toast(out.ok ? `${keyName} pushed to ${worker}` : `${keyName}: ${why}`, out.ok ? 'ok' : 'bad')
    }
    if (out.ok) return true
    if ('taken' in out) s.taken = true
    else if ('error' in out) s.fault = out.error
    else s.phase = 'signin'
    return false
  }

  return reactive({
    key,
    file,
    phase: computed(() => s.phase),
    fault: computed(() => s.fault),
    address: computed(() => s.address),
    accounts: computed(() => s.accounts),
    account: computed({ get: () => s.account, set: (id) => void (s.account = id) }),
    workers: computed(() => s.workers),
    worker: computed({ get: () => s.worker, set: (one) => void (chosenAnew(), (s.worker = one)) }),
    name: computed({ get: () => name.value, set: (text: string) => void (chosenAnew(), (s.typed[s.worker ?? ''] = text)) }),
    nameFault,
    leaves,
    pushing: computed(() => s.pushing),
    takenWords,
    load: () => read(),
    /** The Workers of the picked account, or the same look once more. */
    look: () => read(s.account),
    signIn,
    push,
    /** The page is left: a sign-in that still waits ends with its connection. */
    leave(): void {
      left = true
      waits?.abort()
    },
  })
}
