import { onComputer } from './computer'
import { progress, saveFile, UNREACHABLE, type LaptopProgress } from './laptop'
import type { DeskRequest } from './request-types'

// What a save says, and the wait for a file save: shared by the replace page and the cards.

/** What this tab is saving, from the press to the last result: the keys are not read again by themselves meanwhile. */
let running = 0
export const saves = {
  running: () => running > 0,
  async during<T>(work: () => Promise<T>): Promise<T> {
    running += 1
    try {
      return await work()
    } finally {
      running -= 1
    }
  },
}

/** How long a file save is waited on before the page says the desktop did not confirm it. */
export const pace = { tick: 1000, tries: 360 }

const OFF = 'The desktop is off or cannot be reached. Turn it on, then save again. What you pasted is still here.'
const unconfirmed = () => `${onComputer() ? 'Keystore' : 'The desktop'} did not confirm the save. Save it again to be sure.`
export const unfinished = 'the save did not finish'

export const joined = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/** The laptop's own words for a try that changed nothing. */
export const nothingSaved = (error: string) => /so nothing was saved|read-only|open in another program|still being saved there/i.test(error)

/** What a computer's own Keystore says of a value, or of an ask that cannot be saved, before it writes anything. */
const refusedFirst = (error: string) =>
  /^(That is too short|That is over 5 KB|No key was given|The key has a hidden character|that request is already|no such (request|key)|no place of that key)/.test(error)

export function valueFault(value: string): string | null {
  const key = value.trim()
  if (/\s/.test(key)) return 'There is a space or a line break in it. Copy only the key and paste it again.'
  return key.length < 8 ? 'That looks too short. Copy the whole key and paste it again.' : null
}

/** What the Worker, Cloudflare or the laptop said, in the console's words where it has some. */
export function saveWords(error: string, from?: 'cloudflare'): string {
  if (/desktop is off/i.test(error)) return OFF
  if (/did not confirm/i.test(error)) return unconfirmed()
  if (error === UNREACHABLE) return error
  if (from === 'cloudflare' && error !== 'something failed on our side' && error !== unfinished) return `Not saved. Cloudflare said: ${error}`
  return error.charAt(0).toUpperCase() + error.slice(1) + (/[.!?]$/.test(error) ? '' : '.')
}

export interface Attempt {
  state: 'waiting' | 'saving' | 'saved' | 'failed' | 'kept'
  error?: string
  /** The save was refused before it was sent on. */
  untouched?: boolean
  /** Proof that the place still holds what it held. */
  kept?: boolean
  /** The Worker's answer did not come: what its row says goes first. */
  byRow?: boolean
}

/** The laptop answers at once and saves afterwards: its own word and the Worker's row say how it ended. */
export async function saveOnDesktop(
  id: string,
  value: string,
  look: () => Promise<DeskRequest | undefined>,
  heard?: (said: LaptopProgress) => void,
): Promise<Attempt> {
  const failed = (error: string): Attempt => ({ state: 'failed', error: saveWords(error), kept: nothingSaved(error) })
  const refused = await saveFile(id, value)
  // The laptop answers before it saves. A computer's own Keystore answers when the save has ended, or not at all: the file may have
  // the new key by then, so only what the answer says counts.
  if (refused) return { ...failed(refused), untouched: !onComputer() || refusedFirst(refused) }
  for (let i = 0; i < pace.tries; i++) {
    await new Promise((resolve) => setTimeout(resolve, pace.tick))
    const said = await progress(id)
    if (said) heard?.(said)
    const row = await look()
    if (row?.state === 'saved') return { state: 'saved' }
    if (row?.state === 'cancelled' || row?.state === 'expired') break
    // A row that already said failed stays so until the second try reports: the laptop's word comes first.
    if (said?.state === 'failed') return failed(said.error ?? unfinished)
    if (!said && row?.state === 'failed') return failed(row.error ?? unfinished)
  }
  return { state: 'failed', error: unconfirmed() }
}
