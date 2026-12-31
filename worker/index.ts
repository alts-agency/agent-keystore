// Keystore's Worker: the API the console reads and writes, plus the static app. A value arrives in a request body,
// is pushed to Cloudflare, and is dropped from memory — it is never written to D1, never logged, never returned.

import type {
  ApiActivity,
  ApiApp,
  AppKind,
  ApiBootstrap,
  ApiEnvState,
  ApiPushResult,
  ApiSecret,
  ApiSecretResult,
  ApiTest,
  ApiToken,
  ApiTokenMinted,
  SecretState,
  TargetEnv,
  TestRecipe,
  TestState,
} from '../shared/types'
import { ENVS, KEY_GONE, PROJECT_GONE } from '../shared/types'
import { cloudflareTarget } from '../shared/naming'
import { isOwn, NOT_OWN } from '../shared/own'
import {
  aggregateTest,
  BadRequest,
  cleanEnvs,
  cleanName,
  cleanRecipe,
  cleanText,
  cleanValue,
  destinationFor,
  envsFor,
  fingerprint,
  isEnv,
  layerTarget,
  pagesEnvFor,
  preview,
  scriptFor,
  UNDESCRIBED,
  cleanDescription,
} from './core'
import {
  CloudflareError,
  pagesProjects,
  secretsStore,
  STORE_NAME_MAX,
  storeName,
  type Place,
  type ValueLayer,
} from './cloudflare'
import { mockPagesLayer, mockValueLayer } from './mock'
import { sameOrigin, whoIs } from './access'
import { bearer, hashToken, mintToken, tokenActor } from './tokens'
import { lookOnCloudflare } from './oncloudflare'
import { recordFailure, routeOf } from './failures'
import { agentDelete, deleteResult, startDelete } from './deletes'
import { listKeys, oneKey, searchKeys } from './keylist'
import { keyTests } from './keytests'
import {
  agentRequest,
  cancelGroup,
  cancelRequest,
  chooseGroup,
  startReplace,
  createRequest,
  dismissGroup,
  dismissRequest,
  endAsks,
  keyFacts,
  keysFolderOf,
  keyPushed,
  listRequests,
  expireOverdue,
  requestProgress,
  requestResult,
  saveRequest,
  placeStatements,
  dropOldDate,
  endNotes,
  notItsEnd,
  type PlaceIn,
  type SaveDeps,
} from './requests'

export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  ENVIRONMENT?: string
  DEV_USER?: string
  POLICY_AUD?: string
  TEAM_DOMAIN?: string
  CF_ACCOUNT_ID?: string
  CF_API_TOKEN?: string
  CF_STORE_ID?: string
  CF_MOCK?: string
  /** The desktop's `keys` folder; without it no file place can be replaced. A computer's own Keystore does not read it (`keysFolderOf`). */
  DESKTOP_KEYS?: string
}

interface AppRow {
  id: string
  name: string
  slug: string
  kind: AppKind
  worker: string
  repo: string | null
}

interface SecretRow {
  id: string
  app_id: string
  name: string
  label: string | null
  provider: string | null
  provider_ref: string | null
  cloned_from: string | null
  details: string | null
  preview: string
  fingerprint: string
  length: number
  state: SecretState
  pushed_at: string | null
  replaced_at: string | null
  updated_at: string
  test_state: TestState | null
  test_at: string | null
  test_detail: string | null
  test_recipe: string | null
  app_name: string
  app_slug: string
  kind: AppKind
  worker: string
}

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const TEST_STATES: readonly TestState[] = ['works', 'refused', 'no_answer', 'unverified']
const now = () => new Date().toISOString()

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS })
}

/** A computer's own Keystore: it keeps keys on that computer, so it has no Cloudflare to lack and no stand-in, whatever else is set. */
const onComputer = (env: Env) => env.ENVIRONMENT === 'computer'

/** The settings a live Keystore lacks, by name: with one missing nothing may be written, as only the stand-in would take it. */
function missingSettings(env: Env): string[] {
  if (onComputer(env) || env.ENVIRONMENT === 'development' || env.CF_MOCK === '1') return []
  return (['CF_ACCOUNT_ID', 'CF_API_TOKEN', 'CF_STORE_ID'] as const).filter((name) => !env[name])
}

function needCloudflare(env: Env): void {
  if (onComputer(env)) throw new BadRequest('This Keystore keeps keys in files on this computer.')
  const missing = missingSettings(env)
  if (!missing.length) return
  const names = missing.length === 1 ? `setting ${missing[0]} is` : `settings ${missing.slice(0, -1).join(', ')} and ${missing.at(-1)} are`
  throw new BadRequest(`Keystore is not connected to Cloudflare and saves nothing: its ${names} missing.`)
}

/** The store when an account, a token and a store id exist; the D1 stand-in only in development or when CF_MOCK asks for it. */
export function valueLayer(env: Env): ValueLayer {
  needCloudflare(env)
  if (env.CF_ACCOUNT_ID && env.CF_API_TOKEN && env.CF_STORE_ID && env.CF_MOCK !== '1') {
    return secretsStore({ accountId: env.CF_ACCOUNT_ID, token: env.CF_API_TOKEN, storeId: env.CF_STORE_ID })
  }
  return mockValueLayer(env.DB)
}

/** The layer for one environment of an app: the Worker's store, or the Pages project's own variables. */
export type LayerFor = (env: TargetEnv) => ValueLayer

export function layerFor(env: Env, kind: AppKind): LayerFor {
  needCloudflare(env)
  if (kind === 'worker') {
    const store = valueLayer(env)
    return () => store
  }
  if (env.CF_ACCOUNT_ID && env.CF_API_TOKEN && env.CF_STORE_ID && env.CF_MOCK !== '1') {
    const credentials = { accountId: env.CF_ACCOUNT_ID, token: env.CF_API_TOKEN }
    return (target) => pagesProjects(credentials, pagesEnvFor(target))
  }
  return (target) => mockPagesLayer(env.DB, pagesEnvFor(target))
}

/** Nothing reaches Cloudflare: the stand-in takes it, or a live Keystore lacks a setting and refuses it. */
export function usingMock(env: Env): boolean {
  return !onComputer(env) && (!(env.CF_ACCOUNT_ID && env.CF_API_TOKEN && env.CF_STORE_ID) || env.CF_MOCK === '1')
}

async function readBody<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T
  } catch {
    throw new BadRequest('the request body is not JSON')
  }
}

/** Evidence from the window, not a claim by the console: what it saw, when, and one line of detail. */
function cleanTest(value: unknown): ApiTest {
  if (!value || typeof value !== 'object') return { state: 'unverified', at: null, detail: null }
  const record = value as Record<string, unknown>
  const state = TEST_STATES.includes(record.state as TestState) ? (record.state as TestState) : 'unverified'
  const at =
    typeof record.at === 'string' && !Number.isNaN(Date.parse(record.at))
      ? new Date(record.at).toISOString()
      : state === 'unverified'
        ? null
        : now()
  return { state, at, detail: cleanText(record.detail, 140) }
}

async function loadApps(db: D1Database): Promise<ApiApp[]> {
  const apps = await db.prepare('SELECT id, name, slug, kind, worker, repo FROM apps ORDER BY name').all<AppRow>()
  const counts = await db
    .prepare('SELECT app_id, COUNT(*) AS total FROM secrets WHERE deleted_at IS NULL GROUP BY app_id')
    .all<{ app_id: string; total: number }>()
  const byApp = new Map(counts.results.map((row) => [row.app_id, row.total]))
  return apps.results.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    worker: row.worker,
    repo: row.repo,
    secrets: byApp.get(row.id) ?? 0,
    keys: byApp.get(row.id) ?? 0,
    cloudflare: row.worker !== '',
  }))
}

/** The entry a Worker's wrangler config must list, or its next deploy removes the binding. Names only, never a value. */
export function pasteEntry(storeId: string, binding: string, secretName: string): string {
  return `{ "binding": "${binding}", "store_id": "${storeId}", "secret_name": "${secretName}" }`
}

/** Pauses between the two reads of a binding list: Cloudflare sometimes lists a new binding a moment late. */
export const listing = { waitMs: 2000 }

/** With no `storeId` there is no entry to paste: it would name no store. */
async function loadSecrets(db: D1Database, storeId?: string): Promise<ApiSecret[]> {
  const rows = await db
    .prepare(
      `SELECT s.id, s.app_id, s.name, s.label, s.provider, s.provider_ref, s.cloned_from, s.details, s.preview,
              s.fingerprint, s.length, s.state, s.pushed_at, s.replaced_at, s.updated_at,
              s.test_state, s.test_at, s.test_detail, s.test_recipe,
              a.name AS app_name, a.slug AS app_slug, a.kind, a.worker
         FROM secrets s JOIN apps a ON a.id = s.app_id
        WHERE s.deleted_at IS NULL AND s.where_kind = 'cloudflare'
        ORDER BY a.name, s.name`,
    )
    .all<SecretRow>()

  const bySecret = new Map<string, ApiEnvState[]>()
  const kindOf = new Map(rows.results.map((row) => [row.id, row.kind]))
  if (rows.results.length) {
    // A subquery, not one bound id per key: D1 takes at most 100 bound values.
    const envRows = await db
      .prepare(
        `SELECT secret_id, env, state, pushed_at, binding, store_secret_name,
                test_state, test_at, test_detail FROM secret_envs
          WHERE secret_id IN (SELECT id FROM secrets WHERE deleted_at IS NULL AND where_kind = 'cloudflare')`,
      )
      .all<{
        secret_id: string
        env: TargetEnv
        state: SecretState
        pushed_at: string | null
        binding: string | null
        store_secret_name: string | null
        test_state: TestState | null
        test_at: string | null
        test_detail: string | null
      }>()
    for (const row of envRows.results) {
      const list = bySecret.get(row.secret_id) ?? []
      list.push({
        env: row.env,
        state: row.state,
        pushedAt: row.pushed_at,
        binding: row.binding,
        storeName: row.store_secret_name,
        test: { state: row.test_state ?? 'unverified', at: row.test_at, detail: row.test_detail },
        paste:
          kindOf.get(row.secret_id) === 'worker' && row.state === 'in_cloudflare' && row.binding && row.store_secret_name && storeId
            ? pasteEntry(storeId, row.binding, row.store_secret_name)
            : null,
      })
      bySecret.set(row.secret_id, list)
    }
  }

  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    appId: row.app_id,
    appName: row.app_name,
    appSlug: row.app_slug,
    kind: row.kind,
    worker: row.worker,
    label: row.label,
    provider: row.provider,
    providerRef: row.provider_ref,
    clonedFrom: row.cloned_from,
    details: row.details,
    preview: row.preview,
    fingerprint: row.fingerprint,
    length: row.length,
    state: row.state,
    pushedAt: row.pushed_at,
    replacedAt: row.replaced_at,
    updatedAt: row.updated_at,
    envs: (bySecret.get(row.id) ?? []).sort((a, b) => ENVS.indexOf(a.env) - ENVS.indexOf(b.env)),
    test: { state: row.test_state ?? 'unverified', at: row.test_at, detail: row.test_detail },
    testRecipe: parseRecipe(row.test_recipe),
  }))
}

function parseRecipe(text: string | null): TestRecipe | null {
  if (!text) return null
  try {
    return cleanRecipe(JSON.parse(text))
  } catch {
    return null
  }
}

async function loadActivity(db: D1Database): Promise<ApiActivity[]> {
  const rows = await db
    .prepare(
      'SELECT id, name, app_name AS appName, env, action, state, detail, actor, at FROM pushes ORDER BY at DESC, id DESC LIMIT 100',
    )
    .all<ApiActivity>()
  return rows.results
}

async function loadTokens(db: D1Database): Promise<ApiToken[]> {
  const rows = await db
    .prepare(
      `SELECT t.id, t.name, t.prefix, t.created_at, t.last_used_at, t.revoked_at, t.app_id,
              a.name AS app_name
         FROM agent_tokens t LEFT JOIN apps a ON a.id = t.app_id
        ORDER BY t.revoked_at IS NOT NULL, t.created_at DESC`,
    )
    .all<{
      id: string
      name: string
      prefix: string
      created_at: string
      last_used_at: string | null
      revoked_at: string | null
      app_id: string | null
      app_name: string | null
    }>()
  return rows.results.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    appId: row.app_id,
    appName: row.app_name,
  }))
}

async function bootstrap(env: Env, email: string): Promise<ApiBootstrap> {
  // History must show an ask that ran out while no console page was polling.
  await expireOverdue(env.DB)
  return {
    me: { email },
    mock: usingMock(env),
    unconnected: missingSettings(env).length > 0,
    environment: env.ENVIRONMENT ?? 'unset',
    apps: await loadApps(env.DB),
    secrets: await loadSecrets(env.DB, env.CF_STORE_ID),
    activity: await loadActivity(env.DB),
    tokens: await loadTokens(env.DB),
  }
}

/** What a push may rely on from the record: where a Worker already reads, and which store secret names are free. */
export interface PushRecord {
  /** Environments whose Worker was bound by an earlier push, so a new value in their store secret reaches it. */
  bound?: TargetEnv[]
  mayTakeOver?: (env: TargetEnv, secretName: string) => Promise<boolean>
}

/**
 * A store secret found by its name is ours to update only when that name can mean nothing else: it was not cut short,
 * "__" separates only the app, the key and the environment (app "a--b" with key C reads like app "a" with key B__C),
 * and no other key or environment has it on record.
 */
function mayTakeOver(db: D1Database, secretId: string, slug: string, name: string): PushRecord['mayTakeOver'] {
  return async (env, secretName) => {
    if (`${slug}__${name}__${env}`.length > STORE_NAME_MAX) return false
    if (slug.includes('--') || name.includes('__')) return false
    const other = await db
      .prepare(
        `SELECT 1 AS present FROM secret_envs
          WHERE store_secret_name = ? AND state <> 'deleted' AND NOT (secret_id = ? AND env = ?)`,
      )
      .bind(secretName, secretId, env)
      .first()
    return !other
  }
}

/**
 * Write one value into every chosen environment's Worker through the store, then read the bindings back. `took` names
 * the environments where the value is now in force, listed or not: the write went through, or it reached the store
 * secret a bound Worker already reads.
 */
export async function deliver(
  store: ValueLayer | LayerFor,
  app: { worker: string; name: string; slug: string; kind?: AppKind },
  secretName: string,
  value: string,
  envs: TargetEnv[],
  known: Partial<Record<TargetEnv, Place>> = {},
  record: PushRecord = {},
): Promise<{ results: ApiPushResult[]; places: Partial<Record<TargetEnv, Place>>; took: TargetEnv[]; kept: TargetEnv[] }> {
  const results: ApiPushResult[] = []
  const took: TargetEnv[] = []
  /** Cloudflare refused it: what was in force still is. A call it never answered proves nothing. */
  const kept: TargetEnv[] = []
  const places: Partial<Record<TargetEnv, Place>> = { ...known }
  const kind = app.kind ?? 'worker'
  for (const env of envs) {
    const script = destinationFor(kind, app.worker, env)
    const layer = typeof store === 'function' ? store(env) : store
    const where = layerTarget(kind, app.worker, env)
    try {
      const named = storeName(app.slug, secretName, env)
      const place = await layer.write(where, secretName, named, value, known[env], async () =>
        // Not a name this same push has just filled for another environment.
        Object.values(places).every((held) => held.secretName !== named) &&
        Boolean(await record.mayTakeOver?.(env, named)),
      )
      if (place) places[env] = place
      took.push(env)
      let listed = await layer.listed(where, secretName)
      if (!listed) {
        // Cloudflare lists a new binding late at times: read once more before calling it a miss.
        await new Promise((resolve) => setTimeout(resolve, listing.waitMs))
        listed = await layer.listed(where, secretName)
      }
      results.push({
        env,
        ok: listed,
        detail: !listed
          ? `${script} does not show the key yet.`
          : kind === 'pages'
            ? `${script} holds it; it takes effect at the project's next deployment`
            : `${script} reads it from the store`,
      })
    } catch (error) {
      if (error instanceof CloudflareError && error.stored) {
        places[env] = error.stored
        if (record.bound?.includes(env)) took.push(env)
      }
      if (error instanceof CloudflareError && !error.stored && !took.includes(env) && error.status >= 400 && error.status < 500) kept.push(env)
      const message =
        error instanceof CloudflareError ? error.message : (error as Error).message || 'the save failed'
      results.push({ env, ok: false, detail: message })
    }
    // One line per push, and it names a secret and an environment, never a value.
    console.log(JSON.stringify({ event: 'push', secret: secretName, app: app.name, script, ok: results.at(-1)?.ok }))
  }
  return { results, places, took, kept }
}

function pushRows(
  env: Env,
  secretId: string,
  appName: string,
  secretName: string,
  results: ApiPushResult[],
  action: 'create' | 'replace' | 'delete' | 'test',
  actor: string,
  at: string,
  fp: string | null,
): D1PreparedStatement[] {
  return results.map((result) =>
    env.DB.prepare(
      `INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      secretId,
      secretName,
      appName,
      result.env,
      action,
      result.ok ? 'ok' : 'failed',
      result.ok ? (fp ? `fingerprint ${fp}` : (result.detail ?? null)) : result.detail,
      actor,
      at,
    ),
  )
}

async function recordPushes(...line: Parameters<typeof pushRows>): Promise<void> {
  const statements = pushRows(...line)
  if (statements.length) await line[0].DB.batch(statements)
}

export function stateOf(results: ApiPushResult[]): SecretState {
  return results.every((result) => result.ok) ? 'in_cloudflare' : 'push_failed'
}

/** A value that took hold without a confirmed push moves the places already on record, and claims no new one. */
async function movePlaces(env: Env, secretId: string, app: { worker: string; kind?: AppKind }, envs: TargetEnv[], fp: string): Promise<void> {
  if (!envs.length) return
  await env.DB.batch(
    envs.map((one) =>
      // The env too: a Pages project has one where_at for prod and dev.
      env.DB.prepare("UPDATE places SET fingerprint = ? WHERE secret_id = ? AND machine = 'cloudflare' AND where_at = ? AND env = ?").bind(
        fp,
        secretId,
        layerTarget(app.kind ?? 'worker', app.worker, one),
        one,
      ),
    ),
  )
}

/**
 * A push that succeeded is a place: the Worker script or the Pages project, with the fingerprint written there. Cloudflare
 * has just listed the name, so every place of the key that means this Worker or project is `there` from now on, however an
 * agent wrote it. Dated now and not `at`, which is from before the value was sent: a look that began in between must see it.
 */
async function placeRows(
  env: Env,
  secretId: string,
  app: { worker: string; kind?: AppKind },
  name: string,
  results: ApiPushResult[],
  at: string,
  fp: string | null,
): Promise<D1PreparedStatement[]> {
  const kind = app.kind ?? 'worker'
  const places: PlaceIn[] = results
    .filter((result) => result.ok)
    .map((result) => ({
      kind,
      where_at: layerTarget(kind, app.worker, result.env),
      machine: 'cloudflare',
      env: result.env,
      fingerprint: fp,
      checked_at: at,
    }))
  if (!places.length) return []
  const landed = now()
  const held = await env.DB.prepare("SELECT kind, where_at, machine, env, fingerprint, checked_at FROM places WHERE secret_id = ? AND machine = 'cloudflare'")
    .bind(secretId)
    .all<PlaceIn>()
  const same = held.results.filter((place) => {
    const target = cloudflareTarget(place)
    // A Worker's script says its environment, and an old uat place says dev; a Pages project has one name for both.
    return places.some((saved) => target?.kind === kind && target.name === saved.where_at && (kind === 'worker' || place.env === saved.env))
  })
  return [
    ...placeStatements(env.DB, secretId, places),
    ...[...places, ...same].map((place) =>
      env.DB.prepare(
        `UPDATE places SET on_cloudflare = 'there', on_cloudflare_at = ?, cloudflare_name = ?
          WHERE secret_id = ? AND kind = ? AND where_at = ? AND machine = 'cloudflare' AND env = ?`,
      ).bind(landed, name, secretId, place.kind, place.where_at, place.env),
    ),
  ]
}

const CLAIM_STUCK_MS = 5 * 60_000

/** Holds an app's key name while `run` sends it to Cloudflare. Checked and set in one statement: of two at once, one runs. */
async function withName<T>(db: D1Database, appId: string, name: string, run: () => Promise<T>): Promise<T> {
  const at = now()
  const claim = await db
    .prepare(
      `INSERT INTO name_claims (app_id, name, at) VALUES (?, ?, ?)
       ON CONFLICT (app_id, name) DO UPDATE SET at = excluded.at WHERE name_claims.at <= ?`,
    )
    .bind(appId, name, at, new Date(Date.now() - CLAIM_STUCK_MS).toISOString())
    .run()
  if (!claim.meta.changes) throw new BadRequest('That name is being saved in this project right now. Try again in a few minutes.')
  try {
    return await run()
  } finally {
    // A row left behind is taken over after CLAIM_STUCK_MS, so a failed release must not replace what `run` answered.
    try {
      await db.prepare('DELETE FROM name_claims WHERE app_id = ? AND name = ? AND at = ?').bind(appId, name, at).run()
    } catch (error) {
      console.error(JSON.stringify({ event: 'error', path: 'claim-release', message: (error as Error).message }))
      await recordFailure(db, 'claim-release', error)
    }
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message)
}

/**
 * An agent registers the project it works on, so the owner does not have to. It can only add: there is no route that
 * renames, repoints or deletes an app at any door. Two apps never reach the same place, and the log says who added it.
 */
async function createApp(request: Request, env: Env, actor: string): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (name.length < 1 || name.length > 60) throw new BadRequest('the name is 1 to 60 characters')
  const slug = typeof body.slug === 'string' ? body.slug : ''
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(slug)) {
    throw new BadRequest('a slug is lowercase letters, digits and hyphens, starts with a letter, at most 40 characters')
  }
  if (body.kind !== 'worker' && body.kind !== 'pages') throw new BadRequest('a kind is worker or pages')
  const kind: AppKind = body.kind
  const target = typeof body.target === 'string' ? body.target : ''
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(target)) {
    throw new BadRequest(
      'a target is a Cloudflare name: lowercase letters, digits, hyphens and underscores, at most 63 characters',
    )
  }
  const repo = cleanText(body.repo, 100)

  const existing = await env.DB.prepare('SELECT name, slug, kind, worker FROM apps').all<{
    name: string
    slug: string
    kind: AppKind
    worker: string
  }>()
  if (existing.results.some((row) => row.slug === slug)) throw new BadRequest(`the slug ${slug} is already an app`)
  for (const row of existing.results) {
    if (row.kind !== kind || !row.worker) continue
    if (kind === 'pages') {
      if (row.worker === target) throw new BadRequest(`${row.name} already holds the Pages project ${target}`)
      continue
    }
    // A Worker family is three scripts, so app "foo" and app "foo-dev" would both write to the script foo-dev.
    const held = new Set(ENVS.map((one) => scriptFor(row.worker, one)))
    const clash = ENVS.map((one) => scriptFor(target, one)).find((script) => held.has(script))
    if (clash) throw new BadRequest(`${row.name} already holds the Worker ${clash}`)
  }

  const id = `app_${crypto.randomUUID()}`
  const at = now()
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO apps (id, name, slug, kind, worker, repo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        id,
        name,
        slug,
        kind,
        target,
        repo,
        at,
      ),
      env.DB.prepare(
        `INSERT INTO pushes (secret_id, name, app_name, env, action, state, detail, actor, at)
         VALUES (NULL, ?, ?, NULL, 'app', 'ok', ?, ?, ?)`,
      ).bind(name, name, `${kind} ${target}`, actor, at),
    ])
  } catch (error) {
    if (isUniqueViolation(error)) throw new BadRequest(`the slug ${slug} is already an app`)
    throw error
  }
  const app = (await loadApps(env.DB)).find((row) => row.id === id)
  return json(app, 201)
}

async function createSecret(request: Request, env: Env, actor: string, describe = false): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  // A key an agent brings says what it is, so the owner can tell it apart later.
  if (describe) {
    if (!cleanText(body.details, 300)) throw new BadRequest(UNDESCRIBED)
    body.details = cleanDescription(body.details)
  }
  const { secret, results } = await createSecretFrom(body, env, actor)
  return json({ secret, results }, 201)
}

async function createSecretFrom(body: Record<string, unknown>, env: Env, actor: string, claimed?: string): Promise<{ secret: ApiSecret; results: ApiPushResult[]; kept: TargetEnv[] }> {
  const app = await env.DB.prepare('SELECT id, name, worker, slug, kind FROM apps WHERE id = ?')
    .bind(String(body.appId ?? ''))
    .first<{ id: string; name: string; worker: string; slug: string; kind: AppKind }>()
  if (!app) throw new BadRequest('Keystore does not know that project.')
  if (!app.worker) throw new BadRequest('That project keeps its keys in files, not on Cloudflare.')

  const name = cleanName(body.name)
  const value = cleanValue(body.value)
  const envs = cleanEnvs(body.envs)
  if (!envs.every((one) => envsFor(app.kind).includes(one))) {
    throw new BadRequest('a Pages project has no uat: pick prod or dev')
  }
  // The one rule: a description is stored and answered, so it may not carry the value. Spacing is ignored: the form changes it.
  const squash = (text: string) => text.replace(/\s+/g, '')
  if (value.length >= 8 && typeof body.details === 'string' && squash(body.details).includes(squash(value))) {
    throw new BadRequest('The description holds the key. Describe it without the key.')
  }
  const test = cleanTest(body.test)
  const recipe = cleanRecipe(body.testRecipe)
  const recipeJson = recipe ? JSON.stringify(recipe) : null
  const label = cleanText(body.label, 60)
  const providerRef = cleanText(body.providerRef, 60)
  const layer = layerFor(env, app.kind)
  return withName(env.DB, app.id, name, async () => {
    const existing = await env.DB.prepare(
      'SELECT 1 AS present FROM secrets WHERE app_id = ? AND name = ? AND deleted_at IS NULL',
    )
      .bind(app.id, name)
      .first<{ present: number }>()
    if (existing) throw new BadRequest('This project already has a key with this name. Replace it instead.')

    const at = claimed ?? now()
    const fp = await fingerprint(value)
    const id = `sec_${crypto.randomUUID()}`
    const delivered = await deliver(layer, app, name, value, envs, {}, {
      mayTakeOver: mayTakeOver(env.DB, id, app.slug, name),
    })
    const results = delivered.results
    const state = stateOf(results)

    const statements = [
      env.DB.prepare(
        `INSERT INTO secrets (id, app_id, name, label, provider, provider_ref, details, preview, fingerprint, length,
                              state, pushed_at, created_at, updated_at, test_state, test_at, test_detail, test_recipe)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        app.id,
        name,
        label,
        cleanText(body.provider, 40),
        providerRef,
        // A request's was checked when it was asked; one taken from a replaced key may be longer.
        cleanText(body.details, claimed ? Infinity : 300),
        preview(value),
        fp,
        value.length,
        state,
        results.some((result) => result.ok) ? at : null,
        at,
        at,
        test.state,
        test.at,
        test.detail,
        recipeJson,
      ),
      ...results.map((result) =>
        env.DB.prepare(
          `INSERT INTO secret_envs (secret_id, env, state, pushed_at, binding, store_secret_id, store_secret_name,
                                    test_state, test_at, test_detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          id,
          result.env,
          result.ok ? 'in_cloudflare' : 'push_failed',
          result.ok ? at : null,
          result.ok ? name : null,
          delivered.places[result.env]?.secretId ?? null,
          delivered.places[result.env]?.secretName ?? null,
          delivered.took.includes(result.env) ? test.state : null,
          delivered.took.includes(result.env) ? test.at : null,
          delivered.took.includes(result.env) ? test.detail : null,
        ),
      ),
      ...pushRows(env, id, app.name, name, results, 'create', actor, at, fp),
      ...(await placeRows(env, id, app, name, results, at, fp)),
    ]
    try {
      await env.DB.batch(statements)
    } catch (error) {
      // The pre-check above is the friendly path; the partial unique index is the guarantee. A second request that
      // slipped between the two gets the same answer, and the push it made is in the activity log.
      if (isUniqueViolation(error)) throw new BadRequest('This project already has a key with this name. Replace it instead.')
      throw error
    }
    const secret = (await loadSecrets(env.DB, env.CF_STORE_ID)).find((row) => row.id === id) as ApiSecret
    return { secret, results, kept: delivered.kept }
  })
}

async function replaceSecret(id: string, request: Request, env: Env, actor: string): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  const { secret, results } = await replaceSecretFrom(id, body, env, actor)
  return json({ secret, results })
}

/**
 * What History says of a key's environments: the value each last confirmed, and the value of a replace that has not
 * reached them all (`open`), because one still holds another value or missed its push. `before` is the value the record
 * had before its present one: a creation that landed nowhere leaves no other trace of it. `base` is the value all of them
 * held before they came apart: putting it back is no replace.
 */
async function historyOf(db: D1Database, secretId: string, before: string | null) {
  const lines = await db
    .prepare("SELECT env, action, state, detail FROM pushes WHERE secret_id = ? AND action IN ('create', 'replace', 'delete') ORDER BY id")
    .bind(secretId)
    .all<{ env: string; action: string; state: string; detail: string | null }>()
  const envs = new Map<string, { fp: string | null; missed: boolean }>()
  let landed = false
  let open: string | null = null
  let base: string | null = null
  for (const line of lines.results) {
    const old = envs.get(line.env)?.fp ?? null
    if (line.state !== 'ok') envs.set(line.env, { fp: old, missed: true })
    else if (line.action === 'delete') envs.delete(line.env)
    else {
      const fp = /^fingerprint ([0-9a-f]{8})$/.exec(line.detail ?? '')?.[1] ?? null
      const from = landed ? old : before
      const values = new Set([...envs.values()].flatMap((one) => one.fp ?? []))
      if (fp && !base && values.size === 1 && !values.has(fp)) base = [...values][0]!
      if (fp && from && from !== fp) open = fp === base ? null : fp
      landed = true
      envs.set(line.env, { fp: fp ?? old, missed: false })
    }
    const all = [...envs.values()]
    if (all.every((one) => !one.missed) && new Set(all.flatMap((one) => one.fp ?? [])).size < 2) open = base = null
  }
  return { envs, landed, open, base }
}

/**
 * Whether saving `fp` to these environments replaces another value, or finishes a replace that did. A save can take hold
 * unconfirmed and move the place already, so History's last confirmed value counts first, and the place only where
 * History names none. An environment without a place is new, and an old value nobody knows proves nothing.
 */
async function bringsNewValue(
  db: D1Database,
  key: { id: string; fingerprint: string; previous_fingerprint: string | null; where_kind: string; worker: string; kind: AppKind },
  envs: TargetEnv[],
  fp: string,
): Promise<boolean> {
  const places = await db
    .prepare('SELECT machine, where_at, env, fingerprint FROM places WHERE secret_id = ?')
    .bind(key.id)
    .all<{ machine: string; where_at: string; env: string; fingerprint: string | null }>()
  const another = (old: string | null | undefined) => Boolean(old) && old !== fp
  const before = key.where_kind === 'file' ? null : key.previous_fingerprint
  const history = await historyOf(db, key.id, before)
  if (history.open === fp) return true
  if (history.base === fp) return false
  if (!places.results.length) return another(key.fingerprint) || (!history.landed && another(before))
  // The same where History never named the old value: a place no save has moved still holds it.
  const saved = (place: (typeof places.results)[number]) => {
    const one = key.kind === 'pages' ? place.env : ENVS.find((entry) => layerTarget(key.kind, key.worker, entry) === place.where_at)
    const last = place.machine === 'cloudflare' ? history.envs.get(one ?? place.env) : undefined
    return Boolean(last?.fp || last?.missed)
  }
  if (envs.some((one) => another(history.envs.get(one)?.fp)) && places.results.some((place) => place.fingerprint === fp && !saved(place))) return false
  return envs.some((one) => {
    const there = places.results.filter((place) => place.machine === 'cloudflare' && place.where_at === layerTarget(key.kind, key.worker, one))
    // A Pages project has one where_at for prod and dev; a Worker's uat place from before uat had its own name says dev.
    const place = there.find((entry) => entry.env === one) ?? (key.kind === 'pages' ? undefined : there[0])
    return Boolean(place) && another(history.envs.get(one)?.fp ?? place!.fingerprint)
  })
}

/**
 * `only` limits the write to one environment (a request asks for one); that environment is added if the key lacks it.
 * The record describes the newest value an environment holds: when none took the new one, only the state changes.
 */
async function replaceSecretFrom(
  id: string,
  body: Record<string, unknown>,
  env: Env,
  actor: string,
  only?: TargetEnv,
  claimed?: string,
): Promise<{ secret: ApiSecret; results: ApiPushResult[]; kept: TargetEnv[] }> {
  const value = cleanValue(body.value)
  const test = cleanTest(body.test)
  const row = await env.DB.prepare(
    `SELECT s.id, s.name, s.fingerprint, s.previous_fingerprint, s.where_kind, s.details, s.test_recipe, s.app_id, a.name AS app_name, a.worker, a.slug, a.kind
       FROM secrets s JOIN apps a ON a.id = s.app_id
      WHERE s.id = ? AND s.deleted_at IS NULL`,
  )
    .bind(id)
    .first<{
      id: string
      name: string
      fingerprint: string
      previous_fingerprint: string | null
      where_kind: string
      details: string | null
      test_recipe: string | null
      app_id: string
      app_name: string
      worker: string
      slug: string
      kind: AppKind
    }>()
  if (!row) throw new BadRequest(KEY_GONE)

  const envRows = await env.DB.prepare(
    'SELECT env, state, binding, pushed_at, store_secret_id, store_secret_name FROM secret_envs WHERE secret_id = ?',
  )
    .bind(id)
    .all<{ env: TargetEnv; state: SecretState; binding: string | null; pushed_at: string | null; store_secret_id: string | null; store_secret_name: string | null }>()
  const envs = only ? [only] : envRows.results.map((entry) => entry.env)
  if (!envs.length) throw new BadRequest('This key has no environment to save to.')

  // A value already placed in the store is updated there; only a missing place creates a new store secret.
  const known: Partial<Record<TargetEnv, Place>> = {}
  for (const entry of envRows.results) {
    if (entry.store_secret_id) {
      known[entry.env] = { secretId: entry.store_secret_id, secretName: entry.store_secret_name ?? '' }
    }
  }

  const at = claimed ?? now()
  const fp = await fingerprint(value)
  // No recipe in a replacement leaves the one the window sent originally in place.
  const recipe = 'testRecipe' in body ? cleanRecipe(body.testRecipe) : parseRecipe(row.test_recipe)
  const recipeJson = recipe ? JSON.stringify(recipe) : null
  // Read before this save writes its own places and lines.
  // A file key's reports may have given it the new value's own end date already.
  const note = row.where_kind === 'file' ? (await endNotes(env.DB, id, row.previous_fingerprint)).notes.get(fp) : undefined
  const replaces = note ? notItsEnd(note, row.details) : await bringsNewValue(env.DB, row, envs, fp)
  const delivered = await deliver(layerFor(env, row.kind), row, row.name, value, envs, known, {
    bound: envRows.results.filter((entry) => entry.binding).map((entry) => entry.env),
    mayTakeOver: mayTakeOver(env.DB, id, row.slug, row.name),
  })
  const results = delivered.results
  // A save of one environment says nothing about the others: one that missed before is still missing.
  const stillMissing = envRows.results.some((entry) => !envs.includes(entry.env) && entry.state === 'push_failed')
  const state: SecretState = stillMissing ? 'push_failed' : stateOf(results)

  const summary = delivered.took.length
    ? env.DB.prepare(
        `UPDATE secrets
            SET preview = ?, fingerprint = ?, length = ?, state = ?, pushed_at = ?, replaced_at = ?,
                previous_fingerprint = CASE WHEN where_kind <> 'file' AND fingerprint <> ? THEN fingerprint ELSE previous_fingerprint END,
                updated_at = ?, test_state = ?, test_at = ?, test_detail = ?,
                test_recipe = ?
          WHERE id = ?`,
      ).bind(
        preview(value),
        fp,
        value.length,
        state,
        at,
        at,
        fp,
        at,
        test.state,
        test.at,
        test.detail,
        recipeJson,
        id,
      )
    : env.DB.prepare('UPDATE secrets SET state = ?, updated_at = ? WHERE id = ?').bind(state, at, id)

  await env.DB.batch([
    summary,
    ...envs.map((envName) => {
      const result = results.find((entry) => entry.env === envName)
      const took = delivered.took.includes(envName)
      // An environment that did not take the value keeps its date, binding and verdict: they are the old value's.
      return env.DB.prepare(
        `INSERT INTO secret_envs (secret_id, env, state, pushed_at, binding, store_secret_id, store_secret_name,
                                  test_state, test_at, test_detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (secret_id, env) DO UPDATE SET state = excluded.state,
           pushed_at = COALESCE(excluded.pushed_at, pushed_at), binding = COALESCE(excluded.binding, binding),
           store_secret_id = COALESCE(excluded.store_secret_id, store_secret_id),
           store_secret_name = COALESCE(excluded.store_secret_name, store_secret_name),
           test_state = CASE WHEN excluded.test_state IS NULL THEN test_state ELSE excluded.test_state END,
           test_at = CASE WHEN excluded.test_state IS NULL THEN test_at ELSE excluded.test_at END,
           test_detail = CASE WHEN excluded.test_state IS NULL THEN test_detail ELSE excluded.test_detail END`,
      ).bind(
        id,
        envName,
        result?.ok ? 'in_cloudflare' : 'push_failed',
        result?.ok ? at : null,
        result?.ok ? row.name : null,
        delivered.places[envName]?.secretId ?? null,
        delivered.places[envName]?.secretName ?? null,
        took ? test.state : null,
        took ? test.at : null,
        took ? test.detail : null,
      )
    }),
  ])
  // A request for an environment that never held this key adds it there. Rows pushed before migration 0004 have no binding.
  const first = only && !envRows.results.some((entry) => entry.env === only && (entry.binding || entry.pushed_at) && entry.state !== 'deleted')
  await recordPushes(env, id, row.app_name, row.name, results, first ? 'create' : 'replace', actor, at, fp)
  await movePlaces(env, id, row, delivered.took, fp)
  const placed = await placeRows(env, id, row, row.name, results, at, fp)
  if (replaces) placed.push(...dropOldDate(env.DB, id, row.details, fp))
  if (placed.length) await env.DB.batch(placed)

  const secret = (await loadSecrets(env.DB, env.CF_STORE_ID)).find((entry) => entry.id === id) as ApiSecret
  return { secret, results, kept: delivered.kept }
}

async function deleteSecret(id: string, request: Request, env: Env, actor: string): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  const row = await env.DB.prepare(
    `SELECT s.id, s.name, s.app_id, s.where_kind, a.name AS app_name, a.worker, a.slug, a.kind
       FROM secrets s JOIN apps a ON a.id = s.app_id
      WHERE s.id = ? AND s.deleted_at IS NULL`,
  )
    .bind(id)
    .first<{
      id: string
      name: string
      app_id: string
      where_kind: string
      app_name: string
      worker: string
      slug: string
      kind: AppKind
    }>()
  if (!row) throw new BadRequest(KEY_GONE)
  // Its files would stay, so it would not be deleted: worker/deletes.ts orders that from the laptop.
  if (row.where_kind === 'file') throw new BadRequest('This key is kept in files, and this deletes only keys that Cloudflare alone holds.')
  if (String(body.confirm ?? '').trim() !== row.name) {
    throw new BadRequest("Type the key's name exactly to delete it.")
  }

  const envRows = await env.DB.prepare(
    'SELECT env, store_secret_id, store_secret_name FROM secret_envs WHERE secret_id = ?',
  )
    .bind(id)
    .all<{ env: TargetEnv; store_secret_id: string | null; store_secret_name: string | null }>()
  const envs = envRows.results.map((entry) => entry.env)
  const at = now()
  const layer = layerFor(env, row.kind)

  // Before the first call: the name goes on Cloudflare first and here last, and a look in between must not call it gone.
  await env.DB.prepare("UPDATE places SET cloudflare_delete_at = ? WHERE secret_id = ? AND machine = 'cloudflare'").bind(at, id).run()

  const results: ApiPushResult[] = []
  for (const envName of envs) {
    const script = destinationFor(row.kind, row.worker, envName)
    const store = layer(envName)
    const entry = envRows.results.find((one) => one.env === envName)
    const place = entry?.store_secret_id
      ? { secretId: entry.store_secret_id, secretName: entry.store_secret_name ?? '' }
      : undefined
    try {
      await store.remove(layerTarget(row.kind, row.worker, envName), row.name, place)
      const stillThere = await store.listed(layerTarget(row.kind, row.worker, envName), row.name)
      results.push({
        env: envName,
        ok: !stillThere,
        detail: stillThere ? `${script} still lists it` : `${script} no longer lists it`,
      })
    } catch (error) {
      results.push({ env: envName, ok: false, detail: (error as Error).message || 'the delete failed' })
    }
  }

  // A secret is only marked deleted once Cloudflare has stopped listing it; a refused delete stays visible and
  // failed, so nothing quietly disappears from the console while it still exists at the edge.
  const removedEverywhere = results.every((result) => result.ok)
  const summary = removedEverywhere
    ? env.DB.prepare('UPDATE secrets SET state = ?, deleted_at = ?, updated_at = ? WHERE id = ?').bind(
        'deleted',
        at,
        at,
        id,
      )
    : env.DB.prepare('UPDATE secrets SET state = ?, updated_at = ? WHERE id = ?').bind('push_failed', at, id)

  // An ask that ran out before this delete keeps its own line.
  await expireOverdue(env.DB)
  await env.DB.batch([
    summary,
    // A refused environment keeps its asks; those of the deleted ones end with it.
    endAsks(env.DB, row.app_id, row.name, at, removedEverywhere ? undefined : results.filter((result) => result.ok).map((result) => result.env)),
    ...envs.map((envName) => {
      const result = results.find((entry) => entry.env === envName)
      return env.DB.prepare('UPDATE secret_envs SET state = ? WHERE secret_id = ? AND env = ?').bind(
        result?.ok ? 'deleted' : 'push_failed',
        id,
        envName,
      )
    }),
  ])
  await recordPushes(env, id, row.app_name, row.name, results, 'delete', actor, at, null)
  const gone = results.filter((result) => result.ok)
  if (gone.length) {
    // A Pages project has one where_at for prod and dev, so there the environment picks the place.
    await env.DB.batch(
      gone.map((result) =>
        env.DB.prepare(
          "DELETE FROM places WHERE secret_id = ? AND machine = 'cloudflare' AND where_at = ? AND (kind <> 'pages' OR env = ?)",
        ).bind(id, layerTarget(row.kind, row.worker, result.env), result.env),
      ),
    )
  }

  return json({ deleted: removedEverywhere, results })
}

/**
 * Copy a value into another app without seeing it: Cloudflare duplicates the store secret, and the copy gets its own
 * name, binding and later rotation. This is the only kind of clone that can exist, because no value can be read.
 */
async function cloneSecret(id: string, request: Request, env: Env, actor: string): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  const source = await env.DB.prepare(
    `SELECT s.id, s.name, s.label, s.provider, s.provider_ref, s.details, s.preview, s.fingerprint, s.length,
            s.test_state, s.test_at, s.test_detail, s.test_recipe, a.name AS app_name, a.kind, a.worker
       FROM secrets s JOIN apps a ON a.id = s.app_id
      WHERE s.id = ? AND s.deleted_at IS NULL`,
  )
    .bind(id)
    .first<{
      id: string
      kind: AppKind
      name: string
      label: string | null
      provider: string | null
      provider_ref: string | null
      details: string | null
      preview: string
      fingerprint: string
      length: number
      test_state: TestState | null
      test_at: string | null
      test_detail: string | null
      test_recipe: string | null
      app_name: string
      worker: string
    }>()
  if (!source) throw new BadRequest(KEY_GONE)

  const target = await env.DB.prepare('SELECT id, name, slug, worker, kind FROM apps WHERE id = ?')
    .bind(String(body.appId ?? ''))
    .first<{ id: string; name: string; slug: string; worker: string; kind: AppKind }>()
  if (!target) throw new BadRequest('Pick a project from the list.')
  if (source.kind === 'pages' || target.kind === 'pages') {
    throw new BadRequest(
      'Cloudflare cannot copy a key into or out of a Pages project: ask for the key again and add it to that project.',
    )
  }

  const name = body.name === undefined || body.name === '' ? source.name : cleanName(body.name)
  const label = cleanText(body.label, 60) || source.label
  const store = valueLayer(env)
  return withName(env.DB, target.id, name, async () => {
    const taken = await env.DB.prepare(
      'SELECT 1 AS present FROM secrets WHERE app_id = ? AND name = ? AND deleted_at IS NULL',
    )
      .bind(target.id, name)
      .first<{ present: number }>()
    if (taken) throw new BadRequest('That project already has a key with this name. Give the copy another name.')

    const envRows = await env.DB.prepare(
      `SELECT env, state, store_secret_id, store_secret_name, test_state, test_at, test_detail
         FROM secret_envs WHERE secret_id = ?`,
    )
      .bind(id)
      .all<{
        env: TargetEnv
        state: SecretState
        store_secret_id: string | null
        store_secret_name: string | null
        test_state: TestState | null
        test_at: string | null
        test_detail: string | null
      }>()
    const wanted = body.envs === undefined ? ENVS : cleanEnvs(body.envs)
    const chosen = envRows.results.filter((entry) => wanted.includes(entry.env))
    if (!chosen.length) throw new BadRequest('This key has no environment to copy.')
    const unfit = (entry: (typeof chosen)[number]) =>
      !entry.store_secret_id
        ? 'That environment holds no key to copy.'
        : entry.state === 'push_failed'
          ? 'The last save to that environment failed. Replace the key before copying it.'
          : null
    // With nothing to copy, no copy row is made: one would hold the name and block the retry.
    if (chosen.every(unfit)) throw new BadRequest(unfit(chosen[0])!)

    // Read before the first duplicate: a replace of the source during the copy must not lend it the newer fingerprint.
    const held = await env.DB.prepare("SELECT where_at, fingerprint FROM places WHERE secret_id = ? AND machine = 'cloudflare'")
      .bind(id)
      .all<{ where_at: string; fingerprint: string | null }>()
    const printOf = (envName: TargetEnv) => {
      const script = scriptFor(source.worker, envName)
      return held.results.find((place) => place.where_at === script)?.fingerprint || null
    }

    const at = now()
    const results: ApiPushResult[] = []
    const places: Partial<Record<TargetEnv, Place>> = {}
    for (const entry of chosen) {
      const script = scriptFor(target.worker, entry.env)
      try {
        const why = unfit(entry)
        if (why) throw new CloudflareError(why, 0)
        const place = await store.duplicate(
          script,
          name,
          { secretId: entry.store_secret_id!, secretName: entry.store_secret_name ?? '' },
          storeName(target.slug, name, entry.env),
        )
        places[entry.env] = place
        const listed = await store.listed(script, name)
        results.push({
          env: entry.env,
          ok: listed,
          detail: listed
            ? `copied from ${source.app_name}`
            : `${script} did not list the copy after the duplicate`,
        })
      } catch (error) {
        const message =
          error instanceof CloudflareError ? error.message : (error as Error).message || 'the copy failed'
        results.push({ env: entry.env, ok: false, detail: message })
      }
    }

    const copyId = `sec_${crypto.randomUUID()}`
    const provenance = `${source.app_name}/${source.name}`
    // The row describes a value the copy holds. Without the source's newest one there is no short form, length or
    // verdict to give it.
    const copied = ENVS.filter((one) => places[one]).map(printOf)
    const newest = copied.includes(source.fingerprint)
    const placed = await Promise.all(results.map((result) => placeRows(env, copyId, target, name, [result], at, printOf(result.env))))
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO secrets (id, app_id, name, label, provider, provider_ref, cloned_from, details, preview,
                              fingerprint, length, state, pushed_at, created_at, updated_at, test_state, test_at,
                              test_detail, test_recipe)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        copyId,
        target.id,
        name,
        label,
        source.provider,
        source.provider_ref,
        provenance,
        source.details,
        newest ? source.preview : '••••••',
        newest ? source.fingerprint : (copied.find(Boolean) ?? ''),
        newest ? source.length : 0,
        stateOf(results),
        results.some((result) => result.ok) ? at : null,
        at,
        at,
        newest ? source.test_state : null,
        newest ? source.test_at : null,
        newest ? source.test_detail : null,
        source.test_recipe,
      ),
      ...results.map((result) => {
        const from = chosen.find((entry) => entry.env === result.env)
        return env.DB.prepare(
          `INSERT INTO secret_envs (secret_id, env, state, pushed_at, binding, store_secret_id, store_secret_name,
                                    test_state, test_at, test_detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          copyId,
          result.env,
          result.ok ? 'in_cloudflare' : 'push_failed',
          result.ok ? at : null,
          result.ok ? name : null,
          places[result.env]?.secretId ?? null,
          places[result.env]?.secretName ?? null,
          places[result.env] ? (from?.test_state ?? null) : null,
          places[result.env] ? (from?.test_at ?? null) : null,
          places[result.env] ? (from?.test_detail ?? null) : null,
        )
      }),
      // The source's environments can hold different keys: each copy takes the fingerprint of the one it was made from.
      ...results.flatMap((result) => pushRows(env, copyId, target.name, name, [result], 'create', actor, at, printOf(result.env))),
      ...placed.flat(),
    ])
    const secret = (await loadSecrets(env.DB, env.CF_STORE_ID)).find((row) => row.id === copyId)
    return json({ secret, results }, 201)
  })
}

/** The console's own name for a secret, and the provider's reference. Metadata only: nothing here touches a value. */
async function renameSecret(id: string, request: Request, env: Env): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  const label = body.label === undefined ? undefined : cleanText(body.label, 60) || null
  const providerRef = body.providerRef === undefined ? undefined : cleanText(body.providerRef, 60) || null
  if (label === undefined && providerRef === undefined) {
    throw new BadRequest('give a label or a provider reference to change')
  }
  const row = await env.DB.prepare('SELECT label, provider_ref, deleted_at FROM secrets WHERE id = ?')
    .bind(id)
    .first<{ label: string | null; provider_ref: string | null; deleted_at: string | null }>()
  if (!row || row.deleted_at) throw new BadRequest(KEY_GONE)

  await env.DB.prepare('UPDATE secrets SET label = ?, provider_ref = ?, updated_at = ? WHERE id = ?')
    .bind(
      label === undefined ? row.label : label,
      providerRef === undefined ? row.provider_ref : providerRef,
      now(),
      id,
    )
    .run()
  const secret = (await loadSecrets(env.DB, env.CF_STORE_ID)).find((entry) => entry.id === id)
  return json({ secret })
}

async function mintAgentToken(request: Request, env: Env): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  const name = cleanText(body.name, 60)
  if (!name) throw new BadRequest('give the token a name, so a leak has an owner')
  const wanted = body.appId === undefined || body.appId === null || body.appId === '' ? null : String(body.appId)
  let appName: string | null = null
  if (wanted) {
    const app = await env.DB.prepare('SELECT name, kind, worker FROM apps WHERE id = ?')
      .bind(wanted)
      .first<{ name: string; kind: AppKind; worker: string }>()
    if (!app) throw new BadRequest('Pick a project from the list.')
    if (!app.worker) throw new BadRequest('A token for one project is for a Worker. This project keeps its keys in files.')
    if (app.kind === 'pages') throw new BadRequest('A token for one project is for a Worker. A Pages project cannot test its own keys.')
    appName = app.name
  }

  const { token, prefix } = mintToken()
  const record = {
    id: `tok_${crypto.randomUUID()}`,
    name,
    prefix,
    appId: wanted,
    hash: await hashToken(token),
    createdAt: now(),
  }
  await env.DB.prepare(
    'INSERT INTO agent_tokens (id, name, prefix, hash, created_at, app_id) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(record.id, record.name, record.prefix, record.hash, record.createdAt, record.appId)
    .run()

  const minted: ApiTokenMinted = {
    token,
    record: {
      id: record.id,
      name: record.name,
      prefix: record.prefix,
      createdAt: record.createdAt,
      lastUsedAt: null,
      revokedAt: null,
      appId: record.appId,
      appName,
    },
  }
  return json(minted, 201)
}

/**
 * A check the app itself ran: it read its own binding, called the service and sent the verdict, never the value.
 * The per-environment row keeps what that Worker saw; the secret's own verdict is the worst of its environments.
 */
async function recordEvidence(request: Request, env: Env, appId: string, actor: string): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request)
  const name = cleanName(body.name)
  const envName = body.env
  if (!isEnv(envName)) throw new BadRequest('an environment is prod, uat or dev')
  const state = TEST_STATES.includes(body.state as TestState) ? (body.state as TestState) : 'unverified'
  const detail = cleanText(body.detail, 140)
  const at = now()

  const row = await env.DB.prepare(
    `SELECT s.id, s.name, a.name AS app_name
       FROM secrets s JOIN apps a ON a.id = s.app_id
      WHERE s.app_id = ? AND s.name = ? AND s.deleted_at IS NULL`,
  )
    .bind(appId, name)
    .first<{ id: string; name: string; app_name: string }>()
  if (!row) throw new BadRequest('this app has no secret called ' + name)
  const held = await env.DB.prepare('SELECT 1 AS present FROM secret_envs WHERE secret_id = ? AND env = ?')
    .bind(row.id, envName)
    .first<{ present: number }>()
  if (!held) throw new BadRequest(`${name} is not held in ${envName}`)

  await env.DB.prepare(
    'UPDATE secret_envs SET test_state = ?, test_at = ?, test_detail = ? WHERE secret_id = ? AND env = ?',
  )
    .bind(state, state === 'unverified' ? null : at, detail, row.id, envName)
    .run()

  const envRows = await env.DB.prepare(
    'SELECT test_state, test_at, test_detail FROM secret_envs WHERE secret_id = ?',
  )
    .bind(row.id)
    .all<{ test_state: TestState | null; test_at: string | null; test_detail: string | null }>()
  const verdict = aggregateTest(
    envRows.results.map((entry) => ({
      state: (entry.test_state ?? 'unverified') as TestState,
      at: entry.test_at,
      detail: entry.test_detail,
    })),
  )
  await env.DB.prepare(
    'UPDATE secrets SET test_state = ?, test_at = ?, test_detail = ?, updated_at = ? WHERE id = ?',
  )
    .bind(verdict.state, verdict.at, verdict.detail, at, row.id)
    .run()
  await recordPushes(
    env,
    row.id,
    row.app_name,
    row.name,
    [{ env: envName, ok: state === 'works', detail: `${state}: ${detail ?? 'no detail from the Worker'}` }],
    'test',
    actor,
    at,
    null,
  )

  const secret = (await loadSecrets(env.DB, env.CF_STORE_ID)).find((entry) => entry.id === row.id)
  return json({ secret })
}

/** What one app's Worker may check: its live secrets that carry a recipe, and the environments each is held in. */
async function appRecipes(env: Env, appId: string): Promise<Response> {
  const app = await env.DB.prepare('SELECT id, name, slug, worker FROM apps WHERE id = ?')
    .bind(appId)
    .first<{ id: string; name: string; slug: string; worker: string }>()
  if (!app) throw new BadRequest(PROJECT_GONE)

  const rows = await env.DB.prepare(
    `SELECT id, name, test_recipe FROM secrets
      WHERE app_id = ? AND deleted_at IS NULL AND test_recipe IS NOT NULL AND where_kind <> 'file'
      ORDER BY name`,
  )
    .bind(appId)
    .all<{ id: string; name: string; test_recipe: string }>()

  const envs = new Map<string, TargetEnv[]>()
  if (rows.results.length) {
    const held = await env.DB.prepare(
      `SELECT secret_id, env FROM secret_envs WHERE secret_id IN (
         SELECT id FROM secrets WHERE app_id = ? AND deleted_at IS NULL AND test_recipe IS NOT NULL AND where_kind <> 'file')`,
    )
      .bind(appId)
      .all<{ secret_id: string; env: TargetEnv }>()
    for (const entry of held.results) {
      envs.set(entry.secret_id, [...(envs.get(entry.secret_id) ?? []), entry.env])
    }
  }

  const secrets = rows.results.flatMap((row) => {
    const recipe = parseRecipe(row.test_recipe)
    if (!recipe) return []
    return [{ name: row.name, envs: envs.get(row.id) ?? [], recipe }]
  })
  return json({ app, secrets })
}

async function revokeAgentToken(id: string, env: Env): Promise<Response> {
  const row = await env.DB.prepare('SELECT id, revoked_at FROM agent_tokens WHERE id = ?')
    .bind(id)
    .first<{ id: string; revoked_at: string | null }>()
  if (!row) throw new BadRequest('no such token')
  if (!row.revoked_at) {
    await env.DB.prepare('UPDATE agent_tokens SET revoked_at = ? WHERE id = ?').bind(now(), id).run()
  }
  return json({ revoked: true })
}

const saveDeps: SaveDeps = { create: createSecretFrom, replace: replaceSecretFrom }

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
    // Without a sign-in, before either door: only this computer's own page and programs are answered.
    if (onComputer(env) && !isOwn(url, (name) => request.headers.get(name))) return json({ error: NOT_OWN }, 403)

    // Two doors, and they never mix: an agent token opens /api/agent only, and Cloudflare Access opens the rest. A computer's own
    // Keystore has neither: whoever passed the question above can open the key files as well, so its agents need no token.
    // A token therefore cannot mint another token, read the console's lists (the agent door's own search gives names
    // and places only) or delete a secret.
    const isAgent = url.pathname.startsWith('/api/agent/')
    const isProbe = url.pathname.startsWith('/api/app/')
    const method = request.method
    let actor: string
    let appScope: string | null = null

    if (isAgent && onComputer(env)) {
      actor = 'agent:this computer'
    } else if (isAgent || isProbe) {
      const token = await tokenActor(request, env.DB)
      if (!token) return json({ error: 'a valid token is needed' }, 401)
      // The two token kinds never overlap: an app token only reads its recipes and reports evidence, and an agent
      // token can only hand over a value or register an app.
      if (isProbe && !token.appId) return json({ error: 'an app token is needed here' }, 401)
      if (isAgent && token.appId) return json({ error: 'an app token opens /api/app only' }, 401)
      appScope = token.appId
      actor = `${isProbe ? 'app' : 'agent'}:${token.name}`
    } else {
      // A token presented at the console's door is a mistake, not a second way in: say so rather than falling back
      // to whatever identity development would have assumed.
      if (bearer(request)) return json({ error: 'an agent token opens /api/agent only' }, 401)
      if (method !== 'GET' && method !== 'HEAD' && !sameOrigin(request)) {
        return json({ error: 'a change from another site is refused' }, 403)
      }
      const email = await whoIs(request, env)
      if (!email) return json({ error: 'Cloudflare Access did not identify you' }, 401)
      actor = email
    }

    try {
      if (isProbe) {
        if (method === 'GET' && url.pathname === '/api/app/whoami') {
          return json({ actor, appId: appScope, mock: usingMock(env) })
        }
        if (method === 'GET' && url.pathname === '/api/app/recipes') {
          return await appRecipes(env, appScope!)
        }
        if (method === 'POST' && url.pathname === '/api/app/evidence') {
          return await recordEvidence(request, env, appScope!, actor)
        }
        return json({ error: 'no such endpoint' }, 404)
      }

      if (isAgent) {
        if (method === 'GET' && url.pathname === '/api/agent/whoami') {
          return json({ actor, mock: usingMock(env) })
        }
        if (method === 'GET' && url.pathname === '/api/agent/apps') {
          return json({ apps: await loadApps(env.DB) })
        }
        if (method === 'POST' && url.pathname === '/api/agent/apps') {
          return await createApp(request, env, actor)
        }
        if (method === 'POST' && url.pathname === '/api/agent/secrets') {
          return await createSecret(request, env, actor, true)
        }
        if (method === 'POST' && url.pathname === '/api/agent/requests') return await createRequest(request, env, actor)
        if (method === 'GET' && url.pathname === '/api/agent/keys') return await searchKeys(url.searchParams.get('q') ?? '', env)
        if (method === 'POST' && url.pathname === '/api/agent/keys/facts') return await keyFacts(request, env, actor)
        if (method === 'POST' && url.pathname === '/api/agent/keys/tests') {
          const answer = await keyTests(request, env, actor)
          // The answer never waits for the look, and nothing that goes wrong in it changes the answer.
          // Without its settings there is no look: the next report after they are back starts one. A computer's own has none.
          if (answer.status === 200 && !onComputer(env) && !missingSettings(env).length) {
            ctx?.waitUntil(
              lookOnCloudflare(env, layerFor).catch((error) => {
                console.error(JSON.stringify({ event: 'error', path: 'on-cloudflare', message: (error as Error).message }))
                return recordFailure(env.DB, 'on-cloudflare', error)
              }),
            )
          }
          return answer
        }
        const agentRequestRoute = /^\/api\/agent\/requests\/([A-Za-z0-9_-]+)(?:\/(progress|result))?$/.exec(url.pathname)
        if (agentRequestRoute) {
          const [, requestId, leaf] = agentRequestRoute
          if (!leaf && method === 'GET') return await agentRequest(requestId, env)
          if (leaf === 'progress' && method === 'POST') return await requestProgress(requestId, request, env)
          if (leaf === 'result' && method === 'POST') return await requestResult(requestId, request, env, actor)
        }
        const agentDeleteRoute = /^\/api\/agent\/deletes\/([A-Za-z0-9_-]+)(\/result)?$/.exec(url.pathname)
        if (agentDeleteRoute) {
          const [, deleteId, leaf] = agentDeleteRoute
          if (!leaf && method === 'GET') return await agentDelete(deleteId, env)
          if (leaf && method === 'POST') return await deleteResult(deleteId, request, env)
        }
        const agentSecret = /^\/api\/agent\/secrets\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
        if (agentSecret && method === 'PUT') return await replaceSecret(agentSecret[1], request, env, actor)
        return json({ error: 'no such endpoint' }, 404)
      }

      if (method === 'GET' && url.pathname === '/api/bootstrap') {
        return json(await bootstrap(env, actor))
      }
      if (method === 'POST' && url.pathname === '/api/secrets') {
        return await createSecret(request, env, actor)
      }
      const copy = /^\/api\/secrets\/([A-Za-z0-9_-]+)\/clone$/.exec(url.pathname)
      if (copy && method === 'POST') return await cloneSecret(copy[1], request, env, actor)
      const one = /^\/api\/secrets\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
      if (one && method === 'PUT') return await replaceSecret(one[1], request, env, actor)
      if (one && method === 'PATCH') return await renameSecret(one[1], request, env)
      if (one && method === 'DELETE') return await deleteSecret(one[1], request, env, actor)

      if (method === 'GET' && url.pathname === '/api/apps') return json({ apps: await loadApps(env.DB) })
      if (method === 'GET' && url.pathname === '/api/requests') return await listRequests(env, keysFolderOf(env, request))
      const requestRoute = /^\/api\/requests\/([A-Za-z0-9_-]+)\/(save|cancel|dismiss)$/.exec(url.pathname)
      if (requestRoute && method === 'POST') {
        const [, requestId, leaf] = requestRoute
        if (leaf === 'save') {
          // Before the ask is claimed: it stays as it is, and can be saved once the settings are there.
          needCloudflare(env)
          return await saveRequest(requestId, request, env, saveDeps)
        }
        if (leaf === 'cancel') return await cancelRequest(requestId, env)
        return await dismissRequest(requestId, env)
      }
      const groupRoute = /^\/api\/requests\/groups\/([A-Za-z0-9_-]+)\/(choose|cancel|dismiss)$/.exec(url.pathname)
      if (groupRoute && method === 'POST') {
        const [, groupId, leaf] = groupRoute
        if (leaf === 'choose') return await chooseGroup(groupId, request, env)
        return leaf === 'cancel' ? await cancelGroup(groupId, env) : await dismissGroup(groupId, env)
      }
      const replaceRoute = /^\/api\/keys\/([A-Za-z0-9_-]+)\/replace$/.exec(url.pathname)
      if (replaceRoute && method === 'POST') return await startReplace(replaceRoute[1], env, actor, keysFolderOf(env, request))
      const deleteRoute = /^\/api\/keys\/([A-Za-z0-9_-]+)\/delete$/.exec(url.pathname)
      if (deleteRoute && method === 'POST') return await startDelete(deleteRoute[1], env, actor)
      // Its Node part pushes; a hosted Keystore saves to Cloudflare itself and has no such call.
      const pushedRoute = onComputer(env) && /^\/api\/keys\/([A-Za-z0-9_-]+)\/pushed$/.exec(url.pathname)
      if (pushedRoute && method === 'POST') return await keyPushed(pushedRoute[1], request, env, actor)
      if (method === 'GET' && url.pathname === '/api/keys') return await listKeys(env, keysFolderOf(env, request))
      const keyRoute = /^\/api\/keys\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
      if (keyRoute && method === 'GET') return await oneKey(keyRoute[1], env, keysFolderOf(env, request))

      if (method === 'GET' && url.pathname === '/api/tokens') return json({ tokens: await loadTokens(env.DB) })
      if (method === 'POST' && url.pathname === '/api/tokens') return await mintAgentToken(request, env)
      const token = /^\/api\/tokens\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
      if (token && method === 'DELETE') return await revokeAgentToken(token[1], env)

      return json({ error: 'no such endpoint' }, 404)
    } catch (error) {
      if (error instanceof BadRequest) return json({ error: error.message }, 400)
      // The console gets one sentence; the detail goes to the Worker log, where it cannot carry a value.
      const message = error instanceof Error ? error.message : 'unknown'
      console.error(JSON.stringify({ event: 'error', path: url.pathname, message }))
      await recordFailure(env.DB, routeOf(method, url.pathname), error)
      return json({ error: 'something failed on our side' }, 500)
    }
  },
}
