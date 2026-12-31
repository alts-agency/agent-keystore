import { reactive, ref } from 'vue'
import { whatItIs, whoReads } from '../../shared/expiry'
import { inSameFile } from '../../shared/samefile'
import { KEY_GONE, type ApiSecret } from '../../shared/types'
import { api, ApiFailure } from './api'
import type { ConsoleKey } from './console-types'
import type { KeyRow } from './keys'
import { deleteFiles, laptop } from './laptop'
import { saves } from './saving'
import { deleteSecret, lastRead, refresh, state } from './store'

// Home's box of the keys nothing uses, without a browser: which keys, what a row says, and how a delete goes. What runs,
// failed or is done lives here, so that hiding the box does not lose it or let a second press through.

/** `held`: he has not left Home since it failed, so its row stays also when the laptop no longer answers. */
type End = 'runs' | 'done' | { said: string; held: boolean }
const ends = reactive(new Map<string, End>())
const open = ref<string | null>(null)
const failed = (said: string): End => ({ said, held: true })

/** How a key is deleted whole. */
interface Way {
  where: string
  remove: () => Promise<End>
}
/**
 * Every place is a file the laptop can delete and check for a change, and no other key is in it. `pushFailed` is the one sign
 * that Cloudflare holds a file key too when no place says so. The Worker refuses an order for any other.
 */
const onlyFiles = (key: ConsoleKey, keys: ConsoleKey[]): boolean =>
  !key.pushFailed && key.places.length > 0 && key.places.every((p) => p.kind === 'file' && p.machine === 'desktop' && !!p.fingerprint) &&
  !keys.some((other) => other.id !== key.id && other.places.some((there) => key.places.some((p) => inSameFile(p, there))))
function wayOf(key: ConsoleKey, secret: ApiSecret | undefined, keys: ConsoleKey[]): Way | null {
  if (key.where === 'file') {
    const end = ends.get(key.id)
    // A row he is busy with does not go when the laptop is slow to answer, and one that says how it ended says it to the end.
    const busy = end === 'runs' || (typeof end === 'object' && end.held)
    const offered = (laptop.canDelete || open.value === key.id) && onlyFiles(key, keys)
    return busy || offered ? { where: 'file on the desktop', remove: () => saves.during(() => removeFiles(key)) } : null
  }
  // This delete leaves a copy anywhere else where it is, so a key that has one is not offered.
  if (secret && key.places.every((p) => p.machine === 'cloudflare')) return { where: 'Cloudflare', remove: () => removeSecret(secret) }
  return null
}

export interface UnusedRow {
  key: ConsoleKey
  what: string
  /** The project and where the key is. */
  under: string
  /** Who reads it, when that says more than `nothing`: a key may be kept for later. */
  kept: string | null
  /** Which key a button is for. */
  named: string
  way: Way
}

/** Only the description says that nothing uses a key. A key deleted here is out at once, also before the next read. */
export function unusedRows(rows: KeyRow[], secrets: ApiSecret[]): UnusedRow[] {
  const byId = new Map(secrets.map((secret) => [secret.id, secret]))
  const keys = rows.map((row) => row.key)
  return rows.flatMap(({ key, project }) => {
    const reads = whoReads(key.details)
    const way = wayOf(key, byId.get(key.id), keys)
    if (!reads || !/^nothing/i.test(reads) || !way || ends.get(key.id) === 'done') return []
    const what = whatItIs(key.details) ?? key.key
    return [{ key, what, under: `${project}, ${way.where}`, kept: /^nothing[\s.]*$/i.test(reads) ? null : reads, named: `${what}, ${project}`, way }]
  })
}

export const unusedHeading = (keys: number): string => (keys === 1 ? 'Nothing uses this key' : `Nothing uses these ${keys} keys`)

const UNSURE = 'It is not known how the delete ended, because Keystore did not answer.'
const CHANGED = 'The key was changed meanwhile, so it stays.'
const onList = (id: string) => state.keys.find((key) => key.id === id)

/** A key in Cloudflare: its end is what the delete answered, else what the reads say that landed since it was asked. */
async function removeSecret(secret: ApiSecret): Promise<End> {
  const asked = lastRead.sent
  const said = await deleteSecret(secret, secret.name)
  if (said === null || said === KEY_GONE) return 'done'
  const landed = () => lastRead.taken > asked
  const listed = () => !!onList(secret.id)
  // A read that ran beside the delete may still list a key that is gone by now.
  if (!landed() || listed()) await refresh(true)
  if (!landed()) return failed(UNSURE)
  return listed() ? failed(said) : 'done'
}

/**
 * A key in files: the owner's order, which the laptop carries out. Its word is no proof either way: a file that was replaced
 * meanwhile stays though it says ok, and its report may have been taken though its answer was lost. The list decides.
 */
async function removeFiles({ id }: ConsoleKey): Promise<End> {
  let order: { id: string; made: boolean }
  try {
    order = await api.orderDelete(id)
  } catch (error) {
    const said = error instanceof ApiFailure ? error.message : 'the delete failed'
    if (said !== KEY_GONE) return failed(said)
    await refresh(true)
    return 'done'
  }
  const asked = lastRead.sent
  const said = await deleteFiles(order.id, order.made)
  const ended = lastRead.sent
  await refresh(true)
  const key = onList(id)
  if (lastRead.taken > asked && !key) return 'done'
  // A read that ran beside the delete does not prove that the key stayed.
  if (lastRead.taken <= ended || !key) return failed(UNSURE)
  return failed(said ?? CHANGED)
}

export const unused = {
  phase: (id: string): 'shut' | 'open' | 'runs' => (ends.get(id) === 'runs' ? 'runs' : open.value === id ? 'open' : 'shut'),
  fault(id: string): string | null {
    const end = ends.get(id)
    return typeof end === 'object' ? end.said : null
  },
  /** Opening a row shuts the one that was open. */
  open: (id: string): void => void (open.value = id),
  shut: (): void => void (open.value = null),
  /** The second press. */
  async remove({ key: { id }, way }: UnusedRow): Promise<void> {
    if (unused.phase(id) !== 'open') return
    unused.shut()
    ends.set(id, 'runs')
    ends.set(id, await way.remove())
  },
  /**
   * Where the focus goes when the row that held it has left: the next row, else the search box after his own delete. A row
   * that left by itself gives it to the heading, or a Ctrl+V meant for an ask would show the key in the search box.
   */
  next(before: string[], left: string, now: string[]): { row: string } | 'search' | 'heading' {
    const row = before.slice(before.indexOf(left) + 1).find((id) => now.includes(id))
    if (row) return { row }
    const end = ends.get(left)
    return end === 'runs' || end === 'done' ? 'search' : 'heading'
  },
  /** He leaves Home. What failed is no longer held, but is still said while its row is there. */
  leave(): void {
    for (const end of ends.values()) if (typeof end === 'object') end.held = false
  },
  reset(): void {
    ends.clear()
    unused.shut()
  },
}
