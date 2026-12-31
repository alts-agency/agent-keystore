import { describe, expect, it } from 'vitest'
import { squareInWords, tipAt } from '../src/lib/tip'

describe('which square has the words', () => {
  it('is the one Tab just reached, though the mouse rests on another', () => {
    const words = squareInWords()
    words.over('100')
    words.moved()
    expect(words.shown.value).toBe('100')
    words.focus('101')
    expect(words.shown.value).toBe('101')
    // The page scrolls to the focus: the mouse at rest is over another square, but did not move.
    words.focus(null)
    words.focus('102')
    words.over('140')
    expect(words.shown.value).toBe('102')
  })

  it('is the one pointed at once the mouse moves, and the focused one again when it leaves', () => {
    const words = squareInWords()
    words.focus('101')
    words.over('100')
    words.moved()
    expect(words.shown.value).toBe('100')
    words.over(null)
    expect(words.shown.value).toBe('101')
    words.focus(null)
    expect(words.shown.value).toBeNull()
  })
})

describe('where the words stand', () => {
  const panel = { left: 16, right: 304, top: -500, bottom: 900 }
  const at = (left: number, top: number, height: number, view = { top: 190, bottom: 568 }) => tipAt({ left, right: left + 26, top, bottom: top + 26 }, { width: 288, height }, panel, view)

  it('is above the square, else under it', () => {
    expect(at(33, 420, 57).top).toBe(355)
    expect(at(33, 200, 57).top).toBe(234)
  })

  it('is in the window for every square on screen, however long the words', () => {
    for (const view of [{ top: 190, bottom: 568 }, { top: 0, bottom: 256 }])
      for (let top = view.top; top + 26 <= view.bottom; top++)
        for (const height of [57, 194, 370, 600]) {
          const tip = at(278, top, height, view)
          expect([tip.left >= 16, tip.left + 288 <= 304, tip.top >= view.top, tip.top + Math.min(height, tip.room) <= view.bottom], `${top} ${height}`).toEqual([true, true, true, true])
        }
  })

  it('goes with a square that is scrolled away', () => {
    expect(at(33, 700, 57).top).toBe(635)
    expect(at(33, 20, 57).top).toBe(-45)
  })
})
