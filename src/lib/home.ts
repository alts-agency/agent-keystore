import { CircleQuestionMark, type LucideIcon } from 'lucide-vue-next'
import { KEPT, testWord, projectsByKeys, type Kept, type KeyRow } from './keys'
import { joined } from './saving'
import type { ConsoleKey } from './console-types'

// Home's panel, without a browser: one square per key, what its colour says, and what its icons say about where the key is.
export const SQUARE_STATES = ['works', 'untested', 'refused'] as const
export type SquareState = (typeof SQUARE_STATES)[number]
export const STATE_WORD: Record<SquareState, string> = { works: 'Working', untested: testWord('unverified'), refused: testWord('refused') }

export interface Square {
  key: ConsoleKey
  /** What the key is: what it does, else its name. */
  what: string
  state: SquareState
  /** The state as words; a grey square also says when the provider did not answer. */
  words: string
  /** Where the key is: each place once, its icons in the square, and the places in words. */
  kept: Kept[]
  icons: LucideIcon[]
  place: string
}

/** The icons of a square in these places: a key only on the desktop has none, and one without a place is not taken for it. */
function iconsOf(kept: Kept[]): LucideIcon[] {
  if (!kept.length) return [CircleQuestionMark]
  return kept.length === 1 && kept[0]!.id === 'desktop' ? [] : kept.map(({ icon }) => icon)
}

/** Also the top of the key's own page. */
export function square({ key, what, kept, test: { state: verdict } }: KeyRow): Square {
  const state = verdict === 'works' || verdict === 'refused' ? verdict : 'untested'
  return {
    key,
    what: what || key.key,
    state,
    words: verdict === 'no_answer' ? testWord(verdict) : STATE_WORD[state],
    kept,
    icons: iconsOf(kept),
    place: joined(kept.map(({ label }) => label)) || 'no place recorded',
  }
}

/** Worked out once per load of the keys; a pressed number only filters it. */
export function homePanel(rows: KeyRow[]) {
  const squares = rows.map(square)
  return {
    squares,
    projects: projectsByKeys(rows).map((project) => ({ ...project, squares: squares.filter((one) => one.key.app === project.id) })),
    /** Each place that has a key, with the icon of a square there; a key in two places counts in both. */
    legend: KEPT.map((kept) => ({ label: kept.label, icon: iconsOf([kept])[0], keys: squares.filter((one) => one.kept.includes(kept)).length })).filter(({ keys }) => keys),
  }
}
export type HomePanel = ReturnType<typeof homePanel>

/** The three numbers, of all keys. */
export const stateCounts = ({ squares }: HomePanel): { state: SquareState; keys: number }[] =>
  SQUARE_STATES.map((state) => ({ state, keys: squares.filter((one) => matches(one, state)).length }))

export const matches = (one: Square, state: SquareState | null): boolean => !state || one.state === state

/** What stands beside a square and in its name: the state, then the place. */
export const squareWords = ({ words, place }: Square): string => `${words}, ${place}`
