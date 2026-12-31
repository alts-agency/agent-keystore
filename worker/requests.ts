// Key requests, keys with places, and the facts a laptop reports. An agent asks for a key; the owner answers in the console
// (a Cloudflare key is saved here through the same create/replace path as always, a file key through the laptop, or on
// a computer's own Keystore through its Node part, computer/keyfile.ts).
// A value is never read, stored or echoed here: the rows hold length, fingerprint and what a test said.

import { ENVS, isEnv, type ApiPushResult, type ApiSecret, type ApiTest, type TargetEnv, type AppKind, type TestRecipe, type TestState, KEY_GONE, verdictOf } from '../shared/types'
import { cloudflareTarget, layerTarget, scriptFor } from '../shared/naming'
import { afterReplace, endDay, withEndOf } from '../shared/expiry'
import { KEYS_HEADER, THIS_COMPUTER } from '../shared/own'
import { BadRequest, cleanDescription, cleanName, cleanRecipe, cleanText, cleanValue, UNDESCRIBED } from './core'
import { recordFailure } from './failures'
import type { Env } from './index'

export type Db = D1Database
export type EnvName = 'dev' | 'prod'

export const now = () => new Date().toISOString()
const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS })

/** The create/replace paths of index.ts, handed in so a save here is exactly today's save. */
export interface SaveDeps {
  /** `at` dates History's lines. */
  create(body: Record<string, unknown>, env: Env, actor: string, at: string): Promise<{ secret: ApiSecret; results: ApiPushResult[]; kept: TargetEnv[] }>
  replace(
    id: string,
    body: Record<string, unknown>,
    env: Env,
    actor: string,
    only: TargetEnv,
    at: string,
  ): Promise<{ secret: ApiSecret; results: ApiPushResult[]; kept: TargetEnv[] }>
}

export const IN_CLOUDFLARE = 'that key lives in Cloudflare, not in files'
const SAVE_STEPS = ['Checking', 'Storing']
const SHOW_SAVED_MS = 10_000
const KEEP_FINISHED_MS = 60 * 60_000
const KEEP_OPEN_MS = 24 * 60 * 60_000
const SAVING_STUCK_MS = 5 * 60_000
const REPLACE_MINUTES = 60
const SHOW_ENDED_GROUP_MS = 60_000
const PLACE_KINDS = ['worker', 'pages', 'file', 'env_file', 'host'] as const
const TESTED = ['works', 'refused', 'no test'] as const

interface RequestRow {
  id: string
  app_id: string
  key: string
  why: string | null
  details: string | null
  steps: string
  env: TargetEnv
  where_to: 'cloudflare' | 'file'
  kind: 'new' | 'replace'
  group_id: string | null
  ticked: number
  superseded: number
  provider: string | null
  provider_page: string | null
  paid: number
  cost: string | null
  place: string | null
  asked_by: string | null
  asked_at: string
  expires_at: string
  state: string
  progress: string | null
  result: string | null
  error: string | null
  updated_at: string
  dismissed_at: string | null
  app_name: string
  app_slug: string
  app_worker: string
  asker: string
}

export interface PlaceRow {
  id: string
  secret_id: string
  kind: string
  where_at: string
  machine: string
  /** An agent reports dev or prod; a Worker's testing binding is `uat`. */
  env: EnvName | 'uat'
  fingerprint: string | null
  checked_at: string | null
  /** The last test of the value in this file. A Cloudflare place has none here: its test stands in `secret_envs`. */
  test_state: TestState | null
  test_at: string | null
  /** What the daily look on Cloudflare keeps (worker/oncloudflare.ts); all empty on any other place. */
  on_cloudflare: 'there' | 'gone' | null
  on_cloudflare_at: string | null
  cloudflare_asked_at: string | null
  cloudflare_name: string | null
  cloudflare_delete_at: string | null
  /** The account of a pushed key's Worker, on a computer's own Keystore alone. */
  cloudflare_account: string | null
}

/** `test`: what a report says of the value in this place; absent, it says nothing. */
export type PlaceIn = Pick<PlaceRow, 'kind' | 'where_at' | 'machine' | 'env' | 'fingerprint' | 'checked_at'> & { test?: ApiTest | null }

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json()
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>
  } catch {
    // falls through to the same sentence
  }
  throw new BadRequest('the request body is not JSON')
}

function parse<T>(text: string | null): T | null {
  if (!text) return null
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

/** UAT is gone from what the owner sees: an old uat reads as dev. */
export function cleanEnv(value: unknown): EnvName {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text === 'uat' || text === 'dev-uat') return 'dev'
  if (text === 'dev' || text === 'prod') return text
  throw new BadRequest('an environment is dev or prod')
}

const bool = (value: unknown) => value === true

/** A file key's check is run by the laptop on a freshly typed value: only over https, and it says where the value goes. */
function fileRecipe(recipe: TestRecipe | null): TestRecipe | null {
  if (!recipe || !/^https:/i.test(recipe.url)) return null
  return [recipe.url, recipe.body ?? '', ...Object.values(recipe.headers ?? {})].some((part) => part.includes('{value}')) ? recipe : null
}

export function cleanSlug(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(value)) {
    throw new BadRequest('an app is a slug: lowercase letters, digits and hyphens, starting with a letter')
  }
  return value
}

export function cleanFileKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(value.trim())) {
    throw new BadRequest('a key name is letters, digits, dots, hyphens and underscores, at most 63 characters')
  }
  return value.trim()
}

export function cleanFingerprint(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !/^[0-9a-f]{8}$/.test(value)) throw new BadRequest('a fingerprint is 8 hex characters')
  return value
}

export function cleanPlaces(value: unknown, fallback: EnvName): PlaceIn[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 20) throw new BadRequest('places are a list of at most 20')
  return value.map((item) => {
    if (!item || typeof item !== 'object') throw new BadRequest('a place is an object')
    const record = item as Record<string, unknown>
    if (!PLACE_KINDS.includes(record.kind as (typeof PLACE_KINDS)[number])) {
      throw new BadRequest('a place is a worker, pages, file, env_file or host')
    }
    const where = cleanText(record.where_at ?? record.where, 200)
    const machine = cleanText(record.machine, 40)
    if (!where || !machine) throw new BadRequest('a place needs where and machine')
    const checked = typeof record.checked_at === 'string' && !Number.isNaN(Date.parse(record.checked_at))
    return {
      kind: record.kind as string,
      // One spelling for a Windows path, or the same file is two places.
      where_at: /^[A-Za-z]:[\\/]/.test(where) ? where.replaceAll('/', '\\') : where,
      machine,
      env: record.env === undefined ? fallback : cleanEnv(record.env),
      fingerprint: cleanFingerprint(record.fingerprint),
      checked_at: checked ? new Date(record.checked_at as string).toISOString() : now(),
    }
  })
}

/**
 * The place keeps the verdict it has: the value is the same, and the report has no test of it, an older one, or one the
 * provider did not answer, which says nothing against works or refused. A sent `unverified` has no date and clears it.
 */
const KEEPS_TEST = `fingerprint IS excluded.fingerprint AND (excluded.test_state IS NULL OR excluded.test_at < test_at
           OR (excluded.test_state = 'no_answer' AND test_state IN ('works', 'refused')))`

/**
 * One place per (key, kind, where, machine, env): a second report for the same place moves its fingerprint and date.
 * As statements, for a batch that writes the key row too.
 */
export function placeStatements(db: Db, secretId: string, places: PlaceIn[]): D1PreparedStatement[] {
  return places.map((place) =>
    db
      .prepare(
        `INSERT INTO places (id, secret_id, kind, where_at, machine, env, fingerprint, checked_at, test_state, test_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (secret_id, kind, where_at, machine, env)
         DO UPDATE SET fingerprint = excluded.fingerprint, checked_at = excluded.checked_at,
           test_state = CASE WHEN ${KEEPS_TEST} THEN test_state ELSE excluded.test_state END,
           test_at = CASE WHEN ${KEEPS_TEST} THEN test_at ELSE excluded.test_at END`,
      )
      .bind(
        'plc_' + crypto.randomUUID().replaceAll('-', '').slice(0, 16),
        secretId,
        place.kind,
        place.where_at,
        place.machine,
        place.env,
        place.fingerprint,
        place.checked_at,
        place.test?.state ?? null,
        place.test?.at ?? null,
      ),
  )
}

/**
 * For a save that replaced a value, run after its places are written: the old key's end date leaves the description once
 * every place has `fp` and no environment missed its push. `details` is the text as read; a changed one is left alone.
 * A uat place from before uat had its own name says dev: beside the uat row of the same Worker it is no second place.
 */
export function dropOldDate(db: Db, secretId: string, details: string | null, fp: string): D1PreparedStatement[] {
  const after = afterReplace(details, new Date())
  if (after === details) return []
  return [
    db
      .prepare(
        `UPDATE secrets SET details = ?1 WHERE id = ?2 AND details = ?3
            AND NOT EXISTS (SELECT 1 FROM secret_envs WHERE secret_id = ?2 AND state = 'push_failed')
            AND NOT EXISTS (
              SELECT 1 FROM places p WHERE p.secret_id = ?2 AND p.fingerprint IS NOT ?4
                 AND NOT (p.kind = 'worker' AND p.machine = 'cloudflare' AND p.env = 'dev' AND EXISTS (
                   SELECT 1 FROM places o WHERE o.secret_id = ?2 AND o.kind = 'worker' AND o.machine = 'cloudflare'
                      AND o.env = 'uat' AND o.where_at = p.where_at AND o.fingerprint = ?4)))`,
      )
      .bind(after, secretId, details, fp),
  ]
}

/** Who asked, as History names them. */
const ASKER = `COALESCE(json_extract(r.asked_by, '$.agent'), json_extract(r.asked_by, '$.email'), 'an agent') || COALESCE(' on the ' || json_extract(r.asked_by, '$.machine'), '')`

/** A replace the owner started leaves no `ask` line, however it ends. */
const BY_AGENT = "json_extract(r.asked_by, '$.email') IS NULL"

/**
 * History's line for an ask that ended without a key. It goes first in the batch that ends the ask, under the same
 * condition, so two calls at once write one. A refused or half finished Cloudflare push already left the key's own
 * line: that ask gets no second one. Its lines are dated by its claim (`progress.at`), so a later ask's are not taken.
 */
function askLine(db: Db, state: 'expired' | 'cancelled' | 'failed', when: 'r.expires_at' | 'r.updated_at' | '?', where: string, ...binds: string[]): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO pushes (name, app_name, env, action, state, detail, actor, at)
       SELECT r.key, a.name, r.env, 'ask', '${state}', ${state === 'failed' ? 'r.error' : 'r.why'}, ${ASKER}, ${when}
         FROM requests r JOIN apps a ON a.id = r.app_id
        WHERE ${where} AND ${BY_AGENT}
          ${state === 'failed' ? '' : 'AND r.group_id IS NULL'}
          AND NOT (r.where_to = 'cloudflare' AND EXISTS (SELECT 1 FROM pushes p
                    WHERE p.name = r.key AND p.app_name = a.name AND p.env = r.env AND p.action IN ('create', 'replace')
                      AND p.actor = ${ASKER} AND p.at BETWEEN r.asked_at AND json_extract(r.progress, '$.at')))`,
    )
    .bind(...binds)
}

/**
 * A group nobody answered or that the owner cancelled gets one line, not one per place. It runs after the update dated `at`,
 * once no ticked row is open or saved. A place that took the key has its own line, and the owner's own group none.
 */
function groupLine(db: Db, state: 'expired' | 'cancelled', at: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO pushes (name, app_name, env, action, state, detail, actor, at)
       SELECT r.key, a.name, NULL, 'ask', '${state}', r.why, ${ASKER}, ${state === 'expired' ? 'r.expires_at' : 'r.updated_at'}
         FROM requests r JOIN apps a ON a.id = r.app_id
        WHERE r.group_id IS NOT NULL AND r.state = '${state}' AND r.updated_at = ? AND r.ticked = 1
          AND ${BY_AGENT}
          AND NOT EXISTS (SELECT 1 FROM requests o
                    WHERE o.group_id = r.group_id AND o.ticked = 1 AND o.state IN ('waiting', 'saving', 'failed', 'saved'))
          AND NOT EXISTS (SELECT 1 FROM pushes p
                    WHERE p.name = r.key AND p.app_name = a.name AND p.action IN ('create', 'replace')
                      AND p.actor = ${ASKER} AND p.at >= r.asked_at)
        GROUP BY r.group_id`,
    )
    .bind(at)
}

/** A deleted key's open asks and groups end with it, in the delete's batch: its line says so, they get none. */
export function endAsks(db: Db, appId: string, key: string, at: string, only?: TargetEnv[]): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE requests SET state = 'cancelled', error = NULL, updated_at = ?
        WHERE app_id = ? AND key = ? AND state IN ('waiting', 'saving', 'failed') AND dismissed_at IS NULL` +
        (only ? ` AND env IN (${only.map(() => '?').join(', ')})` : ''),
    )
    .bind(at, appId, key, ...(only ?? []))
}

/**
 * The Worker is the clock: a waiting request past its time turns expired, a save that never finished fails, and a
 * failed one nobody dismissed in a day runs out. It looks first, so a read with nothing overdue writes nothing.
 */
export async function expireOverdue(db: Db): Promise<void> {
  const at = now()
  const stuck = new Date(Date.now() - SAVING_STUCK_MS).toISOString()
  const opened = new Date(Date.now() - KEEP_OPEN_MS).toISOString()
  const late = "state = 'waiting' AND expires_at <= ?"
  const hung = "state = 'saving' AND updated_at <= ?"
  const ranOut = "state = 'failed' AND dismissed_at IS NULL AND updated_at < ?"
  const due = await db.prepare(`SELECT 1 FROM requests WHERE (${late}) OR (${hung}) OR (${ranOut}) LIMIT 1`).bind(at, stuck, opened).first()
  if (!due) return
  await db.batch([
    askLine(db, 'expired', 'r.expires_at', "r.state = 'waiting' AND r.expires_at <= ?", at),
    db.prepare(`UPDATE requests SET state = 'expired', updated_at = ? WHERE ${late}`).bind(at, at),
    groupLine(db, 'expired', at),
    db.prepare(`UPDATE requests SET state = 'failed', error = 'the save did not finish', updated_at = ? WHERE ${hung}`).bind(at, stuck),
    askLine(db, 'failed', 'r.updated_at', "r.state = 'failed' AND r.dismissed_at IS NULL AND r.updated_at < ?", opened),
    db.prepare(`UPDATE requests SET dismissed_at = ? WHERE ${ranOut}`).bind(at, opened),
  ])
}

const ROW_SQL = `SELECT r.*, a.name AS app_name, a.slug AS app_slug, a.worker AS app_worker, ${ASKER} AS asker
     FROM requests r JOIN apps a ON a.id = r.app_id`

async function loadRow(db: Db, id: string): Promise<RequestRow> {
  const row = await db.prepare(ROW_SQL + ' WHERE r.id = ?').bind(id).first<RequestRow>()
  if (!row) throw new BadRequest('no such request')
  return row
}

const unix = (iso: string) => Math.floor(Date.parse(iso) / 1000)

/** The request as the card shows it. The place (a key file's) is left out on purpose. */
function toRequest(row: RequestRow) {
  return {
    id: row.id,
    key: row.key,
    project: row.app_name,
    why: row.why,
    env: row.env.toUpperCase(),
    kind: row.kind,
    group_id: row.group_id,
    ticked: row.ticked === 1,
    superseded: row.superseded === 1,
    provider: row.provider,
    provider_page: row.provider_page,
    steps: parse<string[]>(row.steps) ?? [],
    where: row.where_to,
    paid: row.paid === 1,
    cost: row.cost,
    // The owner's own replace was asked by nobody: today's card reads these fields, so they are empty, not absent.
    asked_by: parse<{ email?: string }>(row.asked_by)?.email ? { machine: '', agent: '', session: '' } : parse(row.asked_by),
    asked_at: unix(row.asked_at),
    expires_at: unix(row.expires_at),
    fields: [{ name: row.key, label: 'Key', secret: true }],
    state: row.state,
    progress: parse(row.progress),
    result: parse(row.result),
    error: row.error,
  }
}

async function setState(
  db: Db,
  id: string,
  state: string,
  extra: { progress?: unknown; result?: unknown; error?: string | null } = {},
  /** Moves the ask only if it meets this: a cancel that landed meanwhile stands. */
  from?: string,
): Promise<boolean> {
  const done = await db
    .prepare(
      `UPDATE requests SET state = ?, progress = COALESCE(?, progress), result = COALESCE(?, result), error = ?,
              updated_at = ?${state === 'saving' ? ', ticked = 1' : ''} WHERE id = ?` + (from ? ` AND ${from}` : ''),
    )
    .bind(
      state,
      extra.progress === undefined ? null : JSON.stringify(extra.progress),
      extra.result === undefined ? null : JSON.stringify(extra.result),
      extra.error ?? null,
      now(),
      id,
    )
    .run()
  return done.meta.changes > 0
}

async function ensureFileApp(db: Db, slug: string, actor: string): Promise<{ id: string; name: string; worker: string }> {
  const found = await db.prepare('SELECT id, name, worker FROM apps WHERE slug = ?').bind(slug).first<{ id: string; name: string; worker: string }>()
  if (found) return found
  const id = 'app_' + crypto.randomUUID()
  const at = now()
  // Readable words for the owner; the slug stays what agents and the laptop send.
  const name = slug.split('-').filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(' ')
  await db.batch([
    db
      .prepare("INSERT INTO apps (id, name, slug, kind, worker, repo, created_at) VALUES (?, ?, ?, 'worker', '', NULL, ?)")
      .bind(id, name, slug, at),
    db
      .prepare(
        "INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at) VALUES (NULL, ?, ?, NULL, 'app', 'ok', 'not on Cloudflare', ?, ?)",
      )
      .bind(name, name, actor, at),
  ])
  return { id, name, worker: '' }
}

// ---- the agent door ----

/** A key deleted while its save ran ended the row: the save's answer does not open it again. */
const NOT_CANCELLED = "state <> 'cancelled'"
/**
 * No other row of this app, key and environment is saving: of two saves at once, the record could name the value that
 * lost. A save that hangs fails after 5 minutes.
 */
const PLACE_FREE = `NOT EXISTS (SELECT 1 FROM requests o WHERE o.app_id = requests.app_id AND o.key = requests.key
    AND o.env = requests.env AND o.id <> requests.id AND o.state = 'saving')`
const STILL_SAVING = 'that key is still being saved there: try again in a few minutes'
const OPEN_REPORT = "state IN ('waiting', 'saving')"
/** A file save that failed can be tried again, unless it was dismissed or a newer ask took over. */
const OPEN_PROGRESS = `(state = 'saving' OR ((state = 'waiting' OR (state = 'failed' AND dismissed_at IS NULL AND superseded = 0)) AND ${PLACE_FREE}))`

/** An agent asks for one key. Rules are refused with one sentence; the same key asked again replaces the older ask. */
export async function createRequest(request: Request, env: Env, actor: string): Promise<Response> {
  const body = await readBody(request)
  if (body.kind === 'replace') return askReplace(body, env, keysFolderOf(env, request))
  if (body.kind !== undefined && body.kind !== 'new') throw new BadRequest('kind is new or replace')
  const where = body.where
  if (where !== 'cloudflare' && where !== 'file') throw new BadRequest('where is cloudflare or file')
  if (where === 'cloudflare' && env.ENVIRONMENT === 'computer') throw new BadRequest('this Keystore keeps keys on this computer: ask with where "file"')
  const slug = cleanSlug(body.app)
  const envName = cleanEnv(body.env)
  const key = where === 'cloudflare' ? cleanName(body.key) : cleanFileKey(body.key)
  const { why, steps, page, minutes, askedBy, cost } = askFields(body)

  const known = await recorded(env.DB, slug, key)
  let details = body.details === undefined || body.details === null ? null : ownOrClean(body.details, known?.details)

  let place: string | null = null
  if (body.place !== undefined && body.place !== null) {
    if (where !== 'file') throw new BadRequest('only a file request has a place')
    const given = body.place as Record<string, unknown>
    if (typeof given !== 'object' || Array.isArray(given)) throw new BadRequest('place is an object')
    place = JSON.stringify({ env: cleanEnv(given.env ?? envName) })
  }
  if (where === 'file' && known && known.where_kind !== 'file') throw new BadRequest(IN_CLOUDFLARE)
  // A key this request may make must say what it is. The key's own stands in, kept in case it is deleted before the answer.
  details ??= known?.details ?? null
  if (!details) throw new BadRequest(UNDESCRIBED)

  let app: { id: string; name: string; worker: string }
  if (where === 'file') {
    const asker = await env.DB.prepare(`SELECT ${ASKER} AS name FROM (SELECT ? AS asked_by) r`).bind(askedBy).first<{ name: string }>()
    app = await ensureFileApp(env.DB, slug, asker!.name)
  } else {
    const found = await env.DB.prepare('SELECT id, name, worker FROM apps WHERE slug = ?').bind(slug).first<{ id: string; name: string; worker: string }>()
    if (!found || !found.worker) throw new BadRequest('no Cloudflare app called ' + slug + ': register it first')
    app = found
  }

  const row: NewRow = {
    id: shortId(), appId: app.id, key, why, details, steps, env: envName, where, provider: cleanText(body.provider, 40), page,
    paid: bool(body.paid), cost, place, askedBy, kind: 'new', groupId: null, ticked: true,
  }
  return json({ id: row.id, expires_at: await insertRequests(env.DB, [row], minutes) }, 201)
}

const shortId = () => crypto.randomUUID().replaceAll('-', '').slice(0, 12)

/** What any ask carries for the owner's card. */
function askFields(body: Record<string, unknown>) {
  const why = typeof body.why === 'string' ? body.why.trim() : ''
  if (!why) throw new BadRequest('why is needed: one sentence of at most 140 characters that says why the key is needed')
  if (why.length > 140) throw new BadRequest('why is at most 140 characters')

  const steps = body.steps === undefined || body.steps === null ? [] : body.steps
  if (!Array.isArray(steps) || steps.length > 3 || !steps.every((s) => typeof s === 'string' && s.trim() && s.length <= 80)) {
    throw new BadRequest('steps are at most 3 lines of at most 80 characters')
  }
  const page = body.provider_page === undefined || body.provider_page === null ? null : body.provider_page
  if (page !== null && (typeof page !== 'string' || !/^https:\/\/\S+$/.test(page) || page.length > 500)) {
    throw new BadRequest('the provider page is an https link')
  }
  const minutes = body.minutes === undefined ? 15 : body.minutes
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    throw new BadRequest('minutes is a whole number from 1 to 60')
  }
  const who = body.asked_by && typeof body.asked_by === 'object' ? (body.asked_by as Record<string, unknown>) : {}
  const askedBy = JSON.stringify({
    machine: cleanText(who.machine, 40),
    agent: cleanText(who.agent, 40),
    session: cleanText(who.session, 40),
  })
  return { why, steps: (steps as string[]).map((s) => s.trim()), page, minutes, askedBy, cost: cleanText(body.cost, 140) }
}

interface NewRow {
  id: string
  appId: string
  key: string
  why: string | null
  details: string | null
  steps: string[]
  env: TargetEnv
  where: 'cloudflare' | 'file'
  provider: string | null
  page: string | null
  paid: boolean
  cost: string | null
  place: string | null
  askedBy: string
  kind: 'new' | 'replace'
  groupId: string | null
  ticked: boolean
}

/** A row of group `o` can still be answered or is being saved. */
const LIVE = "o.dismissed_at IS NULL AND (o.state IN ('waiting', 'saving') OR (o.state = 'failed' AND o.superseded = 0))"

/**
 * One batch: old finished asks go, the older open ask for the same key and environment ends (a group as a whole, and
 * rows made together never end each other), and the new rows are written.
 */
async function insertRequests(db: Db, rows: NewRow[], minutes: number): Promise<string> {
  const at = now()
  const expires = new Date(Date.now() + minutes * 60_000).toISOString()
  const { appId, key } = rows[0]
  const envs = rows.map((row) => row.env)
  const marks = envs.map(() => '?').join(', ')
  // An overdue ask gets its line before this one could replace or clear it.
  await expireOverdue(db)
  await db.batch([
    db
      .prepare("DELETE FROM requests WHERE group_id IS NULL AND state IN ('saved', 'cancelled') AND updated_at < ?")
      .bind(new Date(Date.now() - KEEP_FINISHED_MS).toISOString()),
    db
      .prepare("DELETE FROM requests WHERE group_id IS NULL AND state IN ('expired', 'failed') AND updated_at < ?")
      .bind(new Date(Date.now() - KEEP_OPEN_MS).toISOString()),
    // A group's rows go together, counted from its last ending.
    db
      .prepare(
        `DELETE FROM requests WHERE group_id IN (SELECT o.group_id FROM requests o WHERE o.group_id IS NOT NULL GROUP BY o.group_id
            HAVING SUM(${LIVE}) = 0 AND MAX(o.updated_at) < CASE WHEN SUM(o.state IN ('expired', 'failed')) > 0 THEN ? ELSE ? END)`,
      )
      .bind(new Date(Date.now() - KEEP_OPEN_MS).toISOString(), new Date(Date.now() - KEEP_FINISHED_MS).toISOString()),
    db
      .prepare(
        `UPDATE requests SET superseded = 1,
                updated_at = CASE WHEN state IN ('waiting', 'failed') THEN ? ELSE updated_at END,
                error = CASE WHEN state IN ('waiting', 'failed') THEN NULL ELSE error END,
                state = CASE WHEN state IN ('waiting', 'failed') THEN 'cancelled' ELSE state END
          WHERE group_id IN (SELECT r.group_id FROM requests r
                  WHERE r.app_id = ? AND r.key = ? AND r.env IN (${marks})
                    AND EXISTS (SELECT 1 FROM requests o WHERE o.group_id = r.group_id AND ${LIVE}))`,
      )
      .bind(at, appId, key, ...envs),
    // A failed ask can still be saved, so the newer one ends it too, or the older card could overwrite the newer key.
    askLine(db, 'failed', 'r.updated_at', `r.app_id = ? AND r.key = ? AND r.env IN (${marks}) AND r.state = 'failed' AND r.dismissed_at IS NULL`, appId, key, ...envs),
    db
      .prepare(
        `UPDATE requests SET state = 'cancelled', error = NULL, updated_at = ?
          WHERE app_id = ? AND key = ? AND env IN (${marks}) AND (state = 'waiting' OR (state = 'failed' AND dismissed_at IS NULL))`,
      )
      .bind(at, appId, key, ...envs),
    ...rows.map((row) =>
      db
        .prepare(
          `INSERT INTO requests (id, app_id, key, why, details, steps, env, where_to, provider, provider_page, paid, cost, place,
                                 asked_by, asked_at, expires_at, state, updated_at, kind, group_id, ticked)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?)`,
        )
        .bind(
          row.id, row.appId, row.key, row.why, row.details, JSON.stringify(row.steps), row.env, row.where, row.provider, row.page,
          row.paid ? 1 : 0, row.cost, row.place, row.askedBy, at, expires, at, row.kind, row.groupId, row.ticked ? 1 : 0,
        ),
    ),
  ])
  return expires
}

// ---- replacing a key: a group of requests, one per environment that holds it ----

interface Held {
  id: string
  app_id: string
  name: string
  provider: string | null
  details: string | null
  paid: number
  where_kind: string
}

const HELD_SQL = `SELECT s.id, s.app_id, s.name, s.provider, s.details, s.paid, s.where_kind
     FROM secrets s JOIN apps a ON a.id = s.app_id WHERE s.deleted_at IS NULL`

/** The one keys folder a file save reaches, and the machine it is on. */
export interface KeysFolder {
  machine: string
  folder: string | undefined
}

/** The desktop's (`DESKTOP_KEYS`), or on a computer's own Keystore the one its Node part names with each call. Nowhere else is that header read. */
export function keysFolderOf(env: Env, request: Request): KeysFolder {
  if (env.ENVIRONMENT !== 'computer') return { machine: 'desktop', folder: env.DESKTOP_KEYS }
  return { machine: THIS_COMPUTER, folder: decodeURIComponent(request.headers.get(KEYS_HEADER) ?? '') }
}

/** A key file that can be written again: `<env>/<key>.local` in that folder. */
export function inKeysFolder(place: Pick<PlaceRow, 'kind' | 'machine' | 'where_at' | 'env'>, key: string, { machine, folder }: KeysFolder): boolean {
  if (!folder || place.kind !== 'file' || place.machine !== machine) return false
  // Linux tells `Keys` from `keys`; a Windows path has either slash and any case.
  const exact = machine === THIS_COMPUTER && folder.startsWith('/')
  const plain = (path: string) => (exact ? path : path.replaceAll('\\', '/').toLowerCase())
  return plain(place.where_at) === plain(`${folder.replace(/[\\/]+$/, '')}/${place.env === 'prod' ? 'prod' : 'dev'}/${key}.local`)
}

async function placesOf(db: Db, secretId: string): Promise<PlaceRow[]> {
  return (await db.prepare('SELECT * FROM places WHERE secret_id = ? ORDER BY kind, where_at').bind(secretId).all<PlaceRow>()).results
}

export interface EnvTest {
  secret_id: string
  env: TargetEnv
  test_state: TestState | null
  test_at: string | null
  test_detail: string | null
}

/** A place's own test. A Cloudflare one has its environment's; a uat place from before uat had its own name says dev, so then the script tells. */
export function placeTest(place: Pick<PlaceRow, 'machine' | 'env' | 'where_at' | 'test_state' | 'test_at'>, envs: EnvTest[], worker: string): ApiTest {
  const own =
    place.machine !== 'cloudflare'
      ? undefined
      : (envs.find((one) => one.env === place.env) ?? envs.find((one) => scriptFor(worker, one.env) === place.where_at))
  return own
    ? { state: own.test_state ?? 'unverified', at: own.test_at, detail: own.test_detail }
    : { state: place.test_state ?? 'unverified', at: place.test_at, detail: null }
}

/** The key's own test: a file key's is read from its places, any other stands in its row. */
export function keyTest(row: { where_kind: string; test_state: TestState | null; test_at: string | null; test_detail: string | null }, places: { test: ApiTest }[]): ApiTest {
  if (row.where_kind === 'file' && places.length) return verdictOf(places.map((place) => place.test))
  return { state: row.test_state ?? 'unverified', at: row.test_at, detail: row.test_detail }
}

/** The environments a replace can reach: a Cloudflare key's own, or those with a key file in the keys folder. */
async function heldEnvs(db: Db, key: Held, folder: KeysFolder): Promise<TargetEnv[]> {
  const found: string[] =
    key.where_kind === 'file'
      ? (await placesOf(db, key.id)).filter((place) => inKeysFolder(place, key.name, folder)).map((place) => (place.env === 'prod' ? 'prod' : 'dev'))
      : (await db.prepare("SELECT env FROM secret_envs WHERE secret_id = ? AND state <> 'deleted'").bind(key.id).all<{ env: string }>()).results.map((row) => row.env)
  return ENVS.filter((one) => found.includes(one))
}

const NOT_HERE = 'no place of that key can be replaced here'

async function openGroup(
  env: Env,
  folder: KeysFolder,
  key: Held,
  ask: { why: string | null; steps: string[]; page: string | null; cost: string | null; askedBy: string; minutes: number; envs: TargetEnv[] | null },
): Promise<Response> {
  const held = await heldEnvs(env.DB, key, folder)
  if (!held.length) throw new BadRequest(NOT_HERE)
  const missing = ask.envs?.filter((one) => !held.includes(one)) ?? []
  if (missing.length) throw new BadRequest('that key is not in ' + missing.join(', ') + ' here')
  const ticked = ask.envs ?? held
  const where = key.where_kind === 'file' ? 'file' : 'cloudflare'
  const groupId = shortId()
  const rows = held.map((envName): NewRow => ({
    id: shortId(), appId: key.app_id, key: key.name, why: ask.why, details: key.details, steps: ask.steps, env: envName, where,
    provider: key.provider, page: ask.page, paid: key.paid === 1, cost: ask.cost,
    place: where === 'file' ? JSON.stringify({ env: envName }) : null,
    askedBy: ask.askedBy, kind: 'replace', groupId, ticked: ticked.includes(envName),
  }))
  return json({ id: groupId, expires_at: await insertRequests(env.DB, rows, ask.minutes) }, 201)
}

/** An agent asks for a key to be replaced: the record says where it is, what it is and who issued it. */
async function askReplace(body: Record<string, unknown>, env: Env, folder: KeysFolder): Promise<Response> {
  const slug = cleanSlug(body.app)
  const name = cleanFileKey(body.key)
  const fields = askFields(body)
  if (body.envs !== undefined && (!Array.isArray(body.envs) || !body.envs.length || !body.envs.every(isEnv))) {
    throw new BadRequest('envs are a list of prod, uat or dev')
  }
  const key = await env.DB.prepare(HELD_SQL + ' AND a.slug = ? AND s.name = ?').bind(slug, name).first<Held>()
  if (!key) throw new BadRequest('no such key in that app')
  const asked = (body.envs as TargetEnv[] | undefined) ?? null
  // Key files have no uat: it reads as dev.
  return openGroup(env, folder, key, { ...fields, envs: asked && key.where_kind === 'file' ? asked.map(cleanEnv) : asked })
}

/** The owner presses Replace: the same group, asked by nobody. A second press finds the open one. */
export async function startReplace(id: string, env: Env, email: string, folder: KeysFolder): Promise<Response> {
  const key = await env.DB.prepare(HELD_SQL + ' AND s.id = ?').bind(id).first<Held>()
  if (!key) throw new BadRequest(KEY_GONE)
  await expireOverdue(env.DB)
  const { results: rows } = await env.DB.prepare(
    `SELECT group_id AS id, expires_at, env FROM requests WHERE app_id = ? AND key = ? AND kind = 'replace' AND dismissed_at IS NULL AND superseded = 0
        AND state IN ('waiting', 'saving', 'failed')`,
  )
    .bind(key.app_id, key.name)
    .all<{ id: string; expires_at: string; env: TargetEnv }>()
  // One made before Keystore was started with another keys folder may have a place that no save reaches now.
  const held = folder.machine === THIS_COMPUTER ? await heldEnvs(env.DB, key, folder) : null
  const open = rows.find(({ id }) => !held || rows.every((row) => row.id !== id || held.includes(row.env)))
  if (open) return json({ id: open.id, expires_at: open.expires_at })
  return openGroup(env, folder, key, {
    why: null, steps: [], page: null, cost: null, askedBy: JSON.stringify({ email }), minutes: REPLACE_MINUTES, envs: null,
  })
}

/**
 * The ticks: a place left out ends as cancelled and keeps the current key; one ticked again opens again. Once a place
 * is saved, none may be ticked: the rest is left out.
 */
export async function chooseGroup(groupId: string, request: Request, env: Env): Promise<Response> {
  const { envs } = await readBody(request)
  if (!Array.isArray(envs) || !envs.every(isEnv)) throw new BadRequest('tick at least one place')
  await expireOverdue(env.DB)
  const { results: rows } = await env.DB.prepare('SELECT env, state, ticked, superseded, dismissed_at, expires_at FROM requests WHERE group_id = ?')
    .bind(groupId)
    .all<Pick<RequestRow, 'env' | 'state' | 'ticked' | 'superseded' | 'dismissed_at' | 'expires_at'>>()
  const open = rows.filter((row) => (row.state === 'waiting' || row.state === 'failed') && !row.dismissed_at && !row.superseded)
  if (!open.length) throw new BadRequest('that replace is no longer open')
  const at = now()
  // Leaving out what is left opens nothing, so it works after the time too.
  if (envs.length && open[0].expires_at <= at) throw new BadRequest('the time for that replace has run out')
  const saved = rows.filter((row) => row.state === 'saved')
  if (!envs.length && !saved.length) throw new BadRequest('tick at least one place')
  const free = [...open, ...saved, ...rows.filter((row) => row.state === 'cancelled' && !row.ticked)].map((row) => row.env)
  if (!envs.every((one) => free.includes(one))) throw new BadRequest('one of those places is not open in this replace')
  const marks = envs.map(() => '?').join(', ')
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE requests SET state = 'cancelled', ticked = 0, error = NULL, updated_at = ?
        WHERE group_id = ? AND state IN ('waiting', 'failed') AND dismissed_at IS NULL AND env NOT IN (${marks})`,
    ).bind(at, groupId, ...envs),
    env.DB.prepare(
      `UPDATE requests SET state = CASE state WHEN 'cancelled' THEN 'waiting' ELSE state END, ticked = 1, updated_at = ?
        WHERE group_id = ? AND env IN (${marks}) AND (state IN ('waiting', 'failed') OR (state = 'cancelled' AND ticked = 0))`,
    ).bind(at, groupId, ...envs),
  ])
  return json({ ok: true })
}

export async function cancelGroup(groupId: string, env: Env): Promise<Response> {
  await expireOverdue(env.DB)
  const at = now()
  const [done] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE requests SET state = 'cancelled', error = NULL, updated_at = ?
        WHERE group_id = ? AND state IN ('waiting', 'failed') AND dismissed_at IS NULL`,
    ).bind(at, groupId),
    groupLine(env.DB, 'cancelled', at),
  ])
  if (!done.meta.changes) throw new BadRequest('that replace is no longer open')
  return json({ ok: true })
}

/** The owner puts an ended group away: none of its rows is listed again. */
export async function dismissGroup(groupId: string, env: Env): Promise<Response> {
  await expireOverdue(env.DB)
  const ended = `group_id = ? AND dismissed_at IS NULL AND NOT EXISTS (SELECT 1 FROM requests o WHERE o.group_id = ? AND ${LIVE})`
  const [, done] = await env.DB.batch([
    // A failed row put away here gets its line now, as one dismissed alone does.
    askLine(env.DB, 'failed', 'r.updated_at', `r.state = 'failed' AND r.id IN (SELECT id FROM requests WHERE ${ended})`, groupId, groupId),
    env.DB.prepare(`UPDATE requests SET dismissed_at = ? WHERE ${ended}`).bind(now(), groupId, groupId),
  ])
  if (!done.meta.changes) throw new BadRequest('there is no ended replace to dismiss')
  return json({ ok: true })
}

/** What the replace page shows of the current key, with every place it is in. Nothing of the value but the short form. */
async function currentKey(db: Db, row: RequestRow, folder: KeysFolder) {
  const key = await db
    .prepare(
      `SELECT id, name, where_kind, provider, details, preview, test_state, test_at, test_detail
         FROM secrets WHERE app_id = ? AND name = ? AND deleted_at IS NULL`,
    )
    .bind(row.app_id, row.key)
    .first<Held & { preview: string; test_state: TestState | null; test_at: string | null; test_detail: string | null }>()
  if (!key) return null
  const file = key.where_kind === 'file'
  const { results: envs } = await db
    .prepare("SELECT secret_id, env, test_state, test_at, test_detail FROM secret_envs WHERE secret_id = ? AND state <> 'deleted'")
    .bind(key.id)
    .all<EnvTest>()
  const places = (await placesOf(db, key.id)).map((place) => ({ ...place, test: placeTest(place, envs, row.app_worker) }))
  return {
    id: row.group_id,
    secret_id: key.id,
    where: file ? 'file' : 'cloudflare',
    short: file ? null : key.preview,
    test: keyTest(key, places),
    provider: key.provider,
    details: key.details,
    places: places.map((place) => ({
      env: place.env,
      kind: place.kind,
      machine: place.machine,
      where_at: place.where_at,
      test: place.test,
      /** No row reaches it: it is changed where it is. */
      elsewhere: file ? !inKeysFolder(place, key.name, folder) : place.machine !== 'cloudflare',
    })),
  }
}

/** The owner can still save it: what the laptop reads to know whether to wait on after a failure. */
const canSave = (row: RequestRow) =>
  row.state === 'waiting' || row.state === 'saving' || (row.state === 'failed' && !row.dismissed_at && !row.superseded)

/** One state for the whole group, over the ticked places, and each place's own. */
function groupAnswer(rows: RequestRow[]) {
  const states = rows.filter((row) => row.ticked).map((row) => row.state)
  const has = (state: string) => states.includes(state)
  const state =
    has('saving') || (has('waiting') && (has('saved') || has('failed'))) ? 'saving'
    : has('waiting') ? 'waiting'
    : states.every((one) => one === 'saved') ? 'saved'
    : has('saved') || has('failed') ? 'failed'
    : has('expired') ? 'expired'
    : 'cancelled'
  const [first] = rows
  return {
    state, kind: first.kind, key: first.key, app: first.app_slug, why: first.why, details: first.details, where: first.where_to,
    provider: first.provider, expires_at: first.expires_at, open: rows.some(canSave),
    envs: ENVS.flatMap((one) => rows.filter((row) => row.env === one)).map((row) => ({
      env: row.env, id: row.id, state: row.state, result: parse(row.result), error: row.error, chosen: row.ticked === 1,
    })),
  }
}

/** What the agent sees: the state, the result (length, fingerprint, tested), an error sentence, and the deadline. */
export async function agentRequest(id: string, env: Env): Promise<Response> {
  await expireOverdue(env.DB)
  const group = await env.DB.prepare(ROW_SQL + ' WHERE r.group_id = ?').bind(id).all<RequestRow>()
  if (group.results.length) return json(groupAnswer(group.results))
  const row = await loadRow(env.DB, id)
  // The check Keystore keeps with a file key: the laptop runs its own recipe that makes the same call, if it has one.
  const kept = row.where_to !== 'file' ? null : await env.DB
    .prepare("SELECT test_recipe FROM secrets WHERE app_id = ? AND name = ? AND where_kind = 'file' AND deleted_at IS NULL")
    .bind(row.app_id, row.key)
    .first<{ test_recipe: string | null }>()
  return json({
    state: row.state, open: canSave(row), result: parse(row.result), error: row.error, expires_at: row.expires_at,
    key: row.key, app: row.app_slug, why: row.why, details: row.details, env: row.env, where: row.where_to, provider: row.provider,
    provider_page: row.provider_page, paid: !!row.paid, place: parse(row.place),
    testRecipe: fileRecipe(cleanRecipe(parse(kept?.test_recipe ?? null))),
  })
}

async function fileRequestOpen(db: Db, id: string, again = false): Promise<RequestRow> {
  await expireOverdue(db)
  const row = await loadRow(db, id)
  if (row.where_to !== 'file') throw new BadRequest('only a file request is reported by the laptop')
  const retry = again && row.state === 'failed' && !row.dismissed_at && !row.superseded
  if (row.state !== 'waiting' && row.state !== 'saving' && !retry) throw new BadRequest('that request is already ' + row.state)
  // A replace never makes a key: one deleted since the ask stays deleted.
  if (row.kind === 'replace' && !(await recorded(db, row.app_slug, row.key))) throw new BadRequest('no such key any more')
  return row
}

export async function requestProgress(id: string, request: Request, env: Env): Promise<Response> {
  const body = await readBody(request)
  const row = await fileRequestOpen(env.DB, id, true)
  const folder = keysFolderOf(env, request)
  // A replace opened under another keys folder would make a second file in this one, and the key's own would keep the old value.
  if (row.kind === 'replace' && folder.machine === THIS_COMPUTER) {
    const key = await env.DB.prepare(HELD_SQL + ' AND s.app_id = ? AND s.name = ?').bind(row.app_id, row.key).first<Held>()
    if (!key || !(await heldEnvs(env.DB, key, folder)).includes(row.env)) throw new BadRequest(NOT_HERE)
  }
  const steps = body.steps
  if (!Array.isArray(steps) || steps.length > 8 || !steps.every((s) => typeof s === 'string' && s.length <= 80)) {
    throw new BadRequest('steps are at most 8 lines of at most 80 characters')
  }
  const done = body.done
  if (typeof done !== 'number' || !Number.isInteger(done) || done < 0 || done > steps.length) {
    throw new BadRequest('done is a whole number from 0 to the number of steps')
  }
  // It ended since it was read: the laptop stops on this answer, before it writes the key file.
  if (!(await setState(env.DB, row.id, 'saving', { progress: { done, steps } }, OPEN_PROGRESS))) {
    const { state } = await loadRow(env.DB, id)
    throw new BadRequest(state === 'waiting' || state === 'failed' ? STILL_SAVING : 'that request is already ' + state)
  }
  return json({ ok: true })
}

function cleanTested(value: unknown): (typeof TESTED)[number] {
  return TESTED.includes(value as (typeof TESTED)[number]) ? (value as (typeof TESTED)[number]) : 'no test'
}

/** The laptop reports a file key's save. A saved key becomes a key with its places; nothing here carries a value. */
export async function requestResult(id: string, request: Request, env: Env, actor: string): Promise<Response> {
  const body = await readBody(request)
  const row = await fileRequestOpen(env.DB, id)
  if (body.state !== 'saved' && body.state !== 'failed') throw new BadRequest('state is saved or failed')

  if (body.state === 'failed') {
    const error = cleanText(body.error, 200)
    if (!error) throw new BadRequest('a failed save needs one sentence for the error')
    await setState(env.DB, row.id, 'failed', { error }, OPEN_REPORT)
    return json({ ok: true })
  }

  const given = (body.result && typeof body.result === 'object' ? body.result : {}) as Record<string, unknown>
  const length = given.length
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > 100000) {
    throw new BadRequest('the result needs the length of the value')
  }
  const result = { length, fingerprint: cleanFingerprint(given.fingerprint), tested: cleanTested(given.tested) }
  // A file row is dev or prod: only a Cloudflare key has uat.
  const envName: EnvName = row.env === 'prod' ? 'prod' : 'dev'
  const places = cleanPlaces(body.places, envName)
  const verdict: TestState = result.tested === 'works' ? 'works' : result.tested === 'refused' ? 'refused' : 'unverified'
  await upsertKey(env.DB, {
    appId: row.app_id,
    key: row.key,
    env: envName,
    provider: row.provider,
    born: row.details,
    paid: row.paid === 1,
    places,
    test: { state: verdict, at: verdict === 'unverified' ? null : now(), detail: null },
    length,
    fingerprint: result.fingerprint,
  }, { ask: row.id, result })
  return json({ ok: true })
}

interface Facts {
  appId: string
  key: string
  env: EnvName
  provider: string | null
  details?: string | null
  /** The description its request gave: for a key that has none; one with its own keeps it. */
  born?: string | null
  /** null: the report does not know, so a stored one stays. */
  paid: boolean | null
  places: PlaceIn[]
  /** null: the report has no test, so the stored verdict stays. */
  test: ApiTest | null
  length?: number
  fingerprint?: string | null
  /** null or absent: the stored check stays. */
  recipe?: TestRecipe | null
}

/**
 * What the record holds of a reported place's environment, read before the report is written: whether any place is
 * there (`held`), has this fingerprint (`known`) or another (`differs`), and whether this very place changes (`moved`).
 */
async function onRecord(db: Db, secretId: string, place: PlaceIn) {
  const found = await db
    .prepare(
      `SELECT COUNT(*) AS held, MAX(fingerprint = ?1) AS known, MAX(fingerprint <> '' AND fingerprint <> ?1) AS differs,
              MAX(fingerprint <> '' AND fingerprint <> ?1 AND kind = ?2 AND where_at = ?3 AND machine = ?4) AS moved
         FROM places WHERE secret_id = ?5 AND env = ?6`,
    )
    .bind(place.fingerprint, place.kind, place.where_at, place.machine, secretId, place.env)
    .first<{ held: number; known: number | null; differs: number | null; moved: number | null }>()
  return found!
}

/**
 * Who a key's line is by. `ask` also ends that ask as saved, and then there is always a line; `actor` leaves one only
 * for a value new to its environment, with the `why` of an ask the report names.
 */
type LineBy = { actor: string; why?: string | null } | { ask: string; result: object }

/** History's line for a file key. */
function keyLine(db: Db, facts: Facts, secretId: string, action: 'create' | 'replace', envName: EnvName, by: LineBy): D1PreparedStatement {
  if ('actor' in by) {
    return db
      .prepare(
        `INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
         SELECT ?, ?, name, ?, ?, 'ok', ?, ?, ? FROM apps WHERE id = ?`,
      )
      .bind(secretId, facts.key, envName, action, by.why ?? null, by.actor, now(), facts.appId)
  }
  // Only while the ask can still be saved: of two reports that end it at once, one writes the line.
  return db
    .prepare(
      `INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
       SELECT ?, r.key, a.name, r.env, ?, 'ok', r.why, ${ASKER}, ?
         FROM requests r JOIN apps a ON a.id = r.app_id
        WHERE r.id = ? AND r.state IN ('waiting', 'saving', 'failed')`,
    )
    .bind(secretId, action, now(), by.ask)
}

/**
 * What a file key's `previous_fingerprint` notes, as JSON, of each value its places hold. `old`: the end date the
 * description had when that value came beside or after another; it is the other key's, any later one is its own. `own`:
 * the end date the key had while every place held that value; when it is put back, a date that came since is not its.
 */
interface EndNote {
  old?: string | null
  own?: string | null
}

/** Only values a place still holds count, and `held` names them: one that left may come back as a new one. */
export async function endNotes(db: Db, secretId: string, note: string | null): Promise<{ held: Set<string>; notes: Map<string, EndNote> }> {
  const places = await db
    .prepare("SELECT DISTINCT fingerprint FROM places WHERE secret_id = ? AND fingerprint <> ''")
    .bind(secretId)
    .all<{ fingerprint: string }>()
  const held = new Set(places.results.map((place) => place.fingerprint))
  const noted = note?.startsWith('{') ? Object.entries(JSON.parse(note) as Record<string, EndNote>) : []
  return { held, notes: new Map(noted.filter(([fp]) => held.has(fp))) }
}

/** Whether the end date in a description is another value's than the one this note is of. */
export function notItsEnd(note: EndNote | undefined, details: string | null): boolean {
  const end = endDay(details)
  return end !== null && note !== undefined && (note.own === undefined ? end === note.old : end !== note.own)
}

/** A description in cleanDescription's spacing, unchecked: a stored one may be older than the form. */
const oneForm = (details: string) => details.replace(/[^\S\uFEFF]+/g, ' ').split('|').map((part) => part.trim()).join(' | ')

/**
 * A file key is a secrets row with no environments in Cloudflare; its places say where the copies are. The row, the
 * places, History's line and the end of the ask are one batch. No `by`: the report follows a save that has its line.
 * `also` is what a push adds to that batch, right after the places; its results come back. It is of a key on the list, so it makes none.
 */
async function upsertKey(db: Db, facts: Facts, by?: LineBy, removed: string[] = [], also: D1PreparedStatement[] = []): Promise<{ id: string; also: D1Result<Record<string, unknown>>[] }> {
  const found = await db
    .prepare('SELECT id, where_kind, details, fingerprint, previous_fingerprint FROM secrets WHERE app_id = ? AND name = ? AND deleted_at IS NULL')
    .bind(facts.appId, facts.key)
    .first<{ id: string; where_kind: string; details: string | null; fingerprint: string; previous_fingerprint: string | null }>()
  if (found && found.where_kind !== 'file') throw new BadRequest(IN_CLOUDFLARE)
  // A create that is sending this name to Cloudflare right now would leave a value there with no record.
  const claimed = await db
    .prepare('SELECT 1 FROM name_claims WHERE app_id = ? AND name = ? AND at > ?')
    .bind(facts.appId, facts.key, new Date(Date.now() - SAVING_STUCK_MS).toISOString())
    .first()
  if (claimed) throw new BadRequest('that name is being saved to Cloudflare right now: try again in a few minutes')
  const at = now()
  const fp = facts.fingerprint ?? facts.places.find((p) => p.fingerprint)?.fingerprint ?? ''
  const length = facts.length ?? 0
  const recipe = facts.recipe ? JSON.stringify(facts.recipe) : null
  // The value a test in this report was made with. Only the reported places that hold it get the verdict.
  const tested = facts.fingerprint ?? facts.places.find((p) => p.env === facts.env && p.fingerprint)?.fingerprint ?? (fp || null)
  const places = facts.places.map((place) => ({ ...place, test: place.fingerprint === tested ? facts.test : null }))
  const writes: D1PreparedStatement[] = []
  let dated: D1PreparedStatement[] = []
  let id: string
  if (found) {
    id = found.id
    // The first environment each of these happens in: one with no place yet, and one whose value changes.
    let added: EnvName | undefined
    let changed: EnvName | undefined
    let differs = false
    const stored = found.details ?? ''
    const { held, notes } = await endNotes(db, id, found.previous_fingerprint)
    for (const place of facts.places) {
      const record = await onRecord(db, id, place)
      const envName = place.env === 'prod' ? 'prod' : 'dev'
      if (!record.held) added ??= envName
      else if (place.fingerprint && record.differs && (record.moved || !record.known)) changed ??= envName
      if (record.differs) differs = true
      // A value beside or after another known one: until now the description was the other one's.
      const value = place.fingerprint
      if (value && !notes.has(value) && (record.moved || (held.size && !held.has(value)))) {
        const [only] = held
        if (held.size === 1 && !held.has(value) && !notItsEnd(notes.get(only!), stored)) notes.set(only!, { ...notes.get(only!), own: endDay(stored) })
        notes.set(value, { old: endDay(stored) })
      }
    }
    const reported = new Set(facts.places.flatMap((place) => place.fingerprint ?? []))
    if (!reported.size) reported.add(fp || found.fingerprint)
    // The stored description sent back says nothing new. Any other is taken, but not the old key's end date again.
    let details = facts.details && oneForm(facts.details) !== oneForm(stored) ? facts.details : null
    const end = endDay(details)
    if (details && end && [...reported].some((value) => notes.get(value)?.old === end && !notItsEnd(notes.get(value), stored))) {
      details = withEndOf(details, stored)
    }
    const text = details ?? stored
    if (reported.size === 1) {
      const [value] = reported
      const note = notes.get(value!)
      if (details && note?.own !== undefined && end !== note.old) note.own = endDay(details)
      if (notItsEnd(note, text)) dated = dropOldDate(db, id, text, value!)
    }
    // A verdict belongs to a value: a report that brings another one for the same env drops it, unless a new one comes.
    if (!facts.test && differs) writes.push(db.prepare("UPDATE secrets SET test_state = 'unverified', test_at = NULL WHERE id = ?").bind(id))
    if (by && 'ask' in by) {
      const held = await db.prepare('SELECT 1 FROM places WHERE secret_id = ? AND env = ?').bind(id, facts.env).first()
      writes.push(keyLine(db, facts, id, held ? 'replace' : 'create', facts.env, by))
    } else if (by && (changed || added)) {
      writes.push(keyLine(db, facts, id, changed ? 'replace' : 'create', (changed ?? added)!, by))
    }
    writes.push(db
      .prepare(
        `UPDATE secrets SET provider = COALESCE(?, provider), details = COALESCE(?, details, ?), paid = COALESCE(?, paid), env = ?,
                           previous_fingerprint = COALESCE(?, previous_fingerprint),
                           test_state = COALESCE(?, test_state), test_at = CASE WHEN ? THEN ? ELSE test_at END,
                           fingerprint = CASE WHEN ? <> '' THEN ? ELSE fingerprint END,
                           length = CASE WHEN ? > 0 THEN ? ELSE length END, test_recipe = COALESCE(?, test_recipe), updated_at = ?
          WHERE id = ?`,
      )
      .bind(
        facts.provider, details, facts.born ?? null, facts.paid === null ? null : facts.paid ? 1 : 0, facts.env,
        notes.size ? JSON.stringify(Object.fromEntries(notes)) : null, facts.test?.state ?? null, facts.test ? 1 : 0, facts.test?.at ?? null, fp, fp, length, length, recipe, at, id,
      ))
  } else {
    if (also.length) throw new BadRequest(KEY_GONE)
    id = 'sec_' + crypto.randomUUID()
    writes.push(db
      .prepare(
        `INSERT INTO secrets (id, app_id, name, provider, details, preview, fingerprint, length, state, created_at, updated_at,
                              test_state, test_at, where_kind, paid, env, test_recipe)
         VALUES (?, ?, ?, ?, ?, '••••••', ?, ?, 'file', ?, ?, ?, ?, 'file', ?, ?, ?)`,
      )
      .bind(id, facts.appId, facts.key, facts.provider, facts.details ?? facts.born ?? null, fp, length, at, at, facts.test?.state ?? 'unverified', facts.test?.at ?? null, facts.paid ? 1 : 0, facts.env, recipe))
    if (by) writes.push(keyLine(db, facts, id, 'create', facts.env, by))
  }
  writes.push(...placeStatements(db, id, places))
  const first = writes.length
  writes.push(...also)
  // Asked again as it goes: a look or a save may have found the key there meanwhile.
  writes.push(...removed.map((place) => db.prepare("DELETE FROM places WHERE id = ? AND secret_id = ? AND on_cloudflare = 'gone'").bind(place, id)))
  writes.push(...dated)
  if (by && 'ask' in by) {
    writes.push(db
      .prepare("UPDATE requests SET state = 'saved', ticked = 1, result = ?, error = NULL, updated_at = ? WHERE id = ? AND state IN ('waiting', 'saving', 'failed')")
      .bind(JSON.stringify(by.result), at, by.ask))
  }
  const done = await db.batch<Record<string, unknown>>(writes)
  return { id, also: done.slice(first, first + also.length) }
}

/** The key of that name an app holds now, if it has one. */
function recorded(db: Db, slug: string, key: string) {
  return db
    .prepare('SELECT s.details, s.where_kind FROM secrets s JOIN apps a ON a.id = s.app_id WHERE a.slug = ? AND s.name = ? AND s.deleted_at IS NULL')
    .bind(slug, key)
    .first<{ details: string | null; where_kind: string }>()
}

/** A description in the team's form, or the one its key has: older than the form, or longer since a replace. */
function ownOrClean(sent: unknown, own: string | null | undefined): string {
  try {
    return cleanDescription(sent)
  } catch (refusal) {
    if (!own || typeof sent !== 'string' || oneForm(sent) !== oneForm(own)) throw refusal
    return own
  }
}

/**
 * The description a facts report gives a key, in the team's form; a recorded key may send its old one unchanged.
 * The report after a save sends none, and records the key itself when its result post was lost: there the description
 * of the request it names stands in. A key not yet recorded must get one.
 */
async function newKeyDetails(db: Db, of: { slug: string; key: string; env: EnvName }, sent: unknown, request: unknown): Promise<string | null> {
  const known = await recorded(db, of.slug, of.key)
  const given = typeof sent === 'string' ? sent.trim() : ''
  if (given) return ownOrClean(given, known?.details)
  if (known?.details) return null
  const named =
    typeof request !== 'string'
      ? null
      : await db
          .prepare("SELECT r.details FROM requests r JOIN apps a ON a.id = r.app_id WHERE a.slug = ? AND r.key = ? AND r.env = ? AND r.where_to = 'file' AND r.id = ?")
          .bind(of.slug, of.key, of.env, request)
          .first<{ details: string | null }>()
  if (!named?.details && !known) throw new BadRequest(UNDESCRIBED)
  return named?.details ?? null
}

/**
 * The places a facts report takes off the list, as ids. An agent corrects a place by recording the right one and
 * removing the wrong one, and only one that Cloudflare said is gone: no token can hide a key that is there. A place not
 * on the list is no fault, so that a report can be sent twice.
 */
async function placesToRemove(db: Db, of: { slug: string; key: string }, value: unknown, added: PlaceIn[]): Promise<string[]> {
  const named = cleanPlaces(value, 'prod').map((place, i) => {
    const { env: sent } = (value as Record<string, unknown>[])[i]!
    if (place.machine !== 'cloudflare' || typeof sent !== 'string') throw new BadRequest('a place to remove is one on cloudflare, with its environment')
    // As the list gives it: a Worker's testing place says uat.
    return { ...place, env: sent.trim().toLowerCase() === 'uat' ? 'uat' : place.env }
  })
  if (!named.length) return []
  const same = (a: Pick<PlaceRow, 'kind' | 'where_at' | 'machine' | 'env'>, b: typeof a) =>
    a.kind === b.kind && a.where_at === b.where_at && a.machine === b.machine && a.env === b.env
  if (named.some((place) => added.some((one) => same(one, place)))) throw new BadRequest('a place cannot be recorded and removed in one report')
  const ofKey = 'FROM secrets s JOIN apps a ON a.id = s.app_id'
  const isKey = 'a.slug = ? AND s.name = ? AND s.deleted_at IS NULL'
  const [places, envs] = await db.batch<PlaceRow & { app_kind: AppKind; worker: string }>([
    db.prepare(`SELECT p.* ${ofKey} JOIN places p ON p.secret_id = s.id WHERE ${isKey}`).bind(of.slug, of.key),
    db.prepare(`SELECT e.env, a.kind AS app_kind, a.worker ${ofKey} JOIN secret_envs e ON e.secret_id = s.id WHERE ${isKey} AND e.state <> 'deleted'`).bind(of.slug, of.key),
  ])
  const going = places!.results.filter((place) => named.some((one) => same(one, place)))
  for (const place of going) {
    if (place.on_cloudflare !== 'gone') throw new BadRequest(`Keystore did not find that the key is gone from ${place.where_at}, so that place stays`)
    const target = cloudflareTarget(place)
    const saves = envs!.results.some(
      (one) => target?.kind === one.app_kind && target.name === layerTarget(one.app_kind, one.worker, one.env) && (one.app_kind === 'worker' || one.env === place.env),
    )
    if (saves) throw new BadRequest(`Keystore itself saves this key to ${place.where_at}, so that place stays`)
  }
  if (going.length && going.length === places!.results.length && !added.length) throw new BadRequest('that is the only place of this key: record where it is now in the same report')
  return going.map((place) => place.id)
}

/** The laptop records a file key's facts (also for the later move of the key files): the key and its places. */
export async function keyFacts(request: Request, env: Env, actor: string): Promise<Response> {
  const body = await readBody(request)
  const slug = cleanSlug(body.app)
  const key = cleanFileKey(body.key)
  const envName = cleanEnv(body.env)
  const places = cleanPlaces(body.places, envName)
  const length = body.length ?? undefined
  if (length !== undefined && (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > 100000)) {
    throw new BadRequest('a length is a whole number')
  }
  const recipe = body.testRecipe === undefined || body.testRecipe === null ? null : fileRecipe(cleanRecipe(body.testRecipe))
  if (!recipe && body.testRecipe) throw new BadRequest('a check recipe is a web call over https that says where {value} goes')
  const reported = !!body.test && typeof body.test === 'object'
  const given = (reported ? body.test : {}) as Record<string, unknown>
  const state = (['works', 'refused', 'no_answer', 'unverified'] as const).includes(given.state as TestState)
    ? (given.state as TestState)
    : 'unverified'
  const at =
    state === 'unverified' ? null : typeof given.at === 'string' && !Number.isNaN(Date.parse(given.at)) ? new Date(given.at).toISOString() : now()
  // Before the app is made: a refused report leaves nothing behind.
  const details = await newKeyDetails(env.DB, { slug, key, env: envName }, body.details, body.request)
  const removed = await placesToRemove(env.DB, { slug, key }, body.remove, places)
  const app = await ensureFileApp(env.DB, slug, actor)
  // The laptop names a request in the facts only after that save succeeded. A saved one has its line already; one still
  // open or failed lost its result post and ends here as saved. Whatever became of it, the line is by who asked.
  await expireOverdue(env.DB)
  const named =
    typeof body.request !== 'string'
      ? null
      : await env.DB
          .prepare(`SELECT r.id, r.state, r.env, r.why, ${ASKER} AS asker FROM requests r WHERE r.id = ? AND r.app_id = ? AND r.key = ? AND r.where_to = 'file'`)
          .bind(body.request, app.id, key)
          .first<{ id: string; state: string; env: EnvName; why: string | null; asker: string }>()
  const fingerprint = places.find((p) => p.fingerprint)?.fingerprint
  const open = named?.env === envName && ['waiting', 'saving', 'failed'].includes(named.state)
  const tested = state === 'works' || state === 'refused' ? state : 'no test'
  const by: LineBy | undefined =
    open && length && fingerprint
      ? { ask: named!.id, result: { length, fingerprint, tested } }
      : named?.state === 'saved'
        ? undefined
        : named
          ? { actor: named.asker, why: named.why }
          : { actor }
  const { id } = await upsertKey(env.DB, {
    appId: app.id,
    key,
    env: envName,
    provider: cleanText(body.provider, 40),
    details,
    paid: body.paid === undefined || body.paid === null ? null : bool(body.paid),
    places,
    test: reported ? { state, at, detail: null } : null,
    length,
    recipe,
  }, by, removed)
  return json({ id, places: places.length, ...(body.remove ? { removed: removed.length } : {}) }, 201)
}

const cloudflareWord = (value: unknown, what: string): string => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(value)) throw new BadRequest(`${what} is letters, digits, hyphens and underscores`)
  return value
}

/**
 * A computer's own Keystore pushed a key's file to a Worker: the Worker becomes a place of the key, with one line in History. One
 * secret there holds one key, so every other place that names it goes, of any environment and any key.
 */
export async function keyPushed(id: string, request: Request, env: Env, actor: string): Promise<Response> {
  const db = env.DB
  const body = await readBody(request)
  if (body.env !== 'prod' && body.env !== 'dev') throw new BadRequest('an environment is dev or prod')
  const envName: EnvName = body.env
  const account = cloudflareWord(body.account, 'an account')
  const worker = cloudflareWord(body.worker, 'a Worker')
  const name = cleanName(body.name)
  const fingerprint = cleanFingerprint(body.fingerprint)
  if (!fingerprint) throw new BadRequest('a push needs the fingerprint of the value')
  const key = await db.prepare(HELD_SQL + ' AND s.id = ?').bind(id).first<Held>()
  if (!key) throw new BadRequest(KEY_GONE)
  if (key.where_kind !== 'file') throw new BadRequest(IN_CLOUDFLARE)
  const filed = await db.prepare("SELECT 1 FROM places WHERE secret_id = ? AND kind = 'file' AND machine = ? AND env = ?").bind(id, THIS_COMPUTER, envName).first()
  if (!filed) throw new BadRequest(`this key has no ${envName} file on this computer`)

  const place: PlaceIn = { kind: 'worker', where_at: worker, machine: 'cloudflare', env: envName, fingerprint, checked_at: now() }
  // In the batch that writes the place: of pushes at the same moment, the last one alone has the secret.
  const { also: [taken] } = await upsertKey(db, { appId: key.app_id, key: key.name, env: envName, provider: null, paid: null, places: [place], test: null }, undefined, [], [
    db
      .prepare(
        `DELETE FROM places WHERE kind = 'worker' AND machine = 'cloudflare' AND cloudflare_account = ? AND where_at = ? AND cloudflare_name = ?
            AND NOT (secret_id = ? AND env = ?) RETURNING secret_id`,
      )
      .bind(account, worker, name, id, envName),
    db
      .prepare("UPDATE places SET cloudflare_name = ?, cloudflare_account = ? WHERE secret_id = ? AND kind = 'worker' AND machine = 'cloudflare' AND where_at = ? AND env = ?")
      .bind(name, account, id, worker, envName),
    db
      .prepare(
        `INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
         SELECT ?, ?, name, ?, 'push', 'ok', ?, ?, ? FROM apps WHERE id = ?`,
      )
      .bind(id, key.name, envName, `the Worker ${worker}, as ${name}`, actor, now(), key.app_id),
  ])
  // The pushed key's own end date was looked at in that batch.
  for (const other of new Set(taken!.results.map((lost) => lost.secret_id as string))) if (other !== id) await lookAtOldDate(db, other)
  return json({ ok: true }, 201)
}

/** A key that lost a place without a report of its own: the old key's end date goes when its places all hold the value that came after. */
async function lookAtOldDate(db: Db, id: string): Promise<void> {
  const key = await db
    .prepare('SELECT details, previous_fingerprint FROM secrets WHERE id = ? AND deleted_at IS NULL')
    .bind(id)
    .first<{ details: string | null; previous_fingerprint: string | null }>()
  if (!key) return
  const { held, notes } = await endNotes(db, id, key.previous_fingerprint)
  const [value] = held
  if (held.size === 1 && notItsEnd(notes.get(value!), key.details)) await db.batch(dropOldDate(db, id, key.details, value!))
}

// ---- the console ----

/** The open requests, and a saved or cancelled one for 10 seconds after. It writes only when a row is overdue. */
export async function listRequests(env: Env, folder: KeysFolder): Promise<Response> {
  await expireOverdue(env.DB)
  const opened = new Date(Date.now() - KEEP_OPEN_MS).toISOString()
  const recent = new Date(Date.now() - SHOW_SAVED_MS).toISOString()
  const rows = await env.DB
    .prepare(
      ROW_SQL +
        ` WHERE r.dismissed_at IS NULL
            AND CASE WHEN r.group_id IS NULL THEN
                  r.state IN ('waiting', 'saving')
                  OR (r.state IN ('failed', 'expired') AND r.updated_at >= ?)
                  OR (r.state IN ('saved', 'cancelled') AND r.updated_at >= ?)
                -- A group is shown whole while a place is open, and a minute after its last one ended.
                -- An agent's group that ran out stays a day, as a plain ask does.
                ELSE EXISTS (SELECT 1 FROM requests o WHERE o.group_id = r.group_id AND (${LIVE} OR o.updated_at >= ?
                       OR (o.state = 'expired' AND o.ticked = 1 AND o.updated_at >= ? AND json_extract(o.asked_by, '$.email') IS NULL))) END
          ORDER BY r.asked_at, r.group_id, CASE r.env WHEN 'prod' THEN 0 WHEN 'uat' THEN 1 ELSE 2 END, r.id`,
    )
    .bind(opened, recent, new Date(Date.now() - SHOW_ENDED_GROUP_MS).toISOString(), opened)
    .all<RequestRow>()
  // One row per group stands for it.
  const firsts = new Map(rows.results.filter((row) => row.group_id).map((row) => [row.group_id, row]))
  const groups = (await Promise.all([...firsts.values()].map((row) => currentKey(env.DB, row, folder)))).filter(Boolean)
  return json({ now: Math.floor(Date.now() / 1000), requests: rows.results.map(toRequest), groups })
}

/** A Cloudflare request saved: the value goes through today's create (or replace, for the environment asked) and is dropped. */
export async function saveRequest(id: string, request: Request, env: Env, deps: SaveDeps): Promise<Response> {
  const body = await readBody(request)
  await expireOverdue(env.DB)
  const row = await loadRow(env.DB, id)
  if (row.where_to !== 'cloudflare') throw new BadRequest('this key is saved on the laptop, not through Keystore')
  if (row.state !== 'waiting' && row.state !== 'failed') throw new BadRequest('that request is ' + row.state)
  if (row.superseded) throw new BadRequest('a newer request took over that one')
  const values = body.values && typeof body.values === 'object' ? (body.values as Record<string, unknown>) : {}
  const value = cleanValue(values[row.key])

  // Checked and set in one statement: of two saves at once, only one may push.
  const claimed = now()
  const claim = await env.DB.prepare(
    "UPDATE requests SET state = 'saving', ticked = 1, progress = ?, error = NULL, updated_at = ? WHERE id = ? AND state IN ('waiting', 'failed') AND superseded = 0 AND " + PLACE_FREE,
  )
    .bind(JSON.stringify({ done: 1, steps: SAVE_STEPS, at: claimed }), claimed, id)
    .run()
  if (!claim.meta.changes) {
    const { state } = await loadRow(env.DB, id)
    throw new BadRequest(state === 'waiting' || state === 'failed' ? STILL_SAVING : 'that request is ' + state)
  }
  try {
    const existing = await env.DB
      .prepare('SELECT id, where_kind FROM secrets WHERE app_id = ? AND name = ? AND deleted_at IS NULL')
      .bind(row.app_id, row.key)
      .first<{ id: string; where_kind: string }>()
    if (row.kind === 'replace' && existing?.where_kind !== 'cloudflare') throw new BadRequest('no such key in Cloudflare any more')
    const saved = existing
      ? await deps.replace(existing.id, { value }, env, row.asker, row.env, claimed)
      : await deps.create({ appId: row.app_id, name: row.key, value, envs: [row.env], provider: row.provider, details: row.details }, env, row.asker, claimed)
    const bad = saved.results.find((entry) => !entry.ok)
    if (bad) {
      const error = cleanText(bad.detail, 200) ?? 'Cloudflare did not take the value'
      await setState(env.DB, id, 'failed', { error }, NOT_CANCELLED)
      // `kept`: Cloudflare did not take the value, so the old one is still in force.
      return json({ ok: false, error, ...(saved.kept.includes(row.env) && { kept: true }), request: toRequest(await loadRow(env.DB, id)) })
    }
    await env.DB.prepare("UPDATE secrets SET paid = ?, where_kind = 'cloudflare', details = COALESCE(details, ?) WHERE id = ?")
      .bind(row.paid, row.details, saved.secret.id)
      .run()
    await setState(env.DB, id, 'saved', {
      progress: { done: SAVE_STEPS.length, steps: SAVE_STEPS },
      result: { length: saved.secret.length, fingerprint: saved.secret.fingerprint, tested: 'no test' },
    }, NOT_CANCELLED)
    return json({ ok: true, request: toRequest(await loadRow(env.DB, id)) })
  } catch (error) {
    const sentence = error instanceof BadRequest ? error.message : 'something failed on our side'
    await setState(env.DB, id, 'failed', { error: sentence }, NOT_CANCELLED)
    if (!(error instanceof BadRequest)) {
      console.error(JSON.stringify({ event: 'error', path: 'request-save', message: (error as Error).message }))
      await recordFailure(env.DB, 'request-save', error)
    }
    return json({ ok: false, error: sentence, request: toRequest(await loadRow(env.DB, id)) })
  }
}

export async function cancelRequest(id: string, env: Env): Promise<Response> {
  await expireOverdue(env.DB)
  // Checked and set in one statement: a save that claimed the request in between keeps it.
  const at = now()
  const [, claim] = await env.DB.batch([
    askLine(env.DB, 'cancelled', '?', "r.id = ? AND r.state IN ('waiting', 'failed') AND r.dismissed_at IS NULL", at, id),
    env.DB
      .prepare("UPDATE requests SET state = 'cancelled', error = NULL, updated_at = ? WHERE id = ? AND state IN ('waiting', 'failed')")
      .bind(at, id),
    groupLine(env.DB, 'cancelled', at),
  ])
  if (!claim.meta.changes) throw new BadRequest('that request is ' + (await loadRow(env.DB, id)).state)
  return json({ ok: true })
}

export async function dismissRequest(id: string, env: Env): Promise<Response> {
  await expireOverdue(env.DB)
  const row = await loadRow(env.DB, id)
  if (row.state !== 'expired' && row.state !== 'failed') throw new BadRequest('only an expired or failed request can be dismissed')
  // An expired ask got its line when it expired.
  await env.DB.batch([
    askLine(env.DB, 'failed', 'r.updated_at', "r.id = ? AND r.state = 'failed' AND r.dismissed_at IS NULL", id),
    env.DB.prepare("UPDATE requests SET dismissed_at = ? WHERE id = ? AND state IN ('expired', 'failed')").bind(now(), id),
  ])
  return json({ ok: true })
}
