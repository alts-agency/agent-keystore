// The facts Keystore is allowed to know about a value, and the rules a request must pass before anything is written.
// Nothing here stores a value, and nothing here reads one back — Cloudflare cannot return one.

import type { ApiTest, TargetEnv, TestRecipe, TestState } from '../shared/types'
import { isEnv } from '../shared/types'

export { preview } from '../shared/preview'
export { destinationFor, envsFor, layerTarget, pagesEnvFor, scriptFor } from '../shared/naming'
export { isEnv }

/** Cloudflare's limit is 5 KB of UTF-8, not 5,000 characters: an emoji costs four. */
export const VALUE_LIMIT = 5120

export async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value.trim()))
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 8)
}

export function cleanValue(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequest('No key was given.')
  const trimmed = value.replace(/\r\n/g, '\n').trim()
  if (trimmed.length < 4) throw new BadRequest('That is too short to be a key. Copy the whole key.')
  if (new TextEncoder().encode(trimmed).length > VALUE_LIMIT) {
    throw new BadRequest("The key is over Cloudflare's 5 KB limit.")
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(trimmed)) {
    throw new BadRequest('The key has a hidden character in it. Copy only the key.')
  }
  return trimmed
}

export function cleanName(name: unknown): string {
  if (typeof name !== 'string') throw new BadRequest('the name is missing')
  const trimmed = name.trim()
  if (!/^[A-Z][A-Z0-9_]{0,62}$/.test(trimmed)) {
    throw new BadRequest('a name is uppercase letters, digits and underscores, starting with a letter')
  }
  return trimmed
}

const DESCRIPTION_FORM = '<what it is> | <who reads it> | <where it was made> | <expires: date or never> | <owner: project folder name>'
const BAD_DESCRIPTION = `a key is described in at most 300 characters as ${DESCRIPTION_FORM}, for example: OpenRouter key for the shop's search | Worker shop reads it | openrouter.ai account Anna | never | shop`

export const UNDESCRIBED = `a new key needs a description: send details as ${DESCRIPTION_FORM}`

/** One form for every description, so the owner can tell keys apart. Refused, never cut, and never quoted back. */
export function cleanDescription(value: unknown): string {
  // Whitespace runs become one space; U+FEFF counts as whitespace to JavaScript, but it is invisible, so it stays to be refused.
  const flat = typeof value === 'string' ? value.replace(/[^\S\uFEFF]+/g, ' ') : ''
  const parts = flat.split('|').map((part) => part.trim())
  const text = parts.join(' | ')
  const [, , , expires, owner] = parts
  if (
    /\p{C}/u.test(flat) ||
    parts.length !== 5 ||
    parts.some((part) => !part || part === '?') ||
    text.length > 300 ||
    !(expires === 'never' || /\b20\d\d\b/.test(expires)) ||
    !/^[A-Za-z0-9_-]+$/.test(owner)
  ) {
    throw new BadRequest(BAD_DESCRIPTION)
  }
  return text
}

/** Optional prose, kept short enough that a row cannot be pushed out of shape by it. Unknown types are absent. */
export function cleanText(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed
}

/** The environment list a request asked for: no duplicates, known names, at least one. */
export function cleanEnvs(value: unknown): TargetEnv[] {
  if (!Array.isArray(value) || value.length === 0) throw new BadRequest('pick at least one environment')
  if (value.length > 3) throw new BadRequest('pick at least one environment')
  const unique = [...new Set(value)]
  if (!unique.every(isEnv)) throw new BadRequest('an environment is prod, uat or dev')
  return ['prod', 'uat', 'dev'].filter((env) => (unique as string[]).includes(env)) as TargetEnv[]
}

/**
 * A check recipe as Keystore stores it: the request shape, never a value. The window's snake_case and the Worker's
 * camelCase are both accepted, and anything that is not a safe HTTP call is dropped rather than half-kept.
 */
export function cleanRecipe(value: unknown): TestRecipe | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const url = typeof record.url === 'string' ? record.url.trim() : ''
  if (!/^https?:\/\/\S+$/i.test(url) || url.length > 2000) return null
  const method = String(record.method ?? 'GET').trim().toUpperCase()
  if (!/^[A-Z]{3,7}$/.test(method)) return null

  const headers: Record<string, string> = {}
  const rawHeaders = record.headers
  if (rawHeaders !== undefined && rawHeaders !== null) {
    if (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) return null
    for (const [name, text] of Object.entries(rawHeaders as Record<string, unknown>)) {
      if (!name.trim() || name.length > 100 || typeof text !== 'string' || text.length > 2000) return null
      headers[name] = text
    }
    if (Object.keys(headers).length > 20) return null
  }

  const rawStatus = record.okStatus ?? record.ok_status ?? [200]
  if (!Array.isArray(rawStatus) || !rawStatus.length || rawStatus.length > 10) return null
  if (!rawStatus.every((code) => typeof code === 'number' && code >= 100 && code <= 599)) return null

  const rawJson = record.okJson ?? record.ok_json ?? {}
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) return null
  if (JSON.stringify(rawJson).length > 2000) return null

  const body = record.body === undefined || record.body === null ? '' : record.body
  if (typeof body !== 'string' || body.length > 4000) return null

  return { method, url, headers, okStatus: rawStatus as number[], okJson: rawJson as Record<string, unknown>, body }
}

/**
 * One verdict for the row: the worst environment decides, and only an all-works set counts as works. A secret in
 * prod and uat is not "working" because one Worker answered.
 */
export function aggregateTest(rows: ApiTest[]): ApiTest {
  const newest = (state: TestState): ApiTest | undefined =>
    rows
      .filter((row) => row.state === state)
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0]
  return (
    newest('refused') ??
    newest('no_answer') ??
    (rows.length && rows.every((row) => row.state === 'works') ? newest('works') : undefined) ?? {
      state: 'unverified',
      at: null,
      detail: null,
    }
  )
}

export class BadRequest extends Error {}
