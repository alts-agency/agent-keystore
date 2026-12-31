import { describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import worker from '../worker/index'
import { CloudflareError, pagesProjects } from '../worker/cloudflare'
import { destinationFor, envsFor, layerTarget } from '../shared/naming'
import type { ApiActivity, ApiApp, ApiBootstrap, ApiSecretResult, ApiTokenMinted } from '../shared/types'

// Pages projects as a second destination, and the agent door that registers an app. The Cloudflare calls are proved
// against a fake fetch; the routes run on the Worker, D1 and the stand-in, as in tests/worker.test.ts.
const BASE = 'http://keystore.test'
const VALUE = 'https://discord.com/api/webhooks/123/PAGES-VALUE-abcdef'
const HEADERS = { 'content-type': 'application/json', origin: BASE }

const credentials = { accountId: 'acct_1', token: 'tok_1' }
const projectUrl = 'https://api.cloudflare.com/client/v4/accounts/acct_1/pages/projects/example-site'

interface Call {
  url: string
  init?: RequestInit
}

function fake(answer: (call: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    const { status = 200, body } = answer({ url, init })
    return new Response(JSON.stringify(body), { status })
  }
  return { fetchImpl, calls }
}

const ok = (result: unknown = {}) => ({ body: { success: true, result } })
const sent = (call: Call) => JSON.parse(String(call.init?.body))

describe('the Pages layer', () => {
  it('sets one secret_text variable in production and leaves the others alone', async () => {
    const { fetchImpl, calls } = fake(() => ok())
    const store = pagesProjects(credentials, 'production', fetchImpl)
    expect(await store.write('example-site', 'DISCORD_WEBHOOK_URL', 'STORE_NAME', 'v-value-1')).toBeNull()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(projectUrl)
    expect(calls[0].init?.method).toBe('PATCH')
    expect(sent(calls[0])).toEqual({
      deployment_configs: {
        production: { env_vars: { DISCORD_WEBHOOK_URL: { type: 'secret_text', value: 'v-value-1' } } },
      },
    })
  })

  it('uses the preview environment for dev, and replaces with the same call', async () => {
    const { fetchImpl, calls } = fake(() => ok())
    const store = pagesProjects(credentials, 'preview', fetchImpl)
    await store.write('example-site', 'K_NAME', 'x', 'first-value')
    await store.write('example-site', 'K_NAME', 'x', 'second-value', undefined)
    expect(Object.keys(sent(calls[1]).deployment_configs)).toEqual(['preview'])
    expect(sent(calls[1]).deployment_configs.preview.env_vars.K_NAME.value).toBe('second-value')
  })

  it('lists a name only when it is there as a secret_text', async () => {
    const project = (vars: unknown) =>
      fake(() => ok({ deployment_configs: { production: { env_vars: vars }, preview: { env_vars: {} } } }))
    const there = project({ A_KEY: { type: 'secret_text' }, B_KEY: { type: 'plain_text', value: 'x' } })
    const store = pagesProjects(credentials, 'production', there.fetchImpl)
    expect(await store.listed('example-site', 'A_KEY')).toBe(true)
    expect(await store.listed('example-site', 'B_KEY')).toBe(false)
    expect(await store.listed('example-site', 'C_KEY')).toBe(false)
    expect(there.calls[0].init?.method).toBe('GET')
    const preview = pagesProjects(credentials, 'preview', there.fetchImpl)
    expect(await preview.listed('example-site', 'A_KEY')).toBe(false)
  })

  it('removes a variable by setting it to null', async () => {
    const { fetchImpl, calls } = fake(() => ok())
    await pagesProjects(credentials, 'production', fetchImpl).remove('example-site', 'A_KEY')
    expect(sent(calls[0])).toEqual({ deployment_configs: { production: { env_vars: { A_KEY: null } } } })
  })

  it('refuses to duplicate', async () => {
    const { fetchImpl, calls } = fake(() => ok())
    const store = pagesProjects(credentials, 'production', fetchImpl)
    await expect(store.duplicate('example-site', 'A', { secretId: 's', secretName: 'S' }, 'N')).rejects.toThrow(
      /cannot copy a value/,
    )
    expect(calls).toHaveLength(0)
  })

  it('maps errors to one sentence, and never echoes the value', async () => {
    const missing = fake(() => ({ status: 404, body: { success: false, errors: [{ code: 8000007, message: 'Project not found' }] } }))
    const store = pagesProjects(credentials, 'production', missing.fetchImpl)
    await expect(store.write('nope', 'A_KEY', 'x', 'secret-value-9')).rejects.toThrow('Cloudflare has no Pages project called nope')

    const denied = fake(() => ({ status: 403, body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] } }))
    const error = await pagesProjects(credentials, 'production', denied.fetchImpl)
      .write('example-site', 'A_KEY', 'x', 'secret-value-9')
      .catch((e) => e as CloudflareError)
    expect(error).toBeInstanceOf(CloudflareError)
    expect(error.message).toBe('Authentication error')
    expect(error.status).toBe(403)
    expect(error.message).not.toContain('secret-value-9')

    const down = async () => {
      throw new Error('network down')
    }
    await expect(pagesProjects(credentials, 'production', down).listed('example-site', 'A')).rejects.toThrow('could not be reached')
  })

  it('names a destination for a person, one function for both kinds', () => {
    expect(destinationFor('pages', 'example-site', 'prod')).toBe('example-site (production)')
    expect(destinationFor('pages', 'example-site', 'dev')).toBe('example-site (preview)')
    expect(destinationFor('worker', 'shop-inbox', 'uat')).toBe('shop-inbox-uat')
    expect(envsFor('pages')).toEqual(['prod', 'dev'])
    expect(layerTarget('pages', 'example-site', 'dev')).toBe('example-site')
    expect(layerTarget('worker', 'shop-inbox', 'dev')).toBe('shop-inbox-dev')
  })
})

function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(BASE + path, init), env)
}
function human(path: string, method: string, body?: unknown): Promise<Response> {
  return call(path, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) })
}
function agent(token: string, path: string, method = 'GET', body?: unknown): Promise<Response> {
  return call(path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
async function mint(name = 'a helper'): Promise<string> {
  return ((await (await human('/api/tokens', 'POST', { name })).json()) as ApiTokenMinted).token
}
async function register(token: string, over: Record<string, unknown> = {}): Promise<Response> {
  return agent(token, '/api/agent/apps', 'POST', {
    name: 'Example Site',
    slug: 'example-site',
    kind: 'pages',
    target: 'example-site',
    ...over,
  })
}
const entry = (appId: string, over: Record<string, unknown> = {}) => ({
  appId,
  name: 'DISCORD_WEBHOOK_URL',
  envs: ['prod'],
  value: VALUE,
  ...over,
})
async function pagesApp(token: string): Promise<ApiApp> {
  const response = await register(token)
  expect(response.status).toBe(201)
  return (await response.json()) as ApiApp
}
async function refused(response: Response, sentence: RegExp): Promise<void> {
  expect(response.status).toBe(400)
  expect(((await response.json()) as { error: string }).error).toMatch(sentence)
}
const appCount = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM apps').first<{ n: number }>())!.n

describe('a Pages app through the routes', () => {
  it('creates, replaces and deletes a Pages secret through the stand-in, with no store secret', async () => {
    const token = await mint()
    const app = await pagesApp(token)

    const created = await human('/api/secrets', 'POST', entry(app.id, { envs: ['prod', 'dev'] }))
    expect(created.status).toBe(201)
    const body = (await created.json()) as ApiSecretResult
    expect(body.secret.kind).toBe('pages')
    expect(body.results.map((r) => r.ok)).toEqual([true, true])
    expect(body.results[0].detail).toBe("example-site (production) holds it; it takes effect at the project's next deployment")
    expect(body.results[1].detail).toContain('example-site (preview)')
    expect(body.secret.envs.every((e) => e.storeName === null && e.binding === 'DISCORD_WEBHOOK_URL')).toBe(true)
    expect(body.secret.envs.every((e) => e.paste === null)).toBe(true)
    const rows = await env.DB.prepare('SELECT store_secret_id, store_secret_name FROM secret_envs').all()
    expect(rows.results.every((r) => r.store_secret_id === null && r.store_secret_name === null)).toBe(true)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM mock_store').first<{ n: number }>()).toEqual({ n: 0 })

    const replaced = await agent(token, `/api/agent/secrets/${body.secret.id}`, 'PUT', { value: VALUE + '-NEW' })
    expect(replaced.status).toBe(200)
    const again = (await replaced.json()) as ApiSecretResult
    expect(again.results.every((r) => r.ok)).toBe(true)
    expect(again.secret.fingerprint).not.toBe(body.secret.fingerprint)

    const gone = await human(`/api/secrets/${body.secret.id}`, 'DELETE', { confirm: 'DISCORD_WEBHOOK_URL' })
    expect(gone.status).toBe(200)
    expect(((await gone.json()) as { deleted: boolean }).deleted).toBe(true)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM mock_bindings').first<{ n: number }>()).toEqual({ n: 0 })
  })

  it('leaves the prod place alone when dev alone is saved with another value', async () => {
    const token = await mint()
    await pagesApp(token)
    const save = async (envName: string, value: string) => {
      const ask = { key: 'PAGES_KEY', app: 'example-site', why: 'A test key.', details: 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore', env: envName, where: 'cloudflare' }
      const { id } = (await (await agent(token, '/api/agent/requests', 'POST', ask)).json()) as { id: string }
      expect((await human(`/api/requests/${id}/save`, 'POST', { values: { PAGES_KEY: value } })).status).toBe(200)
    }
    const places = async () => (await env.DB.prepare('SELECT env, fingerprint FROM places ORDER BY env DESC').all()).results

    await save('prod', VALUE)
    const [prod] = await places()
    await save('dev', VALUE + '-DEV')
    const after = await places()
    expect(after.map((p) => p.env)).toEqual(['prod', 'dev'])
    expect(after[0]).toEqual(prod)
    expect(after[1].fingerprint).not.toBe(prod.fingerprint)
  })

  it('refuses uat for a Pages app', async () => {
    const app = await pagesApp(await mint())
    await refused(await human('/api/secrets', 'POST', entry(app.id, { envs: ['prod', 'uat'] })), /no uat/)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM secrets').first<{ n: number }>()).toEqual({ n: 0 })
  })

  it('refuses to copy a value into or out of a Pages project', async () => {
    const token = await mint()
    const app = await pagesApp(token)
    const fromPages = ((await (await human('/api/secrets', 'POST', entry(app.id))).json()) as ApiSecretResult).secret
    await refused(
      await human(`/api/secrets/${fromPages.id}/clone`, 'POST', { appId: 'app_shop_api' }),
      /cannot copy a key into or out of a Pages project/,
    )

    const fromWorker = ((await (await human('/api/secrets', 'POST', entry('app_shop_api', { name: 'W_KEY' }))).json()) as ApiSecretResult).secret
    await refused(
      await human(`/api/secrets/${fromWorker.id}/clone`, 'POST', { appId: app.id }),
      /cannot copy a key into or out of a Pages project/,
    )
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM secrets').first<{ n: number }>()).toEqual({ n: 2 })
  })

  it('does not mint an app token for a Pages app', async () => {
    const app = await pagesApp(await mint())
    await refused(await human('/api/tokens', 'POST', { name: 'check', appId: app.id }), /for a Worker/)
  })

  it('keeps the value out of D1, every reply and the activity log', async () => {
    const token = await mint()
    const app = await pagesApp(token)
    const replies = [
      await (await human('/api/secrets', 'POST', entry(app.id, { envs: ['prod', 'dev'] }))).text(),
    ]
    const id = (await env.DB.prepare('SELECT id FROM secrets').first<{ id: string }>())!.id
    replies.push(await (await agent(token, `/api/agent/secrets/${id}`, 'PUT', { value: VALUE + '-2' })).text())
    replies.push(await (await human('/api/bootstrap', 'GET')).text())
    replies.push(await (await agent(token, '/api/agent/apps')).text())

    const tables = ['apps', 'secrets', 'secret_envs', 'pushes', 'mock_store', 'mock_bindings', 'agent_tokens', 'failures']
    for (const table of tables) {
      const dump = JSON.stringify((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results)
      expect(dump).not.toContain('PAGES-VALUE')
    }
    for (const reply of replies) expect(reply).not.toContain('PAGES-VALUE')
  })
})

describe('an agent registers an app', () => {
  it('creates a Pages app and a Worker app, answers 201 with the app, and logs who did it', async () => {
    const token = await mint('site helper')
    const pages = await register(token)
    expect(pages.status).toBe(201)
    const one = (await pages.json()) as ApiApp
    expect(one).toMatchObject({ name: 'Example Site', slug: 'example-site', kind: 'pages', worker: 'example-site', repo: null, secrets: 0 })
    const worker1 = await register(token, { name: 'Shop Inbox', slug: 'shop-inbox', kind: 'worker', target: 'shop-inbox', repo: 'shop/inbox' })
    expect(worker1.status).toBe(201)
    expect(((await worker1.json()) as ApiApp).repo).toBe('shop/inbox')

    const listed = (await (await agent(token, '/api/agent/apps')).json()) as { apps: ApiApp[] }
    expect(listed.apps.map((a) => a.slug)).toContain('shop-inbox')
    expect(listed.apps.find((a) => a.slug === 'frontdesk')?.kind).toBe('worker')

    const activity = ((await (await human('/api/bootstrap', 'GET')).json()) as ApiBootstrap).activity as ApiActivity[]
    expect(activity).toHaveLength(2)
    const line = activity.find((a) => a.appName === 'Example Site')!
    expect(line).toMatchObject({ action: 'app', env: null, state: 'ok', actor: 'agent:site helper', detail: 'pages example-site' })
  })

  it('refuses each bad field with one sentence and creates nothing', async () => {
    const token = await mint()
    const before = await appCount()
    await refused(await register(token, { name: '' }), /1 to 60/)
    await refused(await register(token, { name: 'x'.repeat(61) }), /1 to 60/)
    await refused(await register(token, { slug: 'Shop' }), /slug/)
    await refused(await register(token, { slug: '1abc' }), /slug/)
    await refused(await register(token, { slug: 'a'.repeat(41) }), /slug/)
    await refused(await register(token, { kind: 'site' }), /worker or pages/)
    await refused(await register(token, { target: 'Example Site' }), /target/)
    await refused(await register(token, { target: 'a'.repeat(64) }), /target/)
    await refused(await register(token, { slug: 'shop-api' }), /already an app/)
    expect(await appCount()).toBe(before)
    const bad = await agent(token, '/api/agent/apps', 'POST')
    expect(bad.status).toBe(400)
  })

  it('refuses a Pages project another app already holds, and names that app', async () => {
    const token = await mint()
    await pagesApp(token)
    await refused(await register(token, { name: 'Second', slug: 'second' }), /Example Site already holds the Pages project example-site/)
  })

  it('refuses Workers whose families overlap, in both directions', async () => {
    const token = await mint()
    const base = { kind: 'worker' }
    expect((await register(token, { ...base, name: 'Foo', slug: 'foo', target: 'foo' })).status).toBe(201)
    await refused(await register(token, { ...base, name: 'Foo dev', slug: 'foo-dev', target: 'foo-dev' }), /Foo already holds the Worker foo-dev/)
    expect((await register(token, { ...base, name: 'Bar dev', slug: 'bar-dev', target: 'bar-dev' })).status).toBe(201)
    await refused(await register(token, { ...base, name: 'Bar', slug: 'bar', target: 'bar' }), /Bar dev already holds the Worker bar-dev/)
    await refused(await register(token, { ...base, name: 'Same', slug: 'same', target: 'shop-api' }), /Shop API already holds the Worker shop-api/)
  })

  it('registers the real cases: two Pages projects and four separate Workers', async () => {
    const token = await mint()
    for (const name of ['example-site', 'v1-other-site']) {
      expect((await register(token, { name, slug: name, target: name })).status).toBe(201)
    }
    for (const name of ['shop-inbox', 'shop-inbox-diary', 'shop-inbox-ben', 'shop-inbox-bendev']) {
      expect((await register(token, { kind: 'worker', name, slug: name, target: name })).status).toBe(201)
    }
    expect(await appCount()).toBe(9)
  })

  it('lets a Worker and a Pages project share a name: they are different places', async () => {
    const token = await mint()
    expect((await register(token, { kind: 'worker', name: 'A', slug: 'a', target: 'example-site' })).status).toBe(201)
    expect((await register(token)).status).toBe(201)
  })

  it('has no route to change or delete an app at the agent door', async () => {
    const token = await mint()
    const app = await pagesApp(token)
    const before = JSON.stringify((await env.DB.prepare('SELECT * FROM apps ORDER BY id').all()).results)
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const response = await agent(token, `/api/agent/apps/${app.id}`, method, { name: 'Renamed', target: 'other' })
      expect(response.status).toBe(404)
    }
    expect(JSON.stringify((await env.DB.prepare('SELECT * FROM apps ORDER BY id').all()).results)).toBe(before)
  })

  it('refuses an app token, a missing token, and a human-door bearer', async () => {
    const probe = ((await (await human('/api/tokens', 'POST', { name: 'check', appId: 'app_shop_api' })).json()) as ApiTokenMinted).token
    expect((await register(probe)).status).toBe(401)
    expect((await call('/api/agent/apps', { method: 'POST', body: '{}' })).status).toBe(401)
    const token = await mint()
    const atHumanDoor = await call('/api/apps', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(atHumanDoor.status).toBe(401)
    expect(await appCount()).toBe(3)
  })
})
