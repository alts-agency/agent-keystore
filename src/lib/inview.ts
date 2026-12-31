import { nextTick } from 'vue'
import type { ListPlace } from './store'

// What of the page is on screen, and keeping it there while something is added above it.

/** The page shows under its header, which stays on top while the rest scrolls. */
export function view(): { top: number; bottom: number } {
  return { top: Math.max(0, document.querySelector('main header')?.getBoundingClientRect().bottom ?? 0), bottom: window.innerHeight }
}

/**
 * Home as it opens: at its top, where the asks are, or on the row he comes back to with the list where it was. It is called
 * before a card's box looks whether it is on screen.
 */
export function openAt(root: HTMLElement, place: ListPlace | null): void {
  // In a box a row's first button opens the key. A row that has left it is found as its square.
  const row = place && ((place.box && root.querySelector<HTMLElement>(`[data-${place.box === 'ending' ? 'ending' : 'unused'}="${place.id}"] button`)) || root.querySelector<HTMLElement>(`[data-key="${place.id}"]`))
  row?.focus({ preventScroll: true })
  root.closest('main')?.scrollTo(0, row ? place.top : 0)
  window.scrollTo(0, row ? place.y : 0)
  // An ask that came or went meanwhile has moved the list.
  row?.scrollIntoView({ block: 'nearest' })
}

/** The whole of it is on screen. */
export function inView(el: HTMLElement): boolean {
  const at = el.getBoundingClientRect()
  const { top, bottom } = view()
  return at.top >= top && at.bottom <= bottom
}

/**
 * How far most of the rows moved. A row that went to another place by itself does not count for the others; of two moves as
 * common the smaller one is taken.
 */
export function commonShift(before: Map<string, number>, after: Map<string, number>): number {
  const votes = new Map<number, number>()
  for (const [id, top] of before) {
    const now = after.get(id)
    if (now !== undefined) votes.set(Math.round(now - top), (votes.get(Math.round(now - top)) ?? 0) + 1)
  }
  return [...votes].sort(([a, n], [b, m]) => m - n || Math.abs(a) - Math.abs(b))[0]?.[0] ?? 0
}

/**
 * Called before the page is redrawn: the rows on screen are where they were once it is. At the very top nothing is held, so
 * that what comes there is seen. The browser's own holding is off meanwhile: it follows one row, also to a new place.
 * `card`: the one he is in, if it stays. While it is on screen it is held in place of the rows, so that no other comes where it was.
 */
export async function holdRows(root: HTMLElement, card: HTMLElement | null = null): Promise<void> {
  const main = root.closest<HTMLElement>('main')
  // On a low window the whole page scrolls.
  const scroller = main && getComputedStyle(main).overflowY !== 'visible' ? main : document.documentElement
  if (!scroller.scrollTop) return
  const named = ({ dataset }: HTMLElement) => dataset.key ?? (dataset.unused ? `unused ${dataset.unused}` : `ending ${dataset.ending}`)
  const tops = () => new Map([...root.querySelectorAll<HTMLElement>('[data-key], [data-unused], [data-ending]')].map((row) => [named(row), row.getBoundingClientRect()] as const))
  const { top, bottom } = view()
  const seen = new Map([...tops()].filter(([, at]) => at.bottom > top && at.top < bottom).map(([id, at]) => [id, at.top]))
  const at = card?.getBoundingClientRect()
  const his = card && at && at.bottom > top && at.top < bottom ? card : null
  // Its place without its motion: a card that is pushed down is still drawn where it was.
  const was = his?.offsetTop
  scroller.style.overflowAnchor = 'none'
  await nextTick()
  scroller.scrollTop += his ? his.offsetTop - was! : commonShift(seen, new Map([...tops()].map(([id, at]) => [id, at.top])))
  requestAnimationFrame(() => requestAnimationFrame(() => (scroller.style.overflowAnchor = '')))
}
