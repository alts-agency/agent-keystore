// Deleting a file key. The Worker cannot reach a file, so the owner's press makes an order, the laptop removes the files and
// reports which are gone. Only the console's door makes an order; an agent token reads one and reports how it ended.
// On a computer's own Keystore nobody presses: its Node part (computer/keyfile.ts) orders and reports files deleted by hand.

import { THIS_COMPUTER } from '../shared/own'
import { inSameFile } from '../shared/samefile'
import { isEnv, KEY_GONE } from '../shared/types'
import { BadRequest, cleanText } from './core'
import type { Env } from './index'
import { expireOverdue, type PlaceRow } from './requests'

type Db = D1Database
type OrderedPlace = Pick<PlaceRow, 'kind' | 'machine' | 'where_at' | 'env' | 'fingerprint'>

const now = () => new Date().toISOString()
const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS })

const ORDER_MS = 5 * 60_000
const ENDED = 'that delete is no longer open'
const onComputer = (env: Env) => env.ENVIRONMENT === 'computer'

interface OrderRow {
  id: string
  secret_id: string
  places: string
  state: string
  expires_at: string
  app_id: string
  key: string
  app: string
}

/**
 * Another key on the list that is in one of these files: deleting the file would take it too. Not asked on a computer's own
 * Keystore, where the files are gone already and an order only takes them off the list.
 */
async function sharedWith(secretId: string, places: OrderedPlace[], env: Env): Promise<{ app_id: string; app: string } | undefined> {
  if (onComputer(env)) return undefined
  const others = await env.DB.prepare(
    `SELECT p.machine, p.where_at, s.app_id, a.name AS app
       FROM places p JOIN secrets s ON s.id = p.secret_id JOIN apps a ON a.id = s.app_id
      WHERE p.secret_id <> ? AND s.deleted_at IS NULL ORDER BY a.name, s.name`,
  )
    .bind(secretId)
    .all<{ machine: string; where_at: string; app_id: string; app: string }>()
  return others.results.find((other) => places.some((place) => inSameFile(place, other)))
}

/** The owner presses Delete on a file key: an order for this key, once, for 5 minutes. A second press finds the open one. */
export async function startDelete(id: string, env: Env, email: string): Promise<Response> {
  // A save that hung fails first, or it would hold the delete back for good.
  await expireOverdue(env.DB)
  const key = await env.DB.prepare('SELECT app_id, name, where_kind FROM secrets WHERE id = ? AND deleted_at IS NULL')
    .bind(id)
    .first<{ app_id: string; name: string; where_kind: string }>()
  if (!key) throw new BadRequest(KEY_GONE)
  if (key.where_kind !== 'file') throw new BadRequest('This key is in Cloudflare, not in files.')
  const [envs, saving, held] = await env.DB.batch<OrderedPlace>([
    env.DB.prepare("SELECT env FROM secret_envs WHERE secret_id = ? AND state <> 'deleted'").bind(id),
    env.DB.prepare("SELECT env FROM requests WHERE app_id = ? AND key = ? AND state = 'saving'").bind(key.app_id, key.name),
    env.DB.prepare('SELECT kind, machine, where_at, env, fingerprint FROM places WHERE secret_id = ? ORDER BY env, where_at').bind(id),
  ])
  // `places` alone does not prove it: a push Cloudflare listed late, or half took, claims no place.
  if (envs.results.length) throw new BadRequest('Cloudflare may hold this key too, so it cannot be deleted as a file.')
  if (saving.results.length) throw new BadRequest('This key is being saved right now: try again in a few minutes.')
  const own = onComputer(env)
  const places = own ? held.results.filter((place) => place.kind === 'file' && place.machine === THIS_COMPUTER) : held.results
  if (!places.length) throw new BadRequest('Keystore knows no file of this key.')
  if (!own && places.some((place) => place.kind !== 'file' || place.machine !== 'desktop')) {
    throw new BadRequest('This key is also somewhere other than a key file on the desktop.')
  }
  if (places.some((place) => !place.fingerprint)) {
    throw new BadRequest('Keystore has no fingerprint of one of its files, so a change to it could not be seen.')
  }
  const shared = await sharedWith(id, places, env)
  if (shared) throw new BadRequest(`${shared.app} has ${shared.app_id === key.app_id ? 'another' : 'its'} key in the same file, so the file stays.`)

  const at = now()
  // Checked and made in one statement: of two presses at once, one makes the order and both get it.
  const [made, open] = await env.DB.batch<{ id: string; expires_at: string }>([
    env.DB.prepare(
      `INSERT INTO deletes (id, secret_id, places, actor, at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
        WHERE NOT EXISTS (SELECT 1 FROM deletes WHERE secret_id = ?2 AND state = 'open' AND expires_at > ?5)`,
    ).bind(`del_${crypto.randomUUID()}`, id, JSON.stringify(places), own ? 'Keystore' : email, at, new Date(Date.parse(at) + ORDER_MS).toISOString()),
    env.DB.prepare("SELECT id, expires_at FROM deletes WHERE secret_id = ? AND state = 'open' AND expires_at > ?").bind(id, at),
  ])
  return json(open.results[0], made.meta.changes ? 201 : 200)
}

const loadOrder = (db: Db, id: string) =>
  db
    .prepare(
      `SELECT d.id, d.secret_id, d.places, d.state, d.expires_at, s.app_id, s.name AS key, a.slug AS app
         FROM deletes d JOIN secrets s ON s.id = d.secret_id JOIN apps a ON a.id = s.app_id WHERE d.id = ?`,
    )
    .bind(id)
    .first<OrderRow>()

const isOpen = (order: OrderRow) => order.state === 'open' && order.expires_at > now()
const unknown = () => json({ error: 'no such delete' }, 404)

/**
 * What the laptop reads before it touches a file. The fingerprints tell it whether a file changed since the press; that another
 * key was reported in one since then it cannot know, so the order is not open to it.
 */
export async function agentDelete(id: string, env: Env): Promise<Response> {
  const order = await loadOrder(env.DB, id)
  if (!order) return unknown()
  const places = JSON.parse(order.places) as OrderedPlace[]
  const open = isOpen(order) && !(await sharedWith(order.secret_id, places, env))
  return json({ id: order.id, open, app: order.app, key: order.key, places })
}

async function readResult(request: Request): Promise<{ gone: { where_at: string; env: string }[]; error: string | null }> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || !Array.isArray(body.gone)) throw new BadRequest('a result needs the list of files that are gone')
  const gone = body.gone.map((item: unknown) => {
    const { where_at, env } = (item ?? {}) as Record<string, unknown>
    if (typeof where_at !== 'string' || !where_at.trim() || !isEnv(env)) throw new BadRequest('a file that is gone has where_at and env')
    const where = where_at.trim()
    // The spelling `cleanPlaces` gives a Windows path.
    return { where_at: /^[A-Za-z]:[\\/]/.test(where) ? where.replaceAll('/', '\\') : where, env }
  })
  if (body.error !== undefined && body.error !== null && typeof body.error !== 'string') throw new BadRequest('the error is one sentence or null')
  return { gone, error: cleanText(body.error, 200) }
}

/** The order is still open: every statement of a result asks it, and the last one ends it, so of two at once one counts. */
const OPEN = "EXISTS (SELECT 1 FROM deletes d WHERE d.id = ? AND d.state = 'open' AND d.expires_at > ?)"
/** A place the laptop removed, still with the fingerprint of the press: a replace that landed since keeps its place. */
const REMOVED = `p.secret_id = ? AND EXISTS (SELECT 1 FROM json_each(?) t
    WHERE json_extract(t.value, '$.kind') = p.kind AND json_extract(t.value, '$.machine') = p.machine
      AND json_extract(t.value, '$.where_at') = p.where_at AND json_extract(t.value, '$.env') = p.env
      AND json_extract(t.value, '$.fingerprint') = p.fingerprint)`
const SAVING = "SELECT 1 FROM requests o WHERE o.app_id = s.app_id AND o.key = s.name AND o.state = 'saving'"
/**
 * The environments key `s` still has, `uat` read as dev like everywhere a key's list is shown. On a computer's own Keystore a key
 * is its files: a Worker it was pushed to does not keep it on the list.
 */
const leftOf = (own: boolean) => `SELECT CASE env WHEN 'prod' THEN 'prod' ELSE 'dev' END AS env FROM places WHERE secret_id = s.id${own ? " AND kind IN ('file', 'env_file')" : ''}
    UNION SELECT CASE env WHEN 'prod' THEN 'prod' ELSE 'dev' END FROM secret_envs WHERE secret_id = s.id AND state <> 'deleted'`

/**
 * The laptop reports which files are gone. Those places go, each with its line in History by who pressed. The key goes
 * only when nothing is left of it: no place, nothing in Cloudflare, no running save. All of it is looked at in the
 * batch, because a file or a save may have come after the press.
 */
export async function deleteResult(id: string, request: Request, env: Env): Promise<Response> {
  const order = await loadOrder(env.DB, id)
  if (!order) return unknown()
  if (!isOpen(order)) throw new BadRequest(ENDED)
  const { gone, error } = await readResult(request)
  const named = (JSON.parse(order.places) as OrderedPlace[]).filter((place) => gone.some((one) => one.where_at === place.where_at && one.env === place.env))
  const removed = JSON.stringify(named)
  const went = JSON.stringify(named.map((place) => place.env))

  await expireOverdue(env.DB)
  const at = now()
  const open = [order.id, at]
  const secret = order.secret_id
  const own = onComputer(env)
  const left = leftOf(own)
  const done = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
       SELECT s.id, s.name, a.name, p.env, 'delete', 'ok', ?, (SELECT actor FROM deletes WHERE id = ?), ?
         FROM places p JOIN secrets s ON s.id = p.secret_id JOIN apps a ON a.id = s.app_id
        WHERE ${REMOVED} AND ${OPEN}`,
    ).bind(own ? 'the file on this computer is gone' : 'the file on the desktop is gone', order.id, at, secret, removed, ...open),
    env.DB.prepare(`DELETE FROM places AS p WHERE ${REMOVED} AND ${OPEN}`).bind(secret, removed, ...open),
    env.DB.prepare(
      `UPDATE secrets AS s SET state = 'deleted', deleted_at = ?, updated_at = ?
        WHERE s.id = ? AND s.deleted_at IS NULL AND NOT EXISTS (${left}) AND NOT EXISTS (${SAVING}) AND ${OPEN}`,
    ).bind(at, at, secret, ...open),
    // Not `endAsks`: it ends a running save too, and cannot ask whether the key went. A deleted key's asks all end; of one
    // that stays, only those of an environment that went whole. On a computer an ask for a new key stays: it was made
    // because the file is gone, and its save makes the key anew.
    env.DB.prepare(
      `UPDATE requests AS r SET state = 'cancelled', error = NULL, updated_at = ?
        WHERE r.app_id = ? AND r.key = ? AND r.state IN ('waiting', 'failed') AND r.dismissed_at IS NULL${own ? " AND r.kind = 'replace'" : ''} AND ${OPEN}
          AND EXISTS (SELECT 1 FROM secrets s WHERE s.id = ? AND (s.deleted_at IS NOT NULL
                OR (r.env IN (SELECT value FROM json_each(?)) AND r.env NOT IN (${left}) AND NOT EXISTS (${SAVING} AND o.env = r.env))))`,
    ).bind(at, order.app_id, order.key, ...open, secret, went),
    // The environment of the last report counts as one the key has, so it may not name one that went.
    env.DB.prepare(
      `UPDATE secrets AS s SET env = (SELECT MAX(env) FROM (${left}))
        WHERE s.id = ? AND s.deleted_at IS NULL AND s.env IN (SELECT value FROM json_each(?))
          AND EXISTS (${left}) AND s.env NOT IN (${left}) AND ${OPEN}`,
    ).bind(secret, went, ...open),
    env.DB.prepare(
      `UPDATE deletes SET error = ?, state = CASE WHEN EXISTS (SELECT 1 FROM secrets s WHERE s.id = secret_id AND s.deleted_at IS NOT NULL) THEN 'done' ELSE 'failed' END
        WHERE id = ? AND state = 'open' AND expires_at > ?`,
    ).bind(error, ...open),
  ])
  if (!done[5].meta.changes) throw new BadRequest(ENDED)
  return json({ deleted: done[2].meta.changes > 0 })
}
