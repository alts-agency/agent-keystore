import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusIsFree } from '../src/lib/focus'
import { commonShift, openAt } from '../src/lib/inview'

// An ask comes by itself. Its box takes the focus only when nothing has it, or what Anna types elsewhere lands in a masked box.
describe('whether a card may take the focus', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** An element that matches these selectors. */
  const at = (...selectors: string[]) => ({ matches: (selector: string) => selectors.includes(selector) }) as unknown as HTMLElement
  const free = (active: HTMLElement | null, own: HTMLElement[] = [], top = 300) => {
    // A window of 900 whose header ends at 86.
    vi.stubGlobal('window', { innerHeight: 900 })
    vi.stubGlobal('document', { body, activeElement: active, querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 86 }) }) })
    const card = { contains: (one: HTMLElement) => own.includes(one) }
    return focusIsFree({ closest: () => card, getBoundingClientRect: () => ({ top, bottom: top + 48 }) } as unknown as HTMLElement)
  }
  const body = at('body')

  it('takes it from the page, its heading and its own card', () => {
    const heading = at('h2')
    expect([free(null), free(body), free(at('h1')), free(heading, [heading])]).toEqual([true, true, true, true])
  })

  it('leaves it on the search box, a row, another card and a menu entry pressed before', () => {
    expect([at('input'), at('button'), at('h2'), at('nav [data-view=home]')].map((one) => free(one))).toEqual([false, false, false, false])
  })

  it('takes it only when it is on screen: not above the view, under the header or below the window', () => {
    const heading = at('h2')
    expect([-6055, 60, 880].map((top) => free(body, [], top))).toEqual([false, false, false])
    expect(free(heading, [heading], -6055)).toBe(false)
    expect([86, 852].map((top) => free(body, [], top))).toEqual([true, true])
  })
})

// Home shares its scroller with the page before it, which may have been scrolled down.
describe('where Home opens', () => {
  afterEach(() => vi.unstubAllGlobals())
  const open = (place: Parameters<typeof openAt>[1], listed = true) => {
    const page = vi.fn()
    const main = vi.fn()
    const row = { focus: vi.fn(), scrollIntoView: vi.fn() }
    vi.stubGlobal('window', { scrollTo: page })
    openAt({ querySelector: () => (listed ? row : null), closest: () => ({ scrollTo: main }) } as unknown as HTMLElement, place)
    return { main: main.mock.calls, page: page.mock.calls, focused: row.focus.mock.calls.length }
  }

  it('is its top, where the asks are', () => {
    expect(open(null)).toEqual({ main: [[0, 0]], page: [[0, 0]], focused: 0 })
  })

  it('is the row he comes back to, and the top when that key is gone', () => {
    const place = { id: 'a', top: 300, y: 40 }
    expect(open(place)).toEqual({ main: [[0, 300]], page: [[0, 40]], focused: 1 })
    expect(open(place, false)).toEqual({ main: [[0, 0]], page: [[0, 0]], focused: 0 })
  })
})

describe('how far the rows on screen moved', () => {
  const shift = (before: Record<string, number>, after: Record<string, number>) => commonShift(new Map(Object.entries(before)), new Map(Object.entries(after)))

  it('is what a row added above, or an ask, pushed them', () => {
    expect(shift({ a: 100, b: 180, c: 260 }, { new: 20, a: 180, b: 260, c: 340 })).toBe(80)
  })

  it('is not that of a row that went elsewhere, or is gone', () => {
    expect(shift({ a: 100, b: 180, c: 260 }, { a: -4000, b: 180, c: 260 })).toBe(0)
    expect(shift({ a: 100, b: 180, c: 260 }, { b: 100.2, c: 180.2 })).toBe(-80)
    expect(shift({ a: 100, b: 180 }, { a: 5000, b: 180 })).toBe(0)
  })

  it('is nothing when no row is left', () => {
    expect(shift({ a: 100 }, {})).toBe(0)
    expect(shift({}, { a: 100 })).toBe(0)
  })
})
