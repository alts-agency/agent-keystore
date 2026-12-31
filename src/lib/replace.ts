import { computed, reactive, shallowRef, watch } from 'vue'
import { ENV_LABEL, ENVS, type TargetEnv } from '../../shared/types'
import { destinationFor } from '../../shared/naming'
import { providerUrl } from '../../shared/expiry'
import { providerName } from '../../shared/providers'
import { api, ApiFailure } from './api'
import { onComputer } from './computer'
import { poll, requests, unread } from './requests'
import type { DeskRequest, ReplaceGroup } from './request-types'
import { joined, nothingSaved, saveOnDesktop, saves, saveWords, unfinished, valueFault, type Attempt } from './saving'
import { lastRead, refresh, state as store, toast, type PushEnv } from './store'
import { nameThere, projectName } from './keys'
import type { ConsoleKey, KeyPlace } from './console-types'
import { inKeysFolder } from './keypage'
import { keyFile } from './push'
import { heldBefore, heldEnvs, keepBefore, printsIn, refusalOf } from './refused'

// One replace of one key: the group the Worker keeps, what the owner pasted, and each place's save in turn. The value is in
// `value` here and nowhere else; it goes out only as the body of a save.

export { pace, saveWords, valueFault } from './saving'
const NOT_SIGNED_IN = "Keystore is not signed in at Cloudflare. Push to Cloudflare on the key's page signs you in."
const NOT_READ = 'Keystore could not be reached, so nothing was pushed.'
const GONE = 'This key is not in Keystore any more.'
const inFile = () => (onComputer() ? 'File on this computer' : 'File on the desktop')

export type PlaceStatus = 'waiting' | 'saving' | 'saved' | 'failed' | 'kept'
/** What became of a Worker in this replace. */
interface Pushing {
  state: PlaceStatus
  /** The push's own sentence. */
  error?: string
  /** It may have the new key. */
  unsure?: boolean
  /** Not pushed, as the provider refused the file's key: to push it again would put that key into a live Worker. */
  held?: boolean
}
/** A Worker that a save from here reaches: it was pushed to from here, and there is a file to push again. */
const reachable = (key: ConsoleKey, p: KeyPlace) => p.kind === 'worker' && !!p.cloudflare_name && !!p.cloudflare_account && !!keyFile(key, p.env)

const open = (r: DeskRequest) => !r.superseded && (r.state === 'waiting' || r.state === 'saving' || r.state === 'failed')

/**
 * Either `groupId`: an agent's ask, shown as a card on Home. Or `fix`: a refused key's card there; its box is open before a request
 * exists, and `asked` says whether an agent's ask now stands for the key. `page`: it is the key's replace page in that form,
 * for any key: its ticks are decided once, and what became of a save stays until Done.
 */
export function createReplace(keyId: string, groupId: string | null, fix: { asked: () => boolean; page?: boolean } | null = null) {
  const card = groupId !== null
  const alone = !!fix?.page
  const s = reactive({
    groupId,
    rows: [] as DeskRequest[],
    group: null as ReplaceGroup | null,
    value: '',
    ticks: {} as Record<string, boolean>,
    attempts: {} as Record<string, Attempt>,
    /** A try for this place ended with no proof either way. It stays so until the place is saved. */
    doubt: {} as Record<string, boolean>,
    /** The Workers by their place's id, as one environment can have several: his ticks, and what became of each. */
    workerTicks: {} as Record<string, boolean>,
    pushes: {} as Record<string, Pushing>,
    /** The fingerprint each Worker had before its file was saved. */
    had: {} as Record<string, string | null>,
    /** The Workers as they were offered when he pressed Save: a result keeps its rows, whatever the list says later. */
    offered: null as KeyPlace[] | null,
    /** Fingerprints seen in each environment before a save reached it. */
    seen: {} as Partial<Record<TargetEnv, string[]>>,
    /** This page sent the value it holds, so a failure can be tried again without a new paste. */
    tried: false,
    busy: false,
    fault: null as string | null,
    over: null as string | null,
    /** It ended while a Worker did not have the key of its saved file: what became of the places stays on the card. */
    owed: false,
    /** Cancelled with every place as it was: the card may go by itself. */
    quiet: false,
    /** Where the key was refused when its save was done; null until then. */
    known: null as TargetEnv[] | null,
    /** The asks were read, so an open replace of his own is known. */
    looked: false,
    /** The replace page's ticks are set: from here on only his own press changes one. */
    decided: false,
  })

  const key = computed(() => store.keys.find((k) => k.id === keyId))
  const secret = computed(() => store.data?.secrets.find((x) => x.id === keyId) ?? null)
  const provider = computed(() => ({
    name: providerName(key.value?.provider ?? s.group?.provider) ?? 'the provider',
    known: !!(key.value?.provider ?? s.group?.provider),
    page: providerUrl(key.value?.details ?? s.group?.details),
  }))

  const refusal = computed(() => (key.value ? refusalOf(key.value, secret.value) : null))
  /** The last refusal seen: a card kept for its paste still says where the key was refused. */
  const refusedIn = shallowRef<TargetEnv[]>([])
  if (fix) watch(refusal, (now) => now && (refusedIn.value = now.fixable), { immediate: true, flush: 'sync' })

  /** A place these rows saved is refused now, so they do not reach it any more: a saved row takes no other key. One that still saves is finished first. */
  const spent = (rows: DeskRequest[]) =>
    !rows.some((r) => r.state === 'saving') &&
    rows.some((r) => r.state === 'saved' && !!refusal.value?.fixable.includes(r.env.toLowerCase() as TargetEnv) && !unread(r))
  /** The owner's own open replaces of this key. */
  const own = () =>
    requests.groups.value
      .filter((g) => g.secret_id === keyId)
      .map((g) => ({ id: g.id, rows: requests.rows.value.filter((r) => r.group_id === g.id) }))
      .filter(({ rows }) => rows.some((r) => open(r) && r.why === null))

  /** On the replace page a place without a tick of its own turned up later: he never saw it, so it keeps its key. */
  const preset = (env: TargetEnv) => !alone && refusedIn.value.includes(env)

  function whereOf(env: TargetEnv): string {
    const place = s.group?.places.find((p) => p.env === env && p.machine === 'cloudflare')
    const kind = place?.kind ?? secret.value?.kind
    const name = place?.where_at ?? (secret.value ? destinationFor(secret.value.kind, secret.value.worker, env) : '')
    return `Cloudflare, ${kind === 'pages' ? 'Pages project' : 'Worker'} ${name}`
  }

  /** The key's places before there is a request: the ones a replace would open. */
  const unasked = computed(() =>
    (fix && key.value ? heldEnvs(key.value, secret.value) : []).map((env) => ({
      env,
      label: ENV_LABEL[env],
      where: secret.value ? whereOf(env) : inFile(),
      status: 'waiting' as PlaceStatus,
      ticked: s.ticks[env] ?? preset(env),
      tested: null,
      error: null,
      unsure: false,
    })),
  )
  const requested = computed(() =>
    ENVS.flatMap((env) => s.rows.filter((r) => r.env.toLowerCase() === env)).map((row) => {
      const env = row.env.toLowerCase() as TargetEnv
      let attempt: Attempt | undefined = s.attempts[env]
      if (attempt?.byRow && (row.state === 'saving' || (row.state === 'failed' && !attempt.untouched))) attempt = undefined
      const kept = row.state === 'cancelled' && !row.ticked
      const status: PlaceStatus =
        row.state === 'saved' ? 'saved' : kept ? 'kept' : attempt ? attempt.state : row.state === 'saving' || row.state === 'failed' ? row.state : 'waiting'
      const said = () => saveWords(row.error ?? unfinished, row.where === 'cloudflare' ? 'cloudflare' : undefined)
      const error = status === 'failed' ? (attempt?.error ?? said()) : null
      // This tab's try never being sent says nothing about another tab's, which the row tells of.
      const theirs = !!attempt?.untouched && row.state === 'failed' && !nothingSaved(row.error ?? '')
      const proven = attempt ? !theirs && !!(attempt.untouched || attempt.kept) : nothingSaved(row.error ?? '')
      return {
        env,
        label: ENV_LABEL[env],
        where: row.where === 'file' ? inFile() : whereOf(env),
        status,
        ticked: s.ticks[env] ?? (fix ? preset(env) : row.ticked),
        tested: row.result?.tested ?? null,
        error,
        /** It may or may not hold the new key. */
        unsure: (status === 'failed' && !proven) || ((status === 'failed' || status === 'kept') && !!s.doubt[env]),
      }
    }),
  )
  const places = computed(() => (requested.value.length ? requested.value : unasked.value))
  /** The Workers offered beside the files. */
  const offered = computed(() => s.offered ?? (key.value ? key.value.places.filter((p) => reachable(key.value!, p)) : []))
  /**
   * The list shows that a Worker took its file's key after the save, by a push from the key's page or for another ask. The same key in both is no
   * proof by itself: before the save they mostly hold the same old one, and the keys may not have been read since. The replace page's own form
   * goes when he leaves it, so it keeps what its push said.
   */
  function followed(p: KeyPlace, row: DeskRequest | undefined, fingerprint: string | null): boolean {
    if (alone || row?.state !== 'saved' || unread(row) || !fingerprint || fingerprint === s.had[p.id]) return false
    return fingerprint === keyFile(key.value!, p.env)?.fingerprint
  }
  const workers = computed(() =>
    offered.value.map((p) => {
      const env = p.env.toLowerCase() as TargetEnv
      const file = places.value.find((one) => one.env === env)
      const fingerprint = key.value?.places.find((one) => one.id === p.id)?.fingerprint ?? null
      const filed = file?.status === 'saved'
      // Of a save before this page was opened only the list can tell.
      const row = s.rows.find((r) => r.env.toLowerCase() === env)
      const wrote = row?.result?.fingerprint
      let push: Pushing = s.pushes[p.id] ?? { state: filed && !!wrote && wrote === fingerprint ? 'saved' : 'kept' }
      // A push of its own that runs is waited for.
      if ((push.state === 'failed' || push.state === 'kept') && followed(p, row, fingerprint)) push = { state: 'saved' }
      return {
        id: p.id,
        env,
        label: nameThere(p),
        where: `Worker ${p.where_at}, as ${p.cloudflare_name}`,
        status: push.state,
        /** It gets the key from the file, so without that one it has no tick. */
        open: !!file?.ticked && !filed,
        /** On a card on Home it follows its file until he presses it. */
        ticked: !!file?.ticked && !filed && (s.workerTicks[p.id] ?? !alone),
        tested: null,
        error: push.error ?? null,
        unsure: !!push.unsure,
        held: !!push.held,
        fingerprint,
        /** Its file took the new key in this replace. */
        filed,
      }
    }),
  )
  /** They still have an old key, whichever: a Worker may have missed an earlier replace too. */
  const behind = computed(() => workers.value.filter((w) => w.filed && w.status !== 'saved'))
  /** Places no save from here reaches: they keep the current key until someone changes them where they are. Before there is a request, by the Worker's rule. */
  const elsewhere = computed((): ReplaceGroup['places'] => {
    if (s.group) return s.group.places.filter((p) => p.elsewhere && !isOffered(p)).map(marked)
    const k = alone && key.value
    if (!k) return []
    return k.places.filter((p) => !isOffered(p) && (secret.value ? p.machine !== 'cloudflare' : !inKeysFolder(k, p))).map((p) => marked({ ...p, elsewhere: true }))
  })
  /** A group's place has no id, but a key has one place for a Worker and environment. */
  function isOffered(p: { env: string; kind: string; where_at: string }): boolean {
    return p.kind === 'worker' && offered.value.some((one) => one.where_at === p.where_at && one.env === p.env)
  }
  /** A Worker's place that the key's page has a button for: its environment has a file to push. */
  function marked(p: ReplaceGroup['places'][number]): ReplaceGroup['places'][number] {
    return p.kind === 'worker' && key.value && keyFile(key.value, p.env) ? { ...p, pushable: true } : p
  }
  const chosen = computed(() => places.value.filter((p) => p.status !== 'kept'))
  const done = computed(() => chosen.value.length > 0 && chosen.value.every((p) => p.status === 'saved'))
  /** Workers that can be pushed again by themselves: the file has the new key. One whose file failed gets it with that file. */
  const missed = computed(() => workers.value.filter((w) => w.filed && w.status === 'failed' && !w.held))
  const failed = computed(() => [...(s.over ? [] : places.value.filter((p) => p.status === 'failed')), ...missed.value])

  const phase = computed(() => {
    // A push needs no ask, so a Worker can be pushed again after the end.
    if (s.over && s.owed) return s.busy ? 'saving' : missed.value.length ? 'failed' : 'done'
    if (s.over) return 'ended'
    // An agent's group whose rows were not read: it has nothing to show yet.
    if (!fix && !places.value.length) return 'unread'
    if (s.busy || places.value.some((p) => p.status === 'saving')) return 'saving'
    // `done` is about the files alone, as the list is: a Worker that failed changes only what the page shows.
    if (done.value) return missed.value.length ? 'failed' : 'done'
    if (s.tried && s.value && failed.value.length) return 'failed'
    if (alone) return places.value.length ? 'form' : 'stuck'
    // A box that cannot reach what was refused would be useless.
    return fix && !refusedIn.value.length && !s.value ? 'stuck' : 'form'
  })

  /** A place took the new key, or may have. */
  const stands = () => places.value.some((p) => p.status === 'saved' || p.unsure || s.doubt[p.env])
  /**
   * The owner's own replace has something to say, which an agent's ask may not take off the page: its save runs, or a place took
   * the new key or may have. An agent's group that this page took up is never the owner's.
   */
  const telling = computed(
    () =>
      s.busy || (s.rows.length > 0 && s.rows.every((r) => r.why === null) && (phase.value === 'saving' || stands())),
  )

  /** The old key: what the places being replaced held, never the fingerprint a save of this group wrote. */
  const old = computed(() => {
    const written = new Set(s.rows.map((r) => r.result?.fingerprint))
    return chosen.value.flatMap((p) => s.seen[p.env] ?? []).filter((f) => !written.has(f))
  })
  /** It holds the old key, or nothing says what it holds. */
  const holds = (prints: (string | null)[]) => !prints.length || prints.some((f) => !f || old.value.includes(f))
  /** What still uses the old key once the chosen places are saved, a place added after the ask included. */
  const left = computed(() => {
    const k = key.value
    const inEnv = (env: TargetEnv) => holds(k ? printsIn(k, secret.value, env) : [])
    const rowed = new Set<string>(places.value.map((p) => p.env))
    const unrowed = (s.group?.places ?? []).filter((p) => !p.elsewhere && !rowed.has(p.env) && inEnv(p.env as TargetEnv))
    return [
      ...places.value.filter((p) => (p.status === 'kept' || (s.over && p.status !== 'saved')) && inEnv(p.env)).map((p) => p.label),
      ...new Set(unrowed.map((p) => ENV_LABEL[p.env as TargetEnv])),
      ...[
        ...workers.value.filter((w) => (w.filed ? w.status !== 'saved' : holds([w.fingerprint]))).map((w) => w.label),
        ...elsewhere.value
          .filter((p) => holds((k?.places ?? []).filter((o) => o.where_at === p.where_at && o.env === p.env && o.machine === p.machine).map((o) => o.fingerprint)))
          .map(nameThere),
      ]
        // One Worker can have the key of both environments, each under a name of its own.
        .filter((name, i, all) => !name.startsWith('the Worker ') || all.indexOf(name) === i),
    ]
  })
  /** Every other key in Keystore that still holds a value this one had. */
  const others = computed(() =>
    store.keys
      .filter((k) => k.id !== keyId)
      .filter((k) =>
        [...k.places.map((p) => p.fingerprint), store.data?.secrets.find((x) => x.id === k.id)?.fingerprint].some((f) => f && old.value.includes(f)),
      )
      .map((k) => `${k.key} in ${projectName(store.apps, k.app)}`),
  )
  const refused = computed(() => places.value.some((p) => p.status === 'saved' && p.tested === 'refused'))
  /** Only some were: the others took another key, in a later try. */
  const refusedAt = computed(() => {
    const saved = places.value.filter((p) => p.status === 'saved')
    const no = saved.filter((p) => p.tested === 'refused')
    return no.length < saved.length ? joined(no.map((p) => p.label)) : ''
  })
  const title = computed(() => {
    if (phase.value === 'failed') {
      const names = (unsure: boolean) => joined([...new Set(failed.value.filter((p) => p.unsure === unsure).map((p) => p.label))])
      return [names(false) && `${names(false)} did not take the new key`, names(true) && `${names(true)}: not confirmed`]
        .filter(Boolean)
        .map((words) => words.charAt(0).toUpperCase() + words.slice(1))
        .join('. ')
    }
    if (refusedAt.value) return `Saved, but ${provider.value.name} refused the key in ${refusedAt.value}`
    if (refused.value) return `Saved, but ${provider.value.name} refused it`
    const n = places.value.filter((p) => p.status === 'saved').length + workers.value.filter((w) => w.status === 'saved').length
    if (!left.value.length && !others.value.length && (n === 1 || n === places.value.length + workers.value.length)) return n === 1 ? 'Saved' : `Saved in all ${n} places`
    return `Saved in ${n} ${n === 1 ? 'place' : 'places'}`
  })
  const using = computed(() => [...left.value, ...others.value])
  /** The one place that says the old key may go. */
  const advice = computed(() => {
    const on = provider.value.name
    // After the end no file is saved from here any more, so then it is said what still uses the old key.
    if (phase.value === 'failed' && !s.over) {
      const names = [...new Set(failed.value.map((p) => p.label))]
      const late = refused.value ? [] : [...new Set(behind.value.map((w) => w.label))].filter((name) => !names.includes(name))
      const also = late.length ? `, and ${joined(late)} ${late.length === 1 ? 'has' : 'have'} the new key` : ''
      return `Keep the old key on ${on} until ${joined(names)} ${names.length === 1 ? 'is' : 'are'} saved${also}.`
    }
    const keep = `Keep the old key on ${on}.`
    if (refusedAt.value) return `${keep} ${provider.value.known ? on : 'The provider'} refused the key in ${refusedAt.value}. Replace it there again.`
    if (refused.value) return `${keep} ${provider.value.known ? on : 'The provider'} refused the new one. Check that you copied the whole key.`
    if (using.value.length) return `${keep} Still using it: ${using.value.join(', ')}.`
    if (!(done.value || s.over) || !s.group) return keep
    if (!old.value.length) return `${keep} Keystore cannot tell whether another key still uses it.`
    return s.group.places.some((p) => p.kind === 'pages')
      ? `Delete the old key on ${on} after the project's next deployment. Until then the project still uses it.`
      : `Now delete the old key on ${on}, so it stops working.`
  })

  /** Why nothing more can be saved here, from how the group's rows ended. A card names who asked. */
  function ending(rows: DeskRequest[]): string {
    const agent = s.rows[0]?.asked_by.agent || 'your agent'
    // A card may be read before the keys are: the Worker's list leaves a deleted key's group out.
    if (card ? rows.length && !requests.groups.value.some((g) => g.id === s.groupId) : !key.value) return GONE
    const took = places.value.filter((p) => p.status === 'saved').map((p) => p.label)
    const unsure = places.value.filter((p) => p.status !== 'saved' && (p.unsure || s.doubt[p.env])).map((p) => p.label)
    const stands = [took.length ? `${joined(took)} took the new key.` : '', unsure.length ? `${joined(unsure)}: not confirmed.` : '']
      .filter(Boolean)
      .join(' ')
    const also = stands && ` ${stands}`
    const late = s.rows.find((r) => r.state === 'expired')
    if (late) {
      const at = new Date(late.expires_at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      return `Time ran out at ${at}.${also} If you still want to replace this key, ${card ? `ask ${agent} to send it again` : 'press Paste again'}.`
    }
    if (s.rows.some((r) => r.superseded)) return `A newer ask for this key took over, so nothing more is saved here.${also}`
    if (!rows.length) return `This ${card ? 'ask' : 'replace'} ended somewhere else.${also} Look at the key to see where it stands.`
    if (!card) return `This replace was cancelled.${also}`
    s.quiet = !stands
    return `Cancelled. ${stands ? stands.slice(0, -1) : 'Nothing was saved'}, and ${agent} knows.`
  }

  /** Takes the fingerprints while the key still shows the old ones: a save moves a place to the new one. */
  function observe(): void {
    const k = key.value
    // After the end another replace writes the places left out here, and its key is no old one.
    if (s.over) return
    if (!k || !(s.rows.length || fix)) return
    const reached = new Set<string>(places.value.filter((p) => p.status === 'saved' || p.status === 'saving').map((p) => p.env))
    // The key's own fingerprint is its newest of any environment, so it only speaks for a key that has one.
    const newest = places.value.length === 1 && !reached.size ? secret.value?.fingerprint : null
    for (const { env } of places.value) {
      if (reached.has(env)) continue
      const known = s.seen[env] ?? []
      const now = [...printsIn(k, secret.value, env), newest ?? null]
      const fresh = [...now, ...heldBefore(keyId, env, now)].filter((f): f is string => !!f && !known.includes(f))
      if (fresh.length) s.seen[env] = [...known, ...new Set(fresh)]
    }
    for (const w of workers.value) if (!reached.has(w.env)) s.had[w.id] = w.fingerprint
  }

  /**
   * The replace page's ticks, once: the refused places when any place is refused, else every place a save reaches, but never
   * one he left out of the replace that is taken up. A read that comes later may not move a tick under his hands.
   */
  function decide(): void {
    if (!alone || s.decided || !s.looked || !key.value) return
    s.decided = true
    const no = refusal.value
    for (const p of places.value) s.ticks[p.env] = p.status !== 'saved' && p.status !== 'kept' && (!no || no.fixable.includes(p.env))
    // A Worker that turns up later is not ticked, as with any place.
    for (const w of workers.value) s.workerTicks[w.id] = w.open
  }
  /** The replace page has no box any more, so what he pasted has no place to go. */
  function dropLost(): void {
    if (alone && !s.busy && s.value && (!key.value || !places.value.length)) s.value = ''
  }

  /** After each read of the asks, and after what the page did itself. */
  function sync(): void {
    if (requests.loaded.value) s.looked = true
    follow()
    decide()
    dropLost()
  }

  /** Brings the page up to the Worker's list: an open replace of this key is taken up, and one that ended says so. */
  function follow(): void {
    if (!s.groupId) {
      observe()
      // An agent's has a card of its own, so only the owner's own is taken up here, and only one that can fix the key.
      s.groupId = own().find(({ rows }) => !spent(rows))?.id ?? null
    }
    if (!s.groupId || s.over) return
    const rows = requests.rows.value.filter((r) => r.group_id === s.groupId)
    if (rows.length) {
      // What the rows said until now, before the new ones take its place.
      remember()
      s.rows = rows
      s.group = requests.groups.value.find((g) => g.id === s.groupId) ?? s.group
    }
    observe()
    if (s.busy || !s.rows.length) return
    for (const r of s.rows) if (r.result?.tested === 'refused') keepBefore(keyId, r, s.seen[r.env.toLowerCase() as TargetEnv] ?? [])
    if (fix && done.value) s.known ??= refusal.value?.envs ?? []
    if (fix && phase.value === 'form' && rows.some(open) && spent(rows)) {
      letGo()
      return observe()
    }
    // An agent's ask ended it. The paste stays with the card, for that ask or for when it is over. The replace page says first
    // what a place of it has taken. After a while the Worker does not list the ended one any more.
    const taken = s.rows.some((r) => r.superseded) || (alone && !rows.length && fix.asked())
    // A Worker that does not have its file's key is no part of that ask: the card keeps it.
    const owed = behind.value.some((w) => !w.held)
    if (fix && !done.value && taken && !owed && !rows.some((r) => r.state === 'saving') && !(alone && stands())) return letGo()
    if (!done.value && (!rows.length || !rows.some(open))) {
      s.over = ending(rows)
      s.owed = owed
      if (fix && owed) s.known ??= refusal.value?.envs ?? []
    }
    // On a refused key's card the ask that took over gets the paste first (`syncRefused`).
    if (done.value || s.over) Object.assign(s, { value: fix && !alone && s.owed && taken ? s.value : '', fault: null })
  }
  watch(() => [requests.rows.value, requests.groups.value], sync)
  watch(
    () => [store.keys, store.data],
    () => {
      observe()
      decide()
      dropLost()
    },
  )

  async function load(): Promise<void> {
    await poll()
    sync()
  }

  /** Without a group again; what he pasted and ticked stays. */
  function letGo(): void {
    Object.assign(s, { groupId: null, rows: [], group: null, attempts: {}, pushes: {}, had: {}, offered: null, doubt: {}, seen: {}, tried: false, fault: null, over: null, owed: false, quiet: false, known: null })
  }

  function forgetGroup(): void {
    letGo()
    Object.assign(s, { value: '', ticks: {}, workerTicks: {}, decided: false })
  }

  /** The open, empty box again. No request is made until Save. */
  function reopen(): void {
    forgetGroup()
    if (alone) sync()
  }

  async function saveIn(row: DeskRequest, value: string): Promise<Attempt> {
    if (row.where === 'file') {
      return saveOnDesktop(row.id, value, async () => {
        await poll()
        return requests.rows.value.find((r) => r.id === row.id)
      })
    }
    try {
      const out = await api.saveRequest(row.id, { [row.key]: value })
      return out.ok ? { state: 'saved' } : { state: 'failed', error: saveWords(out.error ?? unfinished, 'cloudflare'), kept: out.kept }
    } catch (error) {
      // Only a refusal says that the Worker did not send it on.
      const status = error instanceof ApiFailure ? error.status : 0
      return { state: 'failed', error: saveWords((error as Error).message), untouched: status >= 400 && status < 500, byRow: true }
    }
  }

  /** Before a try's outcome is replaced: a place in doubt stays in doubt. */
  function remember(): void {
    for (const p of places.value) if (p.unsure) s.doubt[p.env] = true
  }

  /** Whether the provider refuses the key that this environment's file has now. A list from before the save speaks of the old key. */
  const refusedNow = (env: TargetEnv, read: boolean) => {
    const row = s.rows.find((r) => r.env.toLowerCase() === env)
    return !!refusal.value?.envs.includes(env) && (read || (row?.state === 'saved' && !unread(row)))
  }
  /**
   * One Worker, from its saved file. The key itself is not needed here. `read`: some time has passed since that save, so the keys are read
   * first, and without an answer nothing is pushed. `null`: its file was not saved, so there is nothing to push.
   */
  async function pushFile(p: KeyPlace, read: boolean): Promise<Pushing | null> {
    const env = p.env.toLowerCase() as PushEnv
    const file = places.value.find((one) => one.env === env)
    if (file?.status !== 'saved') return null
    if (read) {
      const asked = lastRead.sent
      await refresh(true)
      if (lastRead.taken <= asked) return { state: 'failed', error: NOT_READ }
      // That read may show that it has the key by now.
      if (workers.value.find((w) => w.id === p.id)?.status === 'saved') return { state: 'saved' }
    }
    // A refused key must not take a live Worker down.
    if (file.tested === 'refused' || refusedNow(env, read)) {
      return { state: 'failed', held: true, error: `${provider.value.known ? provider.value.name : 'The provider'} refused the new key, so it was not pushed.` }
    }
    s.pushes[p.id] = { state: 'saving' }
    try {
      const out = await api.push(keyId, { env, account: p.cloudflare_account!, worker: p.where_at, name: p.cloudflare_name!, replace: true })
      if (out.ok) return { state: 'saved' }
      return 'error' in out ? { state: 'failed', error: out.error, unsure: !!out.unsure } : { state: 'failed', error: NOT_SIGNED_IN }
    } catch (error) {
      // Only a refusal says that nothing was pushed.
      const status = error instanceof ApiFailure ? error.status : 0
      return { state: 'failed', error: saveWords((error as Error).message), unsure: !(status >= 400 && status < 500) }
    }
  }

  let away = false
  /** What became of one Worker, on its row, and once he has left in a message. `read` as in `pushFile`. */
  async function pushTo(p: KeyPlace, read: boolean): Promise<void> {
    const keyName = key.value?.key
    // It may have the new key since an earlier try, whatever this one says.
    const doubt = !!s.pushes[p.id]?.unsure
    const out = await pushFile(p, read)
    s.pushes[p.id] = out?.state === 'failed' ? { ...out, unsure: out.unsure || doubt } : (out ?? { state: 'failed' })
    if (!away || !out) return
    if (out.state === 'saved') toast(`${keyName} pushed to ${p.where_at}`, 'ok')
    else toast(`${keyName} in ${p.where_at}: ${out.error}`, 'bad')
  }

  const tickedWorkers = () => workers.value.filter((w) => w.ticked).map((w) => w.id)
  /**
   * Each place in turn, the files first and then their Workers. One that fails does not stop the next, and the value stays for another try.
   * `pressed`: the Workers that stood ticked at the press; one that turned up since keeps its key.
   */
  async function run(envs: TargetEnv[], pressed: string[]): Promise<void> {
    for (const env of envs) s.attempts[env] = { state: 'waiting' }
    const tried: Attempt[] = []
    // As they are now: he may leave while it runs.
    const all = [...offered.value]
    s.offered = all
    const theirs = workers.value.filter((w) => envs.includes(w.env))
    const goes = (id: string) => pressed.includes(id) && theirs.some((w) => w.id === id && w.ticked)
    const targets = all.filter((p) => goes(p.id))
    for (const { id } of theirs) s.pushes[id] = { state: goes(id) ? 'waiting' : 'kept' }
    for (const env of envs) {
      const row = s.rows.find((r) => r.env.toLowerCase() === env)
      // He left, so the value is gone: the places not reached yet keep the current key.
      if (!row || !s.value) break
      s.attempts[env] = { state: 'saving' }
      const out = await saveIn(row, s.value.trim())
      s.attempts[env] = out
      remember()
      tried.push(out)
    }
    await poll()
    if (targets.length) {
      sync()
      // The pushes read the file, so what he pasted has no use any more, and he may leave without a question.
      if (done.value) s.value = ''
      // Each push can take a minute, in which the key can be refused.
      for (const p of targets) await pushTo(p, p !== targets[0])
    }
    await refresh()
    const moved = requests.rows.value.some((r) => r.group_id === s.groupId && (r.state === 'saved' || r.state === 'failed'))
    // Nothing was touched anywhere: the box comes back with the reason.
    if (tried.length && tried.every((a) => a.untouched) && !moved && !envs.some((env) => s.doubt[env])) {
      s.fault = tried[0]!.error ?? null
      Object.assign(s, { attempts: {}, pushes: {}, offered: null })
    }
    s.busy = false
    sync()
  }

  /**
   * An agent's ask goes first. Not on the replace page while a place of his own open replace has the new key or may have it:
   * that ask is for another place, it did not end the replace, and to go on with that one ends no ask.
   */
  const yields = () => fix!.asked() && !(alone && stands() && s.rows.some((r) => requests.rows.value.some((now) => now.id === r.id && open(now))))

  /** Every open row is a failed one that is chosen again: the Worker needs no new choice, which it would not take past the hour. */
  const sameChoice = (envs: TargetEnv[]) =>
    s.rows.every((r) => {
      const chosen = envs.includes(r.env.toLowerCase() as TargetEnv)
      return r.state === 'failed' ? chosen : !chosen && r.state !== 'waiting'
    })
  /** His own replace is past its hour, so it cannot take these ticks. An ask that stands now would be ended by a new one. */
  const tooLate = (envs: TargetEnv[]) => s.rows.some((r) => r.expires_at <= requests.serverNow.value) && !sameChoice(envs) && !fix!.asked()

  /**
   * A refused key's save, before anything is sent: the asks are read once more, as an agent's goes first and a request
   * made here would end it. Then the request is made, or his own open one taken up.
   */
  async function ready(envs: TargetEnv[]): Promise<boolean> {
    const lost = () => {
      s.fault = 'Keystore could not be reached, so nothing was saved. What you pasted is still here.'
      return false
    }
    if (!(await poll())) return lost()
    if (yields()) return false
    sync()
    if (s.groupId && !tooLate(envs)) return true
    if (s.groupId) {
      // A place in doubt stays in doubt in the new one.
      remember()
      const doubt = s.doubt
      letGo()
      s.doubt = doubt
    }
    // The Worker answers with an open one, so one that no longer reaches the refused place, or is past its hour, is ended first.
    for (const { id } of own()) await api.cancelGroup(id).catch(() => {})
    try {
      s.groupId = (await api.startReplace(keyId)).id
    } catch (error) {
      s.fault = saveWords((error as Error).message)
      await refresh(true)
      return false
    }
    if (!(await poll())) return lost()
    sync()
    // An agent's ask that came in between is what the Worker answered with.
    if (s.rows[0]?.why === null && !spent(s.rows)) return true
    letGo()
    return fix!.asked() ? false : lost()
  }

  async function save(): Promise<void> {
    if (s.busy) return
    s.fault = valueFault(s.value)
    const ticked = () => places.value.filter((p) => p.status !== 'saved' && p.ticked).map((p) => p.env)
    const pressed = ticked()
    const pressedWorkers = tickedWorkers()
    if (s.fault || !pressed.length) return
    s.busy = true
    const go = !fix || (await ready(pressed))
    const envs = ticked().filter((env) => pressed.includes(env))
    if (!go || !envs.length) {
      s.busy = false
      return sync()
    }
    remember()
    try {
      if (!key.value) await refresh()
      observe()
      if (!sameChoice(envs)) await api.chooseGroup(s.groupId!, envs)
    } catch (error) {
      await refresh()
      await poll()
      s.busy = false
      sync()
      if (!s.over) s.fault = saveWords((error as Error).message)
      return
    }
    // Only now: a choice that was refused sent nothing, and the box stays with the reason.
    s.tried = true
    await poll()
    await run(envs, pressedWorkers)
  }

  /** A Worker that failed, from its file: it needs no paste, and it makes and ends no request, so an agent's ask may stand. */
  async function pushAgain(id: string): Promise<void> {
    const place = offered.value.find((p) => p.id === id)
    if (s.busy || !place) return
    s.busy = true
    // The key may be refused since, or another one that an agent's ask has put into the file.
    await pushTo(place, true)
    await refresh()
    s.busy = false
    sync()
  }

  /** `at`: a file's environment, or a Worker's id. */
  async function again(at: string): Promise<void> {
    if (workers.value.some((w) => w.id === at)) return missed.value.some((w) => w.id === at) ? pushAgain(at) : undefined
    const env = at as TargetEnv
    if (s.busy || !s.value) return
    const pressed = tickedWorkers()
    s.busy = true
    s.fault = null
    if (fix) {
      await poll()
      if (yields()) {
        s.busy = false
        return sync()
      }
    }
    remember()
    await run([env], pressed)
  }

  /** Ends an agent's ask. Its card stays to say what became of it. */
  async function cancel(): Promise<void> {
    remember()
    s.value = ''
    await api.cancelGroup(s.groupId!).catch(() => {})
    await poll()
    sync()
  }

  /** The page is left: the value goes. The replace stays, another tab may be on it, and its hour ends it. A push goes on, and a message says how it ended. */
  function leave(): void {
    away = true
    s.value = ''
  }

  const file = computed(() => (s.rows.length ? s.rows.some((r) => r.where === 'file') : !!fix && !secret.value))
  /** Under the box: where the key goes. */
  const hint = computed(() => {
    if (!file.value) return 'Hidden as you paste. Press the eye to check it.'
    if (workers.value.some((w) => w.ticked)) return 'It goes into the file on this computer and to Cloudflare, and is not shown again'
    return `It goes straight ${onComputer() ? 'into the file on this computer' : 'to the desktop'} and is not shown again`
  })

  return reactive({
    value: computed({
      get: () => s.value,
      set: (value: string) => {
        s.value = value
        s.fault = null
      },
    }),
    fault: computed(() => s.fault),
    ended: computed(() => s.over),
    /** The card may go by itself. A refused key's stays while something still uses the key it replaced, the replace page always. */
    quiet: computed(() => (alone ? false : fix ? phase.value === 'done' && !refused.value && !using.value.length : s.quiet)),
    /** It is a refused key's card, or the replace page. */
    fix: !!fix,
    /** The key is refused as the keys on this page stand. */
    refusal,
    /** Every chosen place took the new key and the provider did not refuse it. */
    settled: computed(() => phase.value === 'done' && !refused.value),
    /** A Worker did not take the key that its file has: he has to read that, also when the key itself works again. */
    owing: computed(() => missed.value.length > 0),
    /** Every chosen place took the new key, so the ask is answered and its time says nothing more, whatever becomes of a Worker. */
    taken: done,
    /** Its files took the key, and a place it saved, or one that was not refused then, is refused now. */
    renewed: computed(
      () =>
        !!fix && (done.value || s.owed) && ['done', 'failed'].includes(phase.value) && !refused.value && !!s.known &&
        (spent(s.rows) || !!refusal.value?.envs.some((env) => !s.known!.includes(env) && !s.rows.some((r) => r.state === 'saved' && r.env.toLowerCase() === env))),
    ),
    /** One place took the key and the provider refused it there, another did not take it: a new paste is what helps. */
    refusedToo: computed(() => phase.value === 'failed' && refused.value),
    /** A paste made here is for this environment. */
    wants: (env: string) => (alone || refusedIn.value.some((one) => one === env.toLowerCase())) && places.value.some((p) => p.env === env.toLowerCase() && p.ticked),
    busy: computed(() => s.busy),
    telling,
    /** The replace page's ticks are set, so its box can be shown. */
    decided: computed(() => s.decided),
    key,
    secret,
    provider,
    group: computed(() => s.group),
    hint,
    places,
    workers,
    /** What `Save again` is for: the files and the Workers that did not take the new key. */
    failed,
    elsewhere,
    phase,
    title,
    advice,
    tick: (env: TargetEnv, on: boolean) => void (s.ticks[env] = on),
    tickWorker: (id: string, on: boolean) => void (s.workerTicks[id] = on),
    load,
    sync,
    reopen,
    save: () => saves.during(save),
    again: (at: string) => saves.during(() => again(at)),
    cancel,
    leave,
  })
}
export type Replace = ReturnType<typeof createReplace>
