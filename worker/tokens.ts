// Agent tokens: the one way a program that cannot sign in to Cloudflare Access can ask the console to store a value.
// The plaintext exists once, at minting; the database keeps a SHA-256 hash and a prefix for the table.

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function mintToken(): { token: string; prefix: string } {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  const token = `ks_${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
  return { token, prefix: token.slice(0, 11) }
}

/** The token in an `Authorization: Bearer` header, if any. */
export function bearer(request: Request): string | null {
  const header = request.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match ? match[1] : null
}

export interface TokenActor {
  id: string
  name: string
  /** Null for an agent token; set for an app token, which may only touch that app's recipes and evidence. */
  appId: string | null
}

/**
 * Who the token belongs to, or null. A revoked token is nobody; a used one is stamped at most once a minute, so a
 * console cannot be worn out by a chatty agent.
 */
export async function tokenActor(request: Request, db: D1Database): Promise<TokenActor | null> {
  const token = bearer(request)
  if (!token) return null
  const hash = await hashToken(token)
  const row = await db
    .prepare('SELECT id, name, app_id, last_used_at FROM agent_tokens WHERE hash = ? AND revoked_at IS NULL')
    .bind(hash)
    .first<{ id: string; name: string; app_id: string | null; last_used_at: string | null }>()
  if (!row) return null

  const now = Date.now()
  const seen = row.last_used_at ? Date.parse(row.last_used_at) : 0
  if (!seen || now - seen > 60_000) {
    await db
      .prepare('UPDATE agent_tokens SET last_used_at = ? WHERE id = ?')
      .bind(new Date(now).toISOString(), row.id)
      .run()
  }
  return { id: row.id, name: row.name, appId: row.app_id }
}
