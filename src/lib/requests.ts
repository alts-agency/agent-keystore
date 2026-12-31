import { computed, reactive, ref } from 'vue'
import { api, ApiFailure } from './api'
import { onComputer } from './computer'
import { alive } from './laptop'
import { pause, repeat, stale } from './pace'
import { lastRead, refresh, state as store } from './store'
import { saveOnDesktop, saves, saveWords, valueFault } from './saving'
import { forget, valueOf } from './typed'
import type { DeskRequest, ReplaceGroup } from './request-types'

// The console's key requests: the Worker's list (/api/requests) polled while the page is open, plus what only this page knows
// (a file save is in flight on the laptop). A typed value lives in typed.ts memory and is dropped when its request ends.
const list = ref<DeskRequest[]>([])
const groups = ref<ReplaceGroup[]>([])
const skew = ref(0)
const now = ref(Date.now() / 1000)
const loaded = ref(false)
const lost = ref(false)
const gone = reactive(new Set<string>())
/** What this page knows of a new key's save and the Worker's row does not say yet. */
const local = reactive<Record<string, Pick<DeskRequest, 'state' | 'progress' | 'error'>>>({})
const over = (state: DeskRequest['state']) => state === 'saved' || state === 'cancelled' || state === 'expired'
const seen = new Map<string, string>()
/** A save this page saw end, with the last read of the keys asked for before that. */
const savedAfter = new Map<string, number>()
/** Saved, but the keys on this page were read before that: what they say of the place is about the value it replaced. */
export const unread = (r: DeskRequest): boolean => lastRead.taken <= (savedAfter.get(r.id) ?? -1)
let misses = 0
let lastOpen = 0

const visible = computed(() =>
  list.value
    .filter((r) => !gone.has(r.id))
    .map((r) => {
      const l = local[r.id]
      return l && !over(r.state) ? { ...r, ...l, progress: l.progress ?? r.progress } : r
    }),
)
const serverNow = computed(() => now.value + skew.value)

let sent = 0
let taken = 0

/** Whether the list was read. */
export async function poll(): Promise<boolean> {
  const mine = ++sent
  try {
    const s = await api.requests()
    // A list asked for before the one already taken knows less than it.
    if (mine < taken) return true
    taken = mine
    skew.value = s.now - Date.now() / 1000
    list.value = s.requests
    groups.value = s.groups
    let changed = false
    for (const r of s.requests) {
      // What was pasted stays until the save has succeeded or the ask ended.
      if (over(r.state)) {
        forget(r.id)
        delete local[r.id]
      }
      // An ask that ended changes what the console lists, History included.
      // Not on the first list: the page has just loaded all of it.
      if (loaded.value && ['saved', 'expired', 'cancelled'].includes(r.state) && seen.get(r.id) !== r.state) {
        changed = true
        if (r.state === 'saved') savedAfter.set(r.id, lastRead.sent)
      }
      seen.set(r.id, r.state)
    }
    for (const id of [...seen.keys()]) {
      if (s.requests.some((r) => r.id === id)) continue
      forget(id)
      delete local[id]
      seen.delete(id)
      // Until the keys were read again it still counts: a card may outlive the row.
      if (lastRead.taken > (savedAfter.get(id) ?? -1)) savedAfter.delete(id)
    }
    for (const id of [...gone]) if (!s.requests.some((r) => r.id === id)) gone.delete(id)
    misses = 0
    lost.value = false
    loaded.value = true
    if (changed) void refresh()
    return true
  } catch (error) {
    if (++misses >= 3) lost.value = true
    if (error instanceof ApiFailure && error.status === 404) loaded.value = true
    return false
  }
}

/** Save a new key. Resolves to a sentence when nothing was sent on; else the card's state says how it went. */
async function save(r: DeskRequest): Promise<string | null> {
  const value = valueOf(r.id, r.fields[0]!.name).trim()
  const fault = valueFault(value)
  if (fault) return fault
  const before = local[r.id]
  local[r.id] = { state: 'saving', progress: null, error: null }
  if (r.where === 'cloudflare') {
    try {
      await api.saveRequest(r.id, { [r.fields[0]!.name]: value })
    } catch (error) {
      delete local[r.id]
      return saveWords(error instanceof ApiFailure ? error.message : 'the save did not start')
    }
    delete local[r.id]
  } else {
    const look = async () => {
      await poll()
      return list.value.find((one) => one.id === r.id)
    }
    const out = await saveOnDesktop(r.id, value, look, (said) => {
      if (local[r.id] && said.steps?.length) local[r.id] = { state: 'saving', error: null, progress: { done: said.done ?? 0, steps: said.steps } }
    })
    // A computer's own Keystore answers when the save has ended, while the row may say `saving` for minutes: what the answer
    // said stays on the card, with the box.
    if (out.untouched && !onComputer()) {
      if (before) local[r.id] = before
      else delete local[r.id]
      return out.error ?? null
    }
    if (out.state === 'failed') local[r.id] = { state: 'failed', progress: null, error: out.error ?? null }
    else delete local[r.id]
  }
  await poll()
  return null
}

export const actions = {
  save: (r: DeskRequest) => saves.during(() => save(r)),
  async cancel(id: string) {
    forget(id)
    delete local[id]
    await api.cancelRequest(id).catch(() => {})
    await poll()
  },
  /** A failed or run-out ask is put away. One only this page calls failed is still open for the Worker, so it is cancelled. */
  async dismiss(id: string) {
    forget(id)
    delete local[id]
    const state = list.value.find((r) => r.id === id)?.state
    gone.add(id)
    await (state === 'failed' || state === 'expired' ? api.dismissRequest(id) : api.cancelRequest(id)).catch(() => {})
  },
  leave(id: string) {
    forget(id)
    gone.add(id)
  },
}

/** The keys on screen are read again when they are old, but not under a save, this tab's or another's. */
function freshen(inFront: boolean): void {
  const saving = saves.running() || visible.value.some((r) => r.state === 'saving')
  if (!store.loading && !saving && stale(lastRead.at, inFront, Date.now())) void refresh(true)
}

let started = false
/**
 * Poll the list (seldom while no ask is open). Every 5 s and when visibility changes, tell the laptop a console page is
 * open (not on a computer's own Keystore) and look whether the keys are old: a page that stays in front hears no event.
 */
export function startRequests(): void {
  if (started) return
  started = true
  const { run, wake } = repeat(async () => {
    await poll()
    // A failed ask ends only by the owner's hand, so it does not count as open: left alone it would be asked for all day.
    const open = visible.value.some((r) => r.state === 'waiting' || r.state === 'saving')
    if (open) lastOpen = Date.now()
    return pause(open, document.visibilityState === 'visible', lastOpen, Date.now(), misses > 0)
  })
  run()
  window.setInterval(() => (now.value = Date.now() / 1000), 250)
  const ping = () => {
    const inFront = document.visibilityState === 'visible'
    void alive(inFront)
    freshen(inFront)
  }
  ping()
  window.setInterval(ping, 5000)
  document.addEventListener('visibilitychange', () => {
    ping()
    if (document.visibilityState === 'visible') wake()
  })
  // The laptop brings this page forward when an agent asks: ask at once, and start the next pause from now.
  window.addEventListener('focus', wake)
}

export const requests = { rows: list, groups, visible, serverNow, loaded, lost }
