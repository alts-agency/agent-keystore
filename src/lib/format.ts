import { dayText } from '../../shared/expiry'
import type { ApiActivity } from '../../shared/types'

export function relative(iso: string | null): string {
  if (!iso) return 'never'
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return 'unknown'
  const seconds = Math.round((Date.now() - then) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${plural(hours, 'hour')} ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${plural(days, 'day')} ago`
  const months = Math.round(days / 30)
  if (months < 12) return `${plural(months, 'month')} ago`
  return `${plural(Math.round(months / 12), 'year')} ago`
}

export function fullDate(iso: string | null): string {
  if (!iso) return 'never'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'unknown'
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

const ENDED = { expired: 'Asked for, no answer in time', cancelled: 'Asked for, you cancelled', failed: 'Asked for, not saved' }
const VERB = { create: 'Added to', replace: 'Replaced in', delete: 'Deleted from', test: 'Tested in' }

/** What a History row says after the key's name. */
export function historyWords(entry: Pick<ApiActivity, 'action' | 'appName' | 'state'>): string {
  if (entry.action === 'app') return 'Project added'
  if (entry.action === 'ask') return ENDED[entry.state as keyof typeof ENDED]
  if (entry.action === 'check') return `Not found on Cloudflare, ${entry.appName}`
  if (entry.action === 'push') return `Pushed to Cloudflare, ${entry.appName}`
  return `${VERB[entry.action]} ${entry.appName}${entry.state === 'failed' ? ', failed' : ''}`
}

/** The colour of its icon. Only a test is red (the provider refused the key) or green; what failed otherwise, and a key not found on Cloudflare, is a warning. */
export function historyColor(entry: Pick<ApiActivity, 'action' | 'state' | 'detail'>): string {
  if (entry.action === 'test') {
    if (entry.state === 'ok') return 'var(--color-ok)'
    // A project's own Worker also writes `failed` for a test without an answer (`no_answer: ...`): nobody refused that key.
    return /^(Refused by|refused:)/.test(entry.detail ?? '') ? 'var(--color-bad)' : 'var(--color-muted)'
  }
  return entry.state === 'failed' || entry.action === 'check' ? 'var(--color-warn)' : 'var(--color-muted)'
}

/** Who did it, in words he knows. The daily test writes with an agent's token, so it is known by its two sentences (worker/keytests.ts). */
function historyWho(entry: Pick<ApiActivity, 'action' | 'actor' | 'detail'>, me: string): string {
  if (entry.action === 'test' && /^(Works again$|Refused by)/.test(entry.detail ?? '')) return 'Daily test'
  if (entry.actor.toLowerCase() === me.toLowerCase()) return 'You'
  return entry.actor.startsWith('agent:') ? 'Your agent' : entry.actor.replace(/^app:/, '')
}

/**
 * The second line of a History row; `me` is the signed-in address. Old rows are stored as they were written, so what the owner should not
 * read is left out here: a fingerprint, `not on Cloudflare`, a copy's `binds`. An ask's own reason is left alone.
 */
export function historyUnder(entry: Pick<ApiActivity, 'action' | 'appName' | 'actor' | 'detail'>, me: string): string {
  let detail = entry.detail
  if (entry.action === 'app' && detail === 'not on Cloudflare') detail = 'Keys kept in files'
  else if (entry.action !== 'ask' && /^fingerprint [0-9a-f]{8}$/.test(detail ?? '')) detail = null
  else if (entry.action === 'create') detail = detail?.replace(/^(copied from .+); \S+ binds it$/, '$1') ?? null
  // An ask's words name no project, so it stands before the reason.
  return [entry.action === 'ask' ? entry.appName : null, historyWho(entry, me), detail].filter(Boolean).join(' · ')
}

/** The lines under their day in the reader's time zone, in the order they come. */
export function historyDays<T extends Pick<ApiActivity, 'at'>>(entries: T[], today = new Date()): { day: string; entries: T[] }[] {
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  const named = new Map([[dayText(today), 'Today'], [dayText(yesterday), 'Yesterday']])
  const days = new Map<string, T[]>()
  for (const entry of entries) {
    const date = dayText(new Date(entry.at))
    const day = named.get(date) ?? date
    days.set(day, [...(days.get(day) ?? []), entry])
  }
  return [...days].map(([day, of]) => ({ day, entries: of }))
}

/** The time of day alone, for a line that stands under its day. */
export const timeOfDay = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
