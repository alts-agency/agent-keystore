// Once a day, after the daily test's report: does Cloudflare still have each key where the list says? It reads names
// only, and corrects nothing. What it finds stands on the place, and a key that went missing gets a line in History.

import { cloudflareTarget, layerTarget } from '../shared/naming'
import type { AppKind, TargetEnv } from '../shared/types'
import { CloudflareError, type Found, type ValueLayer } from './cloudflare'
import { recordFailure } from './failures'
import type { Env } from './index'

/** `layerFor` of index.ts, handed in as the save paths are. */
export type LayersFor = (env: Env, kind: AppKind) => (env: TargetEnv) => ValueLayer

const EVERY_MS = 20 * 60 * 60_000
/** A delete removes the name on Cloudflare first and the place here last: in between, a missing name says nothing. */
const DELETING_MS = 5 * 60_000

/** How long one place may take, answer and body together. All of it has about 30 seconds after the report's answer. */
export const looking = { limitMs: 10_000 }

interface LookRow {
  id: string
  secret_id: string
  kind: string
  where_at: string
  env: TargetEnv
  cloudflare_name: string | null
  key: string
  where_kind: string
  app_kind: AppKind
  worker: string
}

interface BindingRow {
  secret_id: string
  env: TargetEnv
  binding: string | null
}

const now = () => new Date().toISOString()
const before = (at: string, ms: number) => new Date(Date.parse(at) - ms).toISOString()

export async function lookOnCloudflare(env: Env, layersFor: LayersFor): Promise<void> {
  const claimed = now()
  // Checked and set in one statement: of two reports at once, one looks.
  const claim = await env.DB.prepare(
    `UPDATE places SET cloudflare_asked_at = ?1 WHERE machine = 'cloudflare'
        AND NOT EXISTS (SELECT 1 FROM places WHERE machine = 'cloudflare' AND cloudflare_asked_at > ?2)`,
  )
    .bind(claimed, before(claimed, EVERY_MS))
    .run()
  if (!claim.meta.changes) return

  const [places, bindings] = await env.DB.batch<LookRow | BindingRow>([
    env.DB.prepare(
      `SELECT p.id, p.secret_id, p.kind, p.where_at, p.env, p.cloudflare_name, s.name AS key, s.where_kind, a.kind AS app_kind, a.worker
         FROM places p JOIN secrets s ON s.id = p.secret_id JOIN apps a ON a.id = s.app_id
        WHERE p.machine = 'cloudflare' AND s.deleted_at IS NULL`,
    ),
    env.DB.prepare("SELECT secret_id, env, binding FROM secret_envs WHERE state <> 'deleted'"),
  ])
  await Promise.all(
    (places.results as LookRow[]).map((place) =>
      lookAt(env, layersFor, place, (bindings.results as BindingRow[]).filter((one) => one.secret_id === place.secret_id), claimed).catch((error) => {
        console.error(JSON.stringify({ event: 'error', path: 'on-cloudflare', place: place.id, message: (error as Error).message }))
        return recordFailure(env.DB, 'on-cloudflare', error)
      }),
    ),
  )
}

/**
 * The name to ask for, and whether it is known to be the name there. A file key's own name is its name in the keys
 * folder: Cloudflare may hold it under another one, so not finding it proves nothing.
 */
function nameAt(place: LookRow, target: { kind: AppKind; name: string }, envs: BindingRow[]): { name: string; known: boolean } {
  const file = place.where_kind === 'file'
  const own =
    envs.find(
      (one) =>
        place.app_kind === target.kind &&
        layerTarget(place.app_kind, place.worker, one.env) === target.name &&
        (target.kind === 'worker' || one.env === place.env),
    ) ??
    // A file key's binding is of its own app's Worker, and says nothing of a place elsewhere.
    (file ? undefined : envs.find((one) => one.env === place.env))
  const name = own?.binding || place.cloudflare_name
  return { name: name || place.key, known: Boolean(name) || !file }
}

async function lookAt(env: Env, layersFor: LayersFor, place: LookRow, envs: BindingRow[], claimed: string): Promise<void> {
  const target = cloudflareTarget(place)
  if (!target) return
  const { name, known } = nameAt(place, target, envs)
  const found = await inTime((signal) => layersFor(env, target.kind)(place.env).look(target.name, name, signal)).catch((error) => {
    // Its numbers only: a refusal's own words are not needed here.
    const { status, code } = error instanceof CloudflareError ? error : { status: 0, code: undefined }
    console.log(JSON.stringify({ event: 'on-cloudflare', place: place.id, outcome: 'no answer', status, code }))
    return null
  })
  // No answer keeps the outcome from before: a refused token must not make every key look lost.
  if (!found) return

  const outcome = found === 'there' ? 'there' : found === 'missing' || known ? 'gone' : null
  const at = now()
  // Asked again as it is written: a save, a delete or the end of the key may have come while Cloudflare was answering.
  const still = `p.id = ?1 AND (p.on_cloudflare_at IS NULL OR p.on_cloudflare_at < ?2)
      AND (p.cloudflare_delete_at IS NULL OR p.cloudflare_delete_at < ?3)
      AND EXISTS (SELECT 1 FROM secrets k WHERE k.id = p.secret_id AND k.deleted_at IS NULL)`
  const when = [place.id, claimed, before(claimed, DELETING_MS)]
  const writes = [
    env.DB.prepare(
      `UPDATE places AS p SET on_cloudflare = ?4, on_cloudflare_at = ?5, cloudflare_name = COALESCE(?6, cloudflare_name) WHERE ${still}`,
    ).bind(...when, outcome, outcome && at, outcome === 'there' ? name : null),
  ]
  if (outcome === 'gone') {
    // First, so that it reads the outcome from before: a place already gone gets no second line.
    writes.unshift(
      env.DB.prepare(
        `INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
         SELECT s.id, s.name, a.name, p.env, 'check', 'failed', ?4, 'Keystore', ?5
           FROM places p JOIN secrets s ON s.id = p.secret_id JOIN apps a ON a.id = s.app_id
          WHERE ${still} AND p.on_cloudflare IS NOT 'gone'`,
      ).bind(...when, `the ${target.kind === 'pages' ? 'Pages project' : 'Worker'} ${target.name}`, at),
    )
  }
  await env.DB.batch(writes)
}

/** One call with its own limit. The race ends it also when the call does not heed the signal. */
async function inTime(ask: (signal: AbortSignal) => Promise<Found>): Promise<Found> {
  const limit = new AbortController()
  let timer: number | null = null
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new CloudflareError('Cloudflare did not answer in time', 0))
      limit.abort()
    }, looking.limitMs)
  })
  try {
    return await Promise.race([ask(limit.signal), late])
  } finally {
    clearTimeout(timer)
  }
}
