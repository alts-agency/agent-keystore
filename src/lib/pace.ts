const AFTER_END_MS = 60_000
/** Long enough for the two events of one coming to the front, short enough not to be seen. */
const WAKE_MS = 50

/**
 * Calls `ask`, then again after the pause it answers. `wake` asks soon, on a timer of its own, so that a call which is
 * just ending cannot take it away.
 */
export function repeat(ask: () => Promise<number>) {
  let next: ReturnType<typeof setTimeout> | undefined
  let soon: ReturnType<typeof setTimeout> | undefined
  const run = () => {
    clearTimeout(next)
    void ask().then((pause) => {
      clearTimeout(next)
      next = setTimeout(run, pause)
    })
  }
  const wake = () => {
    clearTimeout(soon)
    soon = setTimeout(run, WAKE_MS)
  }
  return { run, wake }
}

/**
 * How long the page waits before it asks for the requests again: an idle page must not use up the Worker's day. In
 * front it stays short, because a page that already has the focus hears nothing when the laptop brings it forward.
 */
export function pause(open: boolean, inFront: boolean, lastOpen: number, at: number, failed = false): number {
  if (open || at - lastOpen < AFTER_END_MS) return 1000
  return inFront || failed ? 5_000 : 60_000
}

const KEYS_OLD_MS = 5 * 60_000

/** Whether the keys are due for another read: a tab lives for days, and only what is in front has to be right. */
export const stale = (readAt: number, inFront: boolean, at: number): boolean => inFront && at - readAt > KEYS_OLD_MS
