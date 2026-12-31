import { reactive } from 'vue'
import { onComputer } from './computer'

// The laptop's console door (contract v3): 127.0.0.1:47802, called from this page in the owner's browser. No cookies. A value goes
// to /console/save once and is not kept here. VITE_LAPTOP_URL points a test build at a fake; the default is the real listener.
// The page may call no other address than the one in `public/_headers` (connect-src).
// The console of a computer's own Keystore never calls the door: its `saveFile` goes to its own address.
const BASE = (import.meta.env.VITE_LAPTOP_URL as string | undefined) ?? 'http://127.0.0.1:47802'

async function post(url: string, body: unknown, ms: number): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    mode: 'cors',
    credentials: 'omit',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms),
  })
}

/** What the laptop said it can do when it was last asked. */
export const laptop = reactive({ canDelete: false })
let asked = 0
let heard = 0

/** Tell the laptop a console page is open (and whether the owner can see it), and hear what it can do. A failure is a no, quietly. Resolves whether it answered. */
export async function alive(visible: boolean): Promise<boolean> {
  if (onComputer()) return false
  const mine = ++asked
  const res = await post(BASE + '/console/alive', { visible }, 2000).catch(() => null)
  const out = (res?.ok ? await res.json().catch(() => null) : null) as { can?: unknown } | null
  // Of two asked at once the later one counts.
  if (mine < heard) return !!res
  heard = mine
  laptop.canDelete = Array.isArray(out?.can) && out.can.includes('delete')
  return !!res
}

export const UNREACHABLE = 'Keystore cannot reach your laptop, so nothing was saved. What you pasted is still here.'

/** The same for a computer's own Keystore. The save may have begun, so it does not say that nothing was saved. */
const NO_ANSWER = 'Keystore did not answer. Start it again with npm start, then save again. What you pasted is still here.'

/** Hand the value to the laptop, or to a computer's own Keystore. Resolves null when the save started, else one sentence. */
export async function saveFile(requestId: string, value: string): Promise<string | null> {
  if (onComputer()) return saveHere(requestId, value)
  let res: Response
  try {
    res = await post(BASE + '/console/save', { request_id: requestId, value }, 120_000)
  } catch {
    return UNREACHABLE
  }
  const out = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
  if (!res.ok || out?.ok === false) return out?.error ?? 'The laptop did not accept the save.'
  return null
}

/** Only a plain `ok` is a yes: an answer that broke off says nothing of the save. */
async function saveHere(requestId: string, value: string): Promise<string | null> {
  const res = await post(`/api/requests/${encodeURIComponent(requestId)}/save`, { value }, 120_000).catch(() => null)
  if (!res) return NO_ANSWER
  const out = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
  if (res.ok && out?.ok === true) return null
  return out?.error || 'Keystore did not confirm the save.'
}

export const NOT_REACHED = 'Keystore cannot reach your laptop, so nothing was deleted.'
export const NOT_CONFIRMED = 'The laptop did not confirm the delete.'

/** Orders this page made and has not handed over: only of these is it certain that the laptop deletes nothing. */
const unsent = new Set<string>()

/**
 * Hand the laptop an order to delete a key's files. Resolves null when it says they are gone, else one sentence. A call that
 * fails does not tell whether the laptop got it, so it is asked first whether it is there. `made`: the order is new, not one
 * that was open already and may have been handed over before, also by this page before a reload.
 */
export async function deleteFiles(deleteId: string, made: boolean): Promise<string | null> {
  if (made) unsent.add(deleteId)
  if (!(await alive(true))) return unsent.has(deleteId) ? NOT_REACHED : NOT_CONFIRMED
  unsent.delete(deleteId)
  const res = await post(BASE + '/console/delete', { delete_id: deleteId }, 120_000).catch(() => null)
  const out = (await res?.json().catch(() => null)) as { ok?: unknown; error?: unknown } | null | undefined
  if (res?.ok && out?.ok === true) return null
  return typeof out?.error === 'string' && out.error.trim() ? out.error : NOT_CONFIRMED
}

export interface LaptopProgress {
  done?: number
  steps?: string[]
  state?: 'saving' | 'saved' | 'failed'
  error?: string | null
}

export async function progress(requestId: string): Promise<LaptopProgress | null> {
  if (onComputer()) return null
  try {
    const res = await fetch(BASE + '/console/progress/' + encodeURIComponent(requestId), { mode: 'cors', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(2000) })
    if (!res.ok) return null
    const out = (await res.json()) as { progress?: LaptopProgress } & LaptopProgress
    return { ...out, ...out.progress }
  } catch {
    return null
  }
}
