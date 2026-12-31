import { describe, expect, it } from 'vitest'
import { handleProbe, runProbe } from '../probe/probe'

// The app half, away from a real Worker: a fake binding, a fake Keystore and a fake provider. The value only ever
// exists in this test's binding; every assertion about what left the Worker is about names, verdicts and detail.

const RECIPE = {
  method: 'GET',
  url: 'https://api.example.com/v1/models',
  headers: { Authorization: 'Bearer {value}' },
  okStatus: [200],
  okJson: {},
  body: '',
}

const SECRET = { name: 'OPENAI_API_KEY', envs: ['prod'], recipe: RECIPE }

function bindings(over: Record<string, unknown> = {}) {
  return {
    KEYSTORE_BASE: 'https://keystore.test',
    KEYSTORE_APP_TOKEN: 'ks_app_token',
    ENVIRONMENT: 'prod',
    OPENAI_API_KEY: { get: async () => 'sk-live-1234' },
    ...over,
  }
}

function fake(routes: { match: string; status?: number; body?: unknown }[]) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes.find((entry) => url.startsWith(entry.match))
    if (!route) return new Response('{}', { status: 404 })
    return new Response(JSON.stringify(route.body ?? {}), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  return { fetchImpl, calls }
}

describe("the app's own check", () => {
  it('reads the recipe, fills it from its own binding, and posts the verdict', async () => {
    const { fetchImpl, calls } = fake([
      { match: 'https://keystore.test/api/app/recipes', body: { secrets: [SECRET] } },
      { match: 'https://keystore.test/api/app/evidence' },
      { match: 'https://api.example.com' },
    ])
    const outcome = await runProbe(bindings(), { fetchImpl })

    expect(outcome.error).toBeUndefined()
    expect(outcome.results).toEqual([
      { name: 'OPENAI_API_KEY', env: 'prod', state: 'works', detail: 'the service accepted it (200)' },
    ])

    const provider = calls.find((call) => call.url.startsWith('https://api.example.com'))
    expect(provider?.url).toBe('https://api.example.com/v1/models')
    expect((provider?.init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-live-1234')

    const evidence = calls.find((call) => call.url.endsWith('/api/app/evidence'))
    expect(evidence?.init?.method).toBe('POST')
    expect(String(evidence?.init?.body)).not.toContain('sk-live-1234')
    expect(JSON.parse(String(evidence?.init?.body))).toMatchObject({
      name: 'OPENAI_API_KEY',
      env: 'prod',
      state: 'works',
    })
    expect((evidence?.init?.headers as Record<string, string>).authorization).toBe('Bearer ks_app_token')
  })

  it('skips a secret this Worker does not hold', async () => {
    const { fetchImpl, calls } = fake([
      { match: 'https://keystore.test/api/app/recipes', body: { secrets: [{ ...SECRET, envs: ['uat'] }] } },
    ])
    const outcome = await runProbe(bindings(), { fetchImpl })
    expect(outcome.results).toEqual([])
    expect(calls.some((call) => call.url.startsWith('https://api.example.com'))).toBe(false)
  })

  it('says refused when the service rejects it, and no answer when the binding is empty', async () => {
    const { fetchImpl } = fake([
      { match: 'https://keystore.test/api/app/recipes', body: { secrets: [SECRET] } },
      { match: 'https://keystore.test/api/app/evidence' },
      { match: 'https://api.example.com', status: 401 },
    ])
    expect((await runProbe(bindings(), { fetchImpl })).results[0]).toMatchObject({
      state: 'refused',
      detail: 'the service answered 401',
    })

    const empty = fake([
      { match: 'https://keystore.test/api/app/recipes', body: { secrets: [SECRET] } },
      { match: 'https://keystore.test/api/app/evidence' },
    ])
    const outcome = await runProbe(bindings({ OPENAI_API_KEY: { get: async () => '' } }), { fetchImpl: empty.fetchImpl })
    expect(outcome.results[0]).toMatchObject({ state: 'no_answer', detail: 'the binding has no value' })
  })

  it('refuses to guess an environment or a console', async () => {
    const { fetchImpl } = fake([])
    expect((await runProbe(bindings({ ENVIRONMENT: '' }), { fetchImpl })).error).toContain('ENVIRONMENT')
    expect((await runProbe(bindings({ KEYSTORE_APP_TOKEN: '' }), { fetchImpl })).error).toContain('KEYSTORE')
  })
})

describe('the probe route', () => {
  it('is invisible to other paths and refuses a missing token', async () => {
    const { fetchImpl } = fake([])
    const options = { fetchImpl }
    expect(await handleProbe(new Request('https://app.test/other', { method: 'POST' }), bindings(), options)).toBeNull()

    const anonymous = await handleProbe(new Request('https://app.test/__keystore/test', { method: 'POST' }), bindings(), options)
    expect(anonymous?.status).toBe(401)

    const wrong = await handleProbe(
      new Request('https://app.test/__keystore/test', {
        method: 'POST',
        headers: { authorization: 'Bearer ks_wrong' },
      }),
      bindings(),
      options,
    )
    expect(wrong?.status).toBe(401)
  })

  it('runs the checks when the app token is presented, and returns facts only', async () => {
    const { fetchImpl } = fake([
      { match: 'https://keystore.test/api/app/recipes', body: { secrets: [SECRET] } },
      { match: 'https://keystore.test/api/app/evidence' },
      { match: 'https://api.example.com' },
    ])
    const response = await handleProbe(
      new Request('https://app.test/__keystore/test', {
        method: 'POST',
        headers: { authorization: 'Bearer ks_app_token' },
      }),
      bindings(),
      { fetchImpl },
    )
    expect(response?.status).toBe(200)
    const answer = (await response!.json()) as { checked: number; results: unknown[] }
    expect(answer.checked).toBe(1)
    expect(JSON.stringify(answer)).not.toContain('sk-live-1234')
  })
})
