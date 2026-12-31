import { nextTick, reactive } from 'vue'
import { toast as notify } from 'vue-sonner'
import { api, ApiFailure } from './api'
import { onComputer } from './computer'
import { ENV_LABEL, KEY_GONE } from '../../shared/types'
import type { ApiBootstrap, ApiPushResult, ApiSecret, ApiTokenMinted } from '../../shared/types'
import type { ConsoleApp, ConsoleKey } from './console-types'
import type { SquareState } from './home'

export type View = 'home' | 'tokens' | 'history'
/** The environments whose key file can be pushed to Cloudflare. */
export type PushEnv = 'prod' | 'dev'
export const VIEWS: View[] = ['home', 'tokens', 'history']
/** A name from before the menu. */
const OLD_NAMES: Record<string, View> = { activity: 'history' }

/** A box on Home that lists keys: true is the one of keys nothing uses, 'ending' the one of keys that end soon. */
export type Box = true | 'ending'
/** `box`: the key was opened from that box, so he comes back to its row there. `used`: in the history entry, Home has opened on it. */
export interface ListPlace { id: string; top: number; y: number; box?: Box; used?: boolean }

export const state = reactive({
  view: 'home' as View,
  data: null as ApiBootstrap | null,
  keys: [] as ConsoleKey[],
  keysError: null as string | null,
  apps: [] as ConsoleApp[],
  /** Home's search word, kept while he is elsewhere. */
  keySearch: '',
  /** The number pressed on Home's panel, kept as the search word is. */
  panelState: null as SquareState | null,
  /** He asked for every key that ends soon; kept in the same way. */
  endingAll: false,
  /** The key whose page is open, and where the list was when it was opened. */
  keyId: null as string | null,
  /** That key's replace page is open. */
  replacing: false,
  /** Its push page is open, for the file of this environment. */
  pushing: null as PushEnv | null,
  listPlace: null as ListPlace | null,
  /** After a delete Home takes the focus to its search box. */
  searchNext: false,
  loading: true,
  error: null as string | null,
})

/** One message, shown by the shadcn-vue toast (vue-sonner); an error stays long enough to read. */
export function toast(text: string, kind: 'ok' | 'bad' | 'note' = 'note'): void {
  if (kind === 'ok') notify.success(text)
  else if (kind === 'bad') notify.error(text, { duration: 8000 })
  else notify(text)
}

/**
 * Routes are paths (/, /tokens, /history, /keys/<id>), so each loads directly. Every other one is Home: the laptop still
 * opens /requests, and /waiting, /keys, /projects, /apps and #secrets were pages once. A computer's own has no /tokens, and it
 * alone has /keys/<id>/push/<prod|dev>.
 */
export function routeFrom(pathname: string, hash: string): { view: View; keyId: string | null; replacing?: true; pushing?: PushEnv } {
  const key = /^\/keys\/([A-Za-z0-9_-]+)(\/replace)?\/?$/.exec(pathname)
  if (key) return { view: 'home', keyId: key[1]!, ...(key[2] ? { replacing: true as const } : {}) }
  const push = onComputer() && /^\/keys\/([A-Za-z0-9_-]+)\/push\/(prod|dev)\/?$/.exec(pathname)
  if (push) return { view: 'home', keyId: push[1]!, pushing: push[2] as PushEnv }
  for (const name of [pathname.replace(/^\/+|\/+$/g, ''), hash.replace('#', '')]) {
    if ((VIEWS as string[]).includes(name) && !(name === 'tokens' && onComputer())) return { view: name as View, keyId: null }
    if (Object.hasOwn(OLD_NAMES, name)) return { view: OLD_NAMES[name]!, keyId: null }
  }
  return { view: 'home', keyId: null }
}

/** The address of what is on screen. */
export function pathNow(): string {
  if (state.keyId) return `/keys/${state.keyId}${state.replacing ? '/replace' : state.pushing ? `/push/${state.pushing}` : ''}`
  return state.view === 'home' ? '/' : `/${state.view}`
}

/** A page holding something typed asks before it is left; once he said yes it does not ask again. */
export const guard = { ask: null as null | (() => boolean) }
function mayLeave(): boolean {
  if (guard.ask && !guard.ask()) return false
  guard.ask = null
  return true
}

export function go(view: View): void {
  // The menu entry of the page he is on leaves nothing.
  const leaves = view !== state.view || !!state.keyId
  if (leaves && !mayLeave()) return
  state.view = view
  state.keyId = null
  state.replacing = false
  state.pushing = null
  if (view !== 'home') state.listPlace = null
  if (window.location.pathname !== pathNow() || window.location.hash) window.history.pushState(null, '', pathNow())
  if (leaves) toTop()
}

/** The place was kept with no list on screen, as the page loaded: what the list's own history entry remembers is better. */
let guessed = false

/** Where the list is, so that coming back finds it on the row he opened. */
function keepPlace(id: string, box?: Box | false): void {
  guessed = !state.data
  state.listPlace = { id, top: document.querySelector('main')?.scrollTop ?? 0, y: window.scrollY, ...(box ? { box } : {}) }
}

/**
 * Home is on screen: the place its history entry remembers has been used, and a reload opens Home at its top. When the keys
 * did not load there was no list to open on it, so a place he comes back for still waits for the reload that has them.
 */
export function placeUsed(): void {
  const entry = window.history.state
  if (entry?.place) {
    const used = !state.keysError || (!state.listPlace && !!entry.place.used)
    window.history.replaceState({ ...entry, place: { ...entry.place, used } }, '')
  }
  state.listPlace = null
}

/** A page opens at its top, not where the one before it was: they share one scroller. Home finds its own place as it opens. */
function toTop(): void {
  if (state.view === 'home' && !state.keyId) return
  void nextTick(() => {
    document.querySelector('main')?.scrollTo(0, 0)
    window.scrollTo(0, 0)
  })
}

/** Open one key's page; `box` as in ListPlace. False when he chose to stay. */
export function openKey(id: string, box?: Box | false): boolean {
  if (!mayLeave()) return false
  keepPlace(id, box)
  // The list's own history entry remembers it too, for a Back that comes by way of another view.
  window.history.replaceState({ ...window.history.state, place: { ...state.listPlace! } }, '')
  // And the key's own entry the box, for a Forward to it.
  window.history.pushState({ fromList: true, ...(box ? { box } : {}) }, '', `/keys/${id}`)
  state.keyId = id
  toTop()
  return true
}

/** The own history entry of the replace page and of the push page. It keeps the box its key was opened from, for a Forward straight to it. */
function innerEntry(): { fromKey: true; box?: Box } {
  const box = window.history.state?.box
  return { fromKey: true, ...(box ? { box } : {}) }
}

export function openReplace(): void {
  window.history.pushState(innerEntry(), '', `/keys/${state.keyId}/replace`)
  state.replacing = true
  toTop()
}

export function openPush(env: PushEnv): void {
  window.history.pushState(innerEntry(), '', `/keys/${state.keyId}/push/${env}`)
  state.pushing = env
  toTop()
}

/** From a box straight to the replace page: the key's page is still what is behind it. */
export function openKeyReplace(id: string, box: Box): void {
  if (openKey(id, box)) openReplace()
}

/** Back to the key's page, without adding one to the history when it is what is behind. */
export function closeReplace(): void {
  if (window.history.state?.fromKey) return void window.history.back()
  if (!mayLeave()) return
  window.history.replaceState(null, '', `/keys/${state.keyId}`)
  state.replacing = false
  state.pushing = null
  toTop()
}
/** The push page is left in the same way. */
export const closePush = closeReplace

let leaving = false

/** The address changed under the page: the browser's back or forward. */
export function follow(pathname: string, hash: string): void {
  leaving = false
  const route = routeFrom(pathname, hash)
  // The browser has already gone: a no puts the page's address back.
  const here = route.view === state.view && route.keyId === state.keyId && !!route.replacing === !!state.replacing && (route.pushing ?? null) === state.pushing
  if (!here && !mayLeave()) {
    window.history.pushState(state.replacing || state.pushing ? innerEntry() : null, '', pathNow())
    return
  }
  // Forward from the list to a key again: the list is still on screen, so its place can be kept as on a click.
  const again = state.view === 'home' && !state.keyId ? route.keyId : null
  if (again) keepPlace(again, window.history.state?.box)
  const fromKey = !!state.keyId
  Object.assign(state, { replacing: false, pushing: null }, route)
  // As in `go`: a row he came from is not what he comes back to from there.
  if (route.view !== 'home') state.listPlace = null
  if (route.view === 'home' && !route.keyId && !state.searchNext) {
    // A used one still counts when he comes from the key: he went Forward to it.
    const kept: ListPlace | null = window.history.state?.place ?? null
    const place = kept?.used && !fromKey ? null : kept
    state.listPlace = guessed ? (place ?? state.listPlace) : (state.listPlace ?? place)
    // From one entry of Home to another it stays as it is, and does not open again.
    if (here && state.data) placeUsed()
  }
  if (!here) toTop()
}

/** Back to the list: the browser's back when the list is what is behind, so no page is added to the history. */
export function leaveKey(): void {
  // The second click of a double click comes before the browser has gone back.
  if (leaving) return
  if (window.history.state?.fromList) {
    leaving = true
    window.history.back()
  } else go('home')
}

export const LOAD_FAILED = 'Keystore did not load. Refresh the page. If that does not help, tell your agent.'
export const loadFailed = () => (onComputer() ? 'Keystore did not load. Start it again with npm start, then refresh the page.' : LOAD_FAILED)

/** When the keys were last asked for, whether the answer came or not; the number of that read, and of the one on screen. */
export const lastRead = { at: 0, sent: 0, taken: 0 }

/** `quiet`: nobody asked for this one, so a failure says nothing and leaves the page as it is. */
export async function refresh(quiet = false): Promise<void> {
  const mine = ++lastRead.sent
  lastRead.at = Date.now()
  try {
    const [data, keys, apps] = await Promise.all([
      api.bootstrap(),
      api.keys().then((r) => ({ keys: r.keys, error: null as string | null })).catch((e) => ({ keys: [] as ConsoleKey[], error: e instanceof ApiFailure ? e.message : 'the keys could not load' })),
      api.apps().then((r) => r.apps).catch(() => null),
    ])
    // An answer asked for before the one already taken knows less than it: a key deleted since would come back.
    if (mine < lastRead.taken) return
    // Keys already on screen are not swapped for an error.
    if (keys.error && (state.keys.length || (quiet && state.data))) throw new ApiFailure(keys.error, 0)
    lastRead.taken = mine
    state.data = data
    state.keys = keys.keys
    state.keysError = keys.error
    state.apps = apps ?? data.apps
    state.error = null
  } catch (error) {
    if (mine < lastRead.taken) return
    // After a good load the view stays. Otherwise the full-page error: the Worker's sentence when it answered one, '' when not.
    if (state.data) {
      if (!quiet) toast(loadFailed(), 'bad')
    }
    else state.error = error instanceof ApiFailure && error.status ? error.message : ''
  } finally {
    state.loading = false
  }
}

async function reloadIfGone(error: unknown): Promise<void> {
  if (error instanceof ApiFailure && error.message === KEY_GONE) await refresh()
}

/** Turn the Worker's per-environment answer into one sentence a person can act on. */
export function describe(results: ApiPushResult[]): string {
  const failed = results.filter((result) => !result.ok)
  if (!failed.length) {
    return results.length === 1 ? 'saved to Cloudflare' : `saved to ${results.length} environments`
  }
  return failed.map((result) => `${ENV_LABEL[result.env]}: ${(result.detail ?? 'failed').replace(/\.$/, '')}`).join(' · ')
}

export async function copySecret(
  id: string,
  body: { appId: string; name?: string; label?: string; envs?: string[] },
): Promise<boolean> {
  const name = body.name ?? state.data?.secrets.find((s) => s.id === id)?.name ?? 'The key'
  try {
    const { secret, results } = await api.clone(id, body)
    await refresh()
    const failed = results.filter((result) => !result.ok)
    // The copy exists either way, so the sheet closes: a second try would only find the name taken.
    if (failed.length) toast(`${secret.name} was copied into ${secret.appName}, but not everywhere. ${describe(failed)}`, 'bad')
    else toast(`Copied into ${secret.appName} as ${secret.name}`, 'ok')
    return true
  } catch (error) {
    toast(`${name} was not copied. ${error instanceof ApiFailure ? error.message : 'the copy could not be made'}`, 'bad')
    await reloadIfGone(error)
    return false
  }
}

export async function renameSecret(
  id: string,
  body: { label?: string | null; providerRef?: string | null },
): Promise<boolean> {
  try {
    await api.rename(id, body)
    await refresh()
    toast('name saved', 'ok')
    return true
  } catch (error) {
    toast(error instanceof ApiFailure ? error.message : 'the name could not be saved', 'bad')
    await reloadIfGone(error)
    return false
  }
}

export async function mintToken(name: string, appId: string | null = null): Promise<ApiTokenMinted | null> {
  try {
    const minted = await api.mintToken(name, appId)
    await refresh()
    toast(`Token created for ${name}`, 'ok')
    return minted
  } catch (error) {
    toast(error instanceof ApiFailure ? error.message : 'the token could not be created', 'bad')
    return null
  }
}

/** Whether the token is off. Its row says so at once, also when the read after it fails or brings an older list. */
export async function revokeToken(id: string): Promise<boolean> {
  const at = new Date().toISOString()
  const markOff = () => {
    const token = state.data?.tokens.find((one) => one.id === id)
    if (token) token.revokedAt ??= at
  }
  try {
    await api.revokeToken(id)
    markOff()
    await refresh()
    markOff()
    toast('Token turned off', 'ok')
    return true
  } catch (error) {
    toast(error instanceof ApiFailure ? error.message : 'the token could not be turned off', 'bad')
    return false
  }
}

/** Null when the key is gone; otherwise what Cloudflare or the Worker said, for the sheet to show. */
export async function deleteSecret(secret: ApiSecret, confirm: string): Promise<string | null> {
  try {
    const { deleted, results } = await api.remove(secret.id, confirm)
    if (deleted) toast(`${secret.name} deleted from Cloudflare`, 'ok')
    await refresh()
    return deleted ? null : describe(results)
  } catch (error) {
    await reloadIfGone(error)
    return error instanceof ApiFailure ? error.message : 'the delete failed'
  }
}
