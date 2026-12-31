// What a five-part description (cleanDescription in worker/core.ts) says about a key:
// <what it is> | <who reads it> | <where it was made> | <expires> | <owner>

/** A date is a calendar day at local midnight. */
export type Expiry = 'never' | 'unknown' | Date

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WARN_DAYS = 30

function parts(details: string | null | undefined): string[] | null {
  const split = details?.split('|').map((part) => part.trim())
  return split?.length === 5 ? split : null
}

/** The month's number from 1, or 0 for a word that is not a month. */
function monthOf(word: string): number {
  const names = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
  const low = word.toLowerCase()
  return names.findIndex((name) => low === name || low === name.slice(0, 3) || (low === 'sept' && name === 'september')) + 1
}

/** Day 0 means the month's last day. A day the month does not have is not a date. */
function dayOf(year: number, month: number, day: number): Expiry {
  if (month < 1 || month > 12) return 'unknown'
  const date = day ? new Date(year, month - 1, day) : new Date(year, month, 0)
  return date.getMonth() === month - 1 ? date : 'unknown'
}

/** The other unambiguous ways of writing a date, brought to "27 Oct 2028"; 27/10/2028 is left not known. */
const plainDate = (part: string): string =>
  part
    .replace(/\.$/, '')
    .replace(/(\d)(st|nd|rd|th)\b/i, '$1')
    .replace(/^([a-z]+) (\d{1,2}),? (?=20)/i, '$2 $1 ')
    .replace(/(\d)-([a-z]+)-/i, '$1 $2 ')

/** Only a part that is wholly a date counts: "not known, checked 22 Dec 2026" holds a date and is not one. */
export function readExpiry(details: string | null | undefined): Expiry {
  const part = plainDate(parts(details)?.[3] ?? '')
  if (part.toLowerCase() === 'never') return 'never'
  // A day of 0 written out ("00 Oct") is a mistake; dayOf's 0 is only for a date with no day.
  const on = (written: string | undefined, year: string, month: number): Expiry =>
    written !== undefined && !Number(written) ? 'unknown' : dayOf(Number(year), month, Number(written ?? 0))
  let m = /^(20\d\d)-(\d\d)(?:-(\d\d))?$/.exec(part)
  if (m) return on(m[3], m[1]!, Number(m[2]))
  m = /^(?:(\d{1,2}) )?([a-z]+) (20\d\d)$/i.exec(part)
  return m ? on(m[1], m[3]!, monthOf(m[2]!)) : 'unknown'
}

export const dayText = (date: Date): string => `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`

/** The description after its key was replaced on `day`: the old key's end date is not the new one's. No date, no change. */
export function afterReplace<T extends string | null | undefined>(details: T, day: Date): T | string {
  const split = parts(details)
  if (!split || !(readExpiry(details) instanceof Date)) return details
  split[3] = `not known, replaced ${dayText(day)}`
  return split.join(' | ')
}

/** The end date in one spelling, to compare two descriptions by; null where none is written. */
export function endDay(details: string | null | undefined): string | null {
  const expiry = readExpiry(details)
  return expiry instanceof Date ? dayText(expiry) : null
}

/** The description with what `other` says of the end; unchanged where one of them is not in five parts. */
export function withEndOf(details: string, other: string | null | undefined): string {
  const split = parts(details)
  const end = parts(other)?.[3]
  if (!split || end === undefined) return details
  split[3] = end
  return split.join(' | ')
}

/** Whole calendar days in the reader's time zone; `warn` from 30 days before, and after. */
export function expiryWords(expiry: Expiry, today = new Date()): { text: string; warn: boolean } {
  if (expiry === 'never') return { text: 'Never expires', warn: false }
  if (expiry === 'unknown') return { text: 'Expiry not known', warn: false }
  // UTC of the local calendar day, so a clock change cannot make a day 23 or 25 hours long.
  const utc = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  const days = (utc(expiry) - utc(today)) / 86_400_000
  const count = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`
  if (days < 0) return { text: `Expired ${count(-days)} ago`, warn: true }
  if (days === 0) return { text: 'Expires today', warn: true }
  if (days <= WARN_DAYS) return { text: `Expires in ${count(days)}`, warn: true }
  return { text: `Expires ${dayText(expiry)}`, warn: false }
}

export function whatItIs(details: string | null | undefined): string | null {
  return parts(details)?.[0] || null
}

export function whoReads(details: string | null | undefined): string | null {
  return parts(details)?.[1] || null
}

export function madeAt(details: string | null | undefined): string | null {
  return parts(details)?.[2] || null
}

// A bare name ending like this is a file, though some are real domain endings too.
const FILE_ENDINGS = ['py', 'js', 'ts', 'md', 'toml', 'local', 'json', 'yml', 'yaml', 'cmd', 'ps1', 'sh', 'txt', 'csv', 'jsonc', 'html']

/** The page the third part starts with: a full address as written, or a bare domain. Only https comes out. */
export function providerUrl(details: string | null | undefined): string | null {
  // The first word, without the punctuation that follows it in a sentence.
  const word = (parts(details)?.[2]?.split(/\s/)[0] ?? '').replace(/[.,;:!?)\]'"]+$/, '')
  const full = /^https?:\/\//i.test(word)
  if (!full) {
    const host = /^(?:[a-z0-9-]+\.)+([a-z]{2,})(?=$|[:/?#])/i.exec(word)
    if (!host || FILE_ENDINGS.includes(host[1]!.toLowerCase())) return null
  }
  const address = full ? word.replace(/^https?/i, 'https') : `https://${word}`
  try {
    const url = new URL(address)
    return url.username || url.password ? null : address
  } catch {
    return null
  }
}
