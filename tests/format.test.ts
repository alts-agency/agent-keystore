import { afterEach, describe, expect, it, vi } from 'vitest'
import { relative } from '../src/lib/format'

const NOW = new Date('2026-12-22T12:00:00Z')
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000).toISOString()

describe('relative times', () => {
  afterEach(() => vi.useRealTimers())

  it.each([
    [10, 'just now'],
    [60, '1 minute ago'],
    [5 * 60, '5 minutes ago'],
    [3600, '1 hour ago'],
    [3 * 3600, '3 hours ago'],
    [86400, '1 day ago'],
    [2 * 86400, '2 days ago'],
    [30 * 86400, '1 month ago'],
    [90 * 86400, '3 months ago'],
    [365 * 86400, '1 year ago'],
    [800 * 86400, '2 years ago'],
  ])('says %i seconds as "%s"', (seconds, words) => {
    vi.useFakeTimers({ now: NOW })
    expect(relative(ago(seconds))).toBe(words)
  })

  it('keeps never and unknown', () => {
    expect(relative(null)).toBe('never')
    expect(relative('nonsense')).toBe('unknown')
  })
})
