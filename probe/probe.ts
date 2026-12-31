/**
 * Keystore's app-side check: one file to copy into a Worker that reads a Keystore secret.
 *
 * The Worker asks Keystore for the recipes for its app (no values), reads each secret from its own binding, runs the
 * recipe with the value in memory, and posts the verdict back. The console never sees the value; the app never
 * downloads one. A recipe is only ever fetched for the app the token is scoped to.
 *
 *     import { handleProbe, scheduled } from './keystore-probe'
 *
 *     export default {
 *       async fetch(request, env) {
 *         return (await handleProbe(request, env)) ?? app(request, env)
 *       },
 *       async scheduled(_event, env) {
 *         await scheduled(env)
 *       },
 *     }
 *
 * Bindings: KEYSTORE_BASE, KEYSTORE_APP_TOKEN (minted under Tokens for this app) and ENVIRONMENT (prod, uat or dev).
 * `POST /__keystore/test` with `Authorization: Bearer <KEYSTORE_APP_TOKEN>` runs every recipe now; the cron does the
 * same on a schedule. Nothing here logs or returns a value.
 */

export type ProbeState = 'works' | 'refused' | 'no_answer' | 'unverified'

export interface ProbeRecipe {
  method: string
  url: string
  headers: Record<string, string>
  okStatus: number[]
  okJson: Record<string, unknown>
  body: string
}

export interface ProbeSecret {
  name: string
  envs: string[]
  recipe: ProbeRecipe
}

export interface ProbeResult {
  name: string
  env: string
  state: ProbeState
  detail: string
}

export interface ProbeOutcome {
  results: ProbeResult[]
  error?: string
}

export interface ProbeOptions {
  base?: string
  token?: string
  environment?: string
  fetchImpl?: typeof fetch
}

type Bindings = Record<string, unknown>

const ENVS = ['prod', 'uat', 'dev']

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function fill(template: string, value: string): string {
  return String(template).split('{value}').join(value)
}

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** Length-independent comparison, so a token cannot be discovered a byte at a time from this route. */
function same(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return difference === 0
}

async function readSecret(env: Bindings, name: string): Promise<string> {
  const binding = env[name]
  if (typeof binding === 'string') return binding
  if (binding && typeof binding === 'object' && typeof (binding as { get?: unknown }).get === 'function') {
    const value = await (binding as { get: () => Promise<string> }).get()
    return typeof value === 'string' ? value : ''
  }
  return ''
}

function classify(status: number, body: string, recipe: ProbeRecipe): { state: ProbeState; detail: string } {
  if (status === 429 || status >= 500) return { state: 'no_answer', detail: `the service answered ${status}` }
  if (!(recipe.okStatus ?? [200]).includes(status)) return { state: 'refused', detail: `the service answered ${status}` }
  const wanted = recipe.okJson ?? {}
  if (Object.keys(wanted).length) {
    let payload: Record<string, unknown> = {}
    try {
      payload = body.trim() ? (JSON.parse(body) as Record<string, unknown>) : {}
    } catch {
      payload = {}
    }
    for (const [name, expected] of Object.entries(wanted)) {
      if (!payload || payload[name] !== expected) {
        return { state: 'refused', detail: `the reply did not say ${name} as expected` }
      }
    }
  }
  return { state: 'works', detail: `the service accepted it (${status})` }
}

async function checkOne(
  env: Bindings,
  secret: ProbeSecret,
  environment: string,
  fetchImpl: typeof fetch,
): Promise<ProbeResult> {
  const base = { name: secret.name, env: environment }
  let value = ''
  try {
    value = await readSecret(env, secret.name)
  } catch {
    return { ...base, state: 'no_answer', detail: 'the binding could not be read' }
  }
  if (!value) return { ...base, state: 'no_answer', detail: 'the binding has no value' }

  const recipe = secret.recipe
  const headers: Record<string, string> = {}
  for (const [name, header] of Object.entries(recipe.headers ?? {})) headers[name] = fill(header, value)

  let response: Response
  try {
    response = await fetchImpl(fill(recipe.url, value), {
      method: recipe.method || 'GET',
      headers,
      body: recipe.body ? fill(recipe.body, value) : undefined,
    })
  } catch {
    return { ...base, state: 'no_answer', detail: 'the service could not be reached' }
  }

  let body = ''
  try {
    body = await response.text()
  } catch {
    body = ''
  }
  return { ...base, ...classify(response.status, body, recipe) }
}

/**
 * Runs every recipe this app holds for this Worker's environment and reports each verdict to Keystore.
 * A recipe for an environment this Worker is not is skipped: each Worker reads only its own binding.
 */
export async function runProbe(env: Bindings, options: ProbeOptions = {}): Promise<ProbeOutcome> {
  const base = (options.base ?? text(env.KEYSTORE_BASE)).replace(/\/+$/, '')
  const token = options.token ?? text(env.KEYSTORE_APP_TOKEN)
  const environment = options.environment ?? text(env.ENVIRONMENT)
  const fetchImpl = options.fetchImpl ?? fetch
  if (!base || !token) return { results: [], error: 'set KEYSTORE_BASE and KEYSTORE_APP_TOKEN' }
  if (!ENVS.includes(environment)) return { results: [], error: 'set ENVIRONMENT to prod, uat or dev' }

  let listed: { secrets?: ProbeSecret[] }
  try {
    const response = await fetchImpl(`${base}/api/app/recipes`, {
      headers: { authorization: `Bearer ${token}` },
    })
    if (!response.ok) return { results: [], error: `Keystore answered ${response.status}` }
    listed = (await response.json()) as { secrets?: ProbeSecret[] }
  } catch (error) {
    return { results: [], error: `Keystore could not be reached: ${(error as Error).message}` }
  }

  const results: ProbeResult[] = []
  for (const secret of listed.secrets ?? []) {
    if (secret.envs?.length && !secret.envs.includes(environment)) continue
    const result = await checkOne(env, secret, environment, fetchImpl)
    results.push(result)
    try {
      const response = await fetchImpl(`${base}/api/app/evidence`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(result),
      })
      if (!response.ok) return { results, error: `Keystore refused the verdict with ${response.status}` }
    } catch (error) {
      return { results, error: `Keystore could not be reached: ${(error as Error).message}` }
    }
  }
  return { results }
}

/** The on-demand route, or null when the request is not for the probe (so the app's own routes run). */
export async function handleProbe(
  request: Request,
  env: Bindings,
  options: ProbeOptions = {},
): Promise<Response | null> {
  const url = new URL(request.url)
  if (url.pathname !== '/__keystore/test') return null
  if (request.method !== 'POST') return reply({ error: 'use POST' }, 405)

  const expected = options.token ?? text(env.KEYSTORE_APP_TOKEN)
  const given = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!expected || !same(expected, given)) return reply({ error: 'a Keystore app token is needed' }, 401)

  const outcome = await runProbe(env, options)
  return reply(
    { checked: outcome.results.length, results: outcome.results, ...(outcome.error ? { error: outcome.error } : {}) },
    outcome.error ? 502 : 200,
  )
}

/** The cron entry point: same checks, one log line of counts and no values. */
export async function scheduled(env: Bindings, options: ProbeOptions = {}): Promise<ProbeOutcome> {
  const outcome = await runProbe(env, options)
  console.log(
    JSON.stringify({
      event: 'keystore-probe',
      checked: outcome.results.length,
      works: outcome.results.filter((result) => result.state === 'works').length,
      error: outcome.error ?? null,
    }),
  )
  return outcome
}
