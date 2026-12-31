import { afterEach, describe, expect, it, vi } from 'vitest'
import { pause, repeat } from '../src/lib/pace'

// How long the page waits before it asks the Worker for the requests again.
describe('the pause between two asks', () => {
  const NOW = 1_000_000

  it('is a second while an ask is open, in front or behind', () => {
    expect(pause(true, true, 0, NOW)).toBe(1000)
    expect(pause(true, false, 0, NOW)).toBe(1000)
  })

  it('stays a second for a minute after the last one ended', () => {
    expect(pause(false, true, NOW - 59_000, NOW)).toBe(1000)
    expect(pause(false, false, NOW - 59_000, NOW)).toBe(1000)
  })

  it('is then 5 seconds in front and 60 behind', () => {
    expect(pause(false, true, NOW - 60_000, NOW)).toBe(5_000)
    expect(pause(false, false, 0, NOW)).toBe(60_000)
  })

  it('after a call that failed is at most 2 seconds with an ask open, 5 otherwise', () => {
    expect(pause(true, false, 0, NOW, true)).toBeLessThanOrEqual(2000)
    expect(pause(false, false, 0, NOW, true)).toBe(5_000)
    expect(pause(false, true, 0, NOW, true)).toBe(5_000)
  })
})

describe('asking again, and coming to the front', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A page whose calls take `takes` ms and ask for the next one after 60 s. */
  function page(takes: number) {
    vi.useFakeTimers()
    const calls = vi.fn()
    const asking = repeat(async () => {
      calls()
      await new Promise((resolve) => setTimeout(resolve, takes))
      return 60_000
    })
    asking.run()
    return { calls, asking }
  }

  it('asks again after the pause the call answered', async () => {
    const { calls } = page(10)
    await vi.advanceTimersByTimeAsync(60_009)
    expect(calls).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveBeenCalledTimes(2)
  })

  it('makes one call for the two events of one coming to the front, though a call was just made', async () => {
    const { calls, asking } = page(10)
    await vi.advanceTimersByTimeAsync(200)
    asking.wake()
    asking.wake()
    await vi.advanceTimersByTimeAsync(100)
    expect(calls).toHaveBeenCalledTimes(2)
  })

  it('does not lose a wake that comes while a call is about to end', async () => {
    const { calls, asking } = page(100)
    await vi.advanceTimersByTimeAsync(90)
    asking.wake()
    await vi.advanceTimersByTimeAsync(100)
    expect(calls).toHaveBeenCalledTimes(2)
  })
})

// Home stays open for days: the keys on it are read again by themselves, on the page's own clock.
describe('the keys on an open page', () => {
  const MINUTE = 60_000
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  /** The clock goes on without the page's every tick, then the page looks at it twice. */
  const later = (ms: number) => {
    vi.setSystemTime(Date.now() + ms - 10_000)
    return wait(10_000)
  }
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** The console as it opens, with one key, the last read so long ago; `asks` are the requests the Worker lists. */
  async function open(age: number, visibilityState = 'visible', asks: unknown[] = []) {
    vi.resetModules()
    const { toast } = await import('vue-sonner')
    const { api, ApiFailure } = await import('../src/lib/api')
    const { startRequests } = await import('../src/lib/requests')
    const { saves } = await import('../src/lib/saving')
    const { lastRead, refresh, state } = await import('../src/lib/store')
    vi.useFakeTimers()
    const heard: Record<string, () => void> = {}
    const page = { visibilityState, addEventListener: (name: string, does: () => void) => void (heard[name] = does) }
    vi.stubGlobal('document', page)
    // The countdown's four ticks a second have no part in this and make the made-up clock slow.
    vi.stubGlobal('window', { setInterval: (does: () => void, ms: number) => ms >= 1000 && setInterval(does, ms), addEventListener: () => {} })
    vi.stubGlobal('fetch', async () => new Response('{}'))
    vi.spyOn(api, 'bootstrap').mockResolvedValue({ apps: [], secrets: [] } as never)
    vi.spyOn(api, 'apps').mockResolvedValue({ apps: [] })
    vi.spyOn(api, 'requests').mockResolvedValue({ now: 0, requests: asks, groups: [] } as never)
    const reads = vi.spyOn(api, 'keys').mockResolvedValue({ keys: [{ id: 'k' }] } as never)
    await refresh()
    startRequests()
    await wait(10)
    reads.mockClear()
    lastRead.at = Date.now() - age
    const front = () => {
      page.visibilityState = 'visible'
      heard.visibilitychange!()
    }
    return { reads, state, saves, front, said: vi.spyOn(toast, 'error'), failure: new ApiFailure('gone', 500) }
  }

  it('are read once when the page simply stays in front, and again 5 minutes later', async () => {
    const { reads } = await open(6 * MINUTE)
    await wait(20_000)
    expect(reads).toHaveBeenCalledTimes(1)
    await later(4 * MINUTE)
    expect(reads).toHaveBeenCalledTimes(1)
    await later(1.5 * MINUTE)
    expect(reads).toHaveBeenCalledTimes(2)
  })

  it('are not read when the last read is 4 minutes old', async () => {
    const { reads, front } = await open(4 * MINUTE)
    front()
    await wait(20_000)
    expect(reads).not.toHaveBeenCalled()
  })

  it('are not read behind, and at once when the page comes to the front', async () => {
    const { reads, front } = await open(6 * MINUTE, 'hidden')
    await later(10 * MINUTE)
    expect(reads).not.toHaveBeenCalled()
    front()
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('are not read while this tab saves, and are when it is done', async () => {
    const { reads, saves } = await open(6 * MINUTE)
    let end!: () => void
    const save = saves.during(() => new Promise<void>((resolve) => (end = resolve)))
    await wait(20_000)
    expect(reads).not.toHaveBeenCalled()
    end()
    await save
    await wait(5_000)
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('are not read while another tab saves', async () => {
    const { reads } = await open(6 * MINUTE, 'visible', [{ id: 'r', state: 'saving', fields: [{ name: 'K' }], expires_at: 0 }])
    await wait(20_000)
    expect(reads).not.toHaveBeenCalled()
  })

  it('stay on screen without a word when the read fails, which is tried again 5 minutes later', async () => {
    const { reads, state, said, failure } = await open(6 * MINUTE)
    reads.mockRejectedValue(failure)
    await wait(10_000)
    await later(4 * MINUTE)
    expect(reads).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ keys: [{ id: 'k' }], keysError: null, error: null })
    expect(said).not.toHaveBeenCalled()
    await later(1.5 * MINUTE)
    expect(reads).toHaveBeenCalledTimes(2)
  })
})
