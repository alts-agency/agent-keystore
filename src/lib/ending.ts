import { whatItIs } from '../../shared/expiry'
import type { ApiSecret } from '../../shared/types'
import type { ConsoleKey } from './console-types'
import { replaceable } from './keypage'
import type { KeyRow } from './keys'

// Home's box of the keys that end soon, without a browser: which keys, in what order, what it says, and where the focus goes.

/** So many rows are shown until he asks for all. */
export const FIRST = 5

export interface EndingRow {
  key: ConsoleKey
  what: string
  project: string
  /** The end in the words the search row uses. */
  ends: string
  /** Which key a button is for. */
  named: string
  /** The replace page can save it. */
  replace: boolean
}

/** Soonest end first. A refused key has its card, which is the stronger of the two. */
export function endingRows(rows: KeyRow[], refused: ReadonlySet<string>, secrets: ApiSecret[]): EndingRow[] {
  const byId = new Map(secrets.map((secret) => [secret.id, secret]))
  return rows
    .filter(({ key, expiry }) => expiry.warn && !refused.has(key.id))
    .map(({ key, project, expiry, endsAt }) => {
      const what = whatItIs(key.details) ?? key.key
      return { at: endsAt, row: { key, what, project, ends: expiry.text, named: `${what}, ${project}`, replace: replaceable(key, byId.get(key.id) ?? null) } }
    })
    .sort((a, b) => a.at - b.at || a.row.what.localeCompare(b.row.what) || a.row.key.key.localeCompare(b.row.key.key))
    .map(({ row }) => row)
}

/** Counts every key of the box, also those not shown. */
export function endingHeading(rows: EndingRow[]): string {
  const one = rows.length === 1
  const ended = rows.every((row) => row.ends.startsWith('Expired'))
  return `${rows.length} ${one ? 'key' : 'keys'} ${ended ? (one ? 'has ended' : 'have ended') : one ? 'ends soon' : 'end soon'}`
}

/**
 * The second click of a double click, or Enter held down. `Show all` puts a row under the pointer and the focus on it, and such an
 * event is not his press of that row.
 */
export const isEcho = (event: { detail: number; key?: string; repeat?: boolean }): boolean => event.detail > 1 || (event.key === 'Enter' && !!event.repeat)

export const endingShown = (rows: EndingRow[], all: boolean): EndingRow[] => (all ? rows : rows.slice(0, FIRST))

/**
 * Where the focus goes when the row that held it has left: the row that now stands in its place, one that was not shown before
 * included, else the page's heading (null). Never the search box: a Ctrl+V meant for an ask would show the key in it.
 */
export function endingNext(before: string[], left: string, now: string[]): string | null {
  const above = before.slice(0, before.indexOf(left)).filter((id) => now.includes(id)).at(-1)
  return now[above === undefined ? 0 : now.indexOf(above) + 1] ?? null
}
