// Keystore's own failures, kept 30 days for a daily look: when, on which route, and what kind. Never who met
// one, and nothing that can name a key or a place: what is not an ordinary word is taken out.

const KEEP_MS = 30 * 24 * 60 * 60_000
const WHY_MAX = 120
const OUT = '…'

/** The routes of index.ts. One that is not here is recorded as `other route`, never as its path. */
const ROUTES = [
  'GET /api/app/whoami',
  'GET /api/app/recipes',
  'POST /api/app/evidence',
  'GET /api/agent/whoami',
  'GET /api/agent/apps',
  'POST /api/agent/apps',
  'POST /api/agent/secrets',
  'PUT /api/agent/secrets/<id>',
  'POST /api/agent/requests',
  'GET /api/agent/requests/<id>',
  'POST /api/agent/requests/<id>/progress',
  'POST /api/agent/requests/<id>/result',
  'GET /api/agent/keys',
  'POST /api/agent/keys/facts',
  'POST /api/agent/keys/tests',
  'GET /api/agent/deletes/<id>',
  'POST /api/agent/deletes/<id>/result',
  'GET /api/bootstrap',
  'POST /api/secrets',
  'POST /api/secrets/<id>/clone',
  'PUT /api/secrets/<id>',
  'PATCH /api/secrets/<id>',
  'DELETE /api/secrets/<id>',
  'GET /api/apps',
  'GET /api/requests',
  'POST /api/requests/<id>/save',
  'POST /api/requests/<id>/cancel',
  'POST /api/requests/<id>/dismiss',
  'POST /api/requests/groups/<id>/choose',
  'POST /api/requests/groups/<id>/cancel',
  'POST /api/requests/groups/<id>/dismiss',
  'GET /api/keys',
  'GET /api/keys/<id>',
  'POST /api/keys/<id>/replace',
  'POST /api/keys/<id>/delete',
  'POST /api/keys/<id>/pushed',
  'GET /api/tokens',
  'POST /api/tokens',
  'DELETE /api/tokens/<id>',
].map((route) => ({ route, like: new RegExp(`^${route.replace('<id>', '[A-Za-z0-9_-]+')}$`) }))

export const routeOf = (method: string, path: string): string =>
  ROUTES.find(({ like }) => like.test(`${method} ${path}`))?.route ?? 'other route'

/** An apostrophe inside a word is no quote. */
const QUOTE = `(?:["\`“”‘]|(?<![A-Za-z])['’]|['’](?![A-Za-z]))`
/** From the first quote to the last: a quoted value can hold quotes of its own. One that never closes takes the rest. */
const QUOTED = new RegExp(`${QUOTE}[^]*${QUOTE}(?![A-Za-z0-9])`)
const UNCLOSED = new RegExp(`${QUOTE}[^]*$`)

/** The kind of the error and the ordinary words of its message; the same fault gives the same words each time. */
export function whyOf(error: unknown): string {
  const { name, message } = error instanceof Error ? error : { name: 'unknown', message: '' }
  const words = message
    .replace(QUOTED, ` ${OUT} `)
    .replace(UNCLOSED, ` ${OUT} `)
    // Keystore's own sentences name a project or a store entry after this word.
    .replace(/\bcalled\s+\S+/g, `called ${OUT}`)
    .split(/\s+/)
    .filter(Boolean)
  // A folder's name can have spaces, so a path takes the rest with it.
  const path = words.findIndex((word) => /[\\/]/.test(word))
  const kept = (path < 0 ? words : [...words.slice(0, path), OUT]).map((word) => (/^\(?[A-Za-z]?[a-z]{0,19}(?:'[a-z]{1,2})?[.,:;!?)]*$/.test(word) ? word : OUT))
  const kind = /^[A-Za-z]{1,40}$/.test(name) ? name : 'Error'
  return `${kind}: ${kept.filter((word, i) => word !== OUT || kept[i - 1] !== OUT).join(' ')}`.slice(0, WHY_MAX).trim()
}

/** Stands beside the log line. It never throws: when the database is what failed, the log line is the only trace. */
export async function recordFailure(db: D1Database, place: string, error: unknown): Promise<void> {
  try {
    const at = Date.now()
    await db.batch([
      db.prepare('DELETE FROM failures WHERE at < ?').bind(new Date(at - KEEP_MS).toISOString()),
      db.prepare('INSERT INTO failures (at, place, why) VALUES (?, ?, ?)').bind(new Date(at).toISOString(), place, whyOf(error)),
    ])
  } catch {
    // The log line has it.
  }
}
