import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { effectScope, nextTick } from 'vue'
import worker, { listing } from '../worker/index'
import type { ApiActivity, ApiTokenMinted } from '../shared/types'
import { headline, endLine, expiryLine, placeLines } from '../src/lib/keypage'
import { homePanel } from '../src/lib/home'
import { keyRows, ownTests, testLines } from '../src/lib/keys'
import { pace } from '../src/lib/replace'
import steps from '../src/components/ReplaceSteps.vue?raw'
import { poll } from '../src/lib/requests'
import { refresh, state } from '../src/lib/store'
import { createReplacePage, waiting } from '../src/lib/waiting'

// A key its provider refused is fixed on Home: the console's code against the real Worker and a made-up laptop, from the
// daily test's report to the green square. Made-up keys and values only.
const toasts = vi.hoisted(() => [] as string[])
vi.mock('vue-sonner', () => {
  const say = (text: unknown) => void toasts.push(String(text))
  return { toast: Object.assign(say, { success: say, error: say }) }
})

const SITE = 'http://keystore.test'
const LAPTOP = 'http://127.0.0.1:47802'
const NEW = 'sk-new-value-0987654321-longer'
const OLD = 'sk-old-value-1234567890'
const DETAILS = 'The smoke test key | the smoke test reads it | openrouter.ai/settings/keys account Anna | never | keystore'
const HEADERS = { 'content-type': 'application/json', origin: SITE }
const OFF = 'The desktop is off or cannot be reached. Turn it on, then save again. What you pasted is still here.'
const file = (key: string, envName: string) => `C:\\Users\\anna\\keys\\${envName}\\${key}.local`

const calls: { method: string; url: string; body: string }[] = []
const replies: string[] = []
const items = new Map<string, { state: string; error: string | null }>()
type Laptop = (id: string) => Promise<{ status: number; body: unknown }>
let laptop: Laptop
let net: ((url: string, go: () => Promise<Response>) => Promise<Response>) | null
let token = ''

async function door(path: string, method: string, body?: unknown, headers: Record<string, string> = HEADERS) {
  const response = await worker.fetch(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
  return { status: response.status, body: (await response.json()) as any }
}
async function agent(path: string, method: string, body?: unknown) {
  if (!token) token = ((await door('/api/tokens', 'POST', { name: 'daily' })).body as ApiTokenMinted).token
  const out = await door(path, method, body, { authorization: 'Bearer ' + token, 'content-type': 'application/json' })
  expect(out.status, JSON.stringify(out.body)).toBeLessThan(300)
  return out.body
}

/** The laptop as keystore-ask runs it: it reports the key's own file. */
const answers = (tested: 'works' | 'refused' | 'no test', fingerprint = 'cccccccc'): Laptop => async (id) => {
  await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking', 'Storing'] })
  const got = await agent(`/api/agent/requests/${id}`, 'GET')
  await agent(`/api/agent/requests/${id}/result`, 'POST', {
    state: 'saved', result: { length: NEW.length, fingerprint, tested },
    places: [{ kind: 'file', where_at: file(got.key, got.env), machine: 'desktop', env: got.env, fingerprint }],
  })
  items.set(id, { state: 'saved', error: null })
  return { status: 200, body: { ok: true } }
}

beforeAll(() => {
  listing.waitMs = 0
  pace.tick = 0
  pace.tries = 20
})
beforeEach(async () => {
  token = ''
  net = null
  calls.length = replies.length = toasts.length = 0
  items.clear()
  laptop = answers('works')
  state.data = null
  state.keys = []
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input)
    const body = typeof init.body === 'string' ? init.body : ''
    calls.push({ method: init.method ?? 'GET', url, body })
    if (url.startsWith(LAPTOP)) {
      if (url.endsWith('/console/save')) {
        const answer = await laptop((JSON.parse(body) as { request_id: string }).request_id)
        return Response.json(answer.body, { status: answer.status })
      }
      const item = items.get(url.split('/').pop()!)
      return Response.json(item ?? {}, { status: item ? 200 : 404 })
    }
    const go = async () => {
      const response = await worker.fetch(new Request(SITE + url, { ...init, headers: HEADERS, signal: undefined }), env)
      replies.push(await response.clone().text())
      return response
    }
    return net ? net(url, go) : go()
  })
  await load()
})
/** The value is only in the body of a save. */
afterEach(async () => {
  vi.unstubAllGlobals()
  let all = [...calls.filter((c) => !c.url.endsWith('/save')).map((c) => c.body), ...calls.map((c) => c.url), ...replies, ...toasts].join('\n')
  for (const table of ['secrets', 'secret_envs', 'pushes', 'requests', 'places', 'failures']) all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
  expect(all).not.toContain(NEW)
  expect(all).not.toContain(OLD)
})

/** The page is loaded: what only it knew is gone. */
async function load() {
  waiting.reset()
  await poll()
  await refresh()
}
const facts = (key: string, envName: string, fingerprint: string, over: Record<string, unknown> = {}) =>
  agent('/api/agent/keys/facts', 'POST', {
    app: 'shop', key, env: envName, provider: 'openrouter', details: DETAILS, length: 20,
    places: [{ kind: 'file', where_at: file(key, envName), machine: 'desktop', env: envName, fingerprint }], ...over,
  })
const report = (key: string, envName: string, fingerprint: string, verdict: string, over: Record<string, unknown> = {}) =>
  agent('/api/agent/keys/tests', 'POST', { tests: [{ app: 'shop', key, env: envName, fingerprint, state: verdict, at: new Date().toISOString(), ...over }] })
/** Dev works and prod is refused; each has its own value. */
async function two(key = 'two') {
  await facts(key, 'dev', 'aaaaaaaa')
  await facts(key, 'prod', 'bbbbbbbb')
  await report(key, 'dev', 'aaaaaaaa', 'works')
  expect(await report(key, 'prod', 'bbbbbbbb', 'refused')).toEqual({ taken: 1, left: [] })
}
const ask = async (over: Record<string, unknown> = {}) => {
  const made = await agent('/api/agent/requests', 'POST', {
    app: 'shop', key: 'two', why: 'The shop needs it.', details: DETAILS, env: 'prod', where: 'file', provider: 'openrouter',
    asked_by: { machine: 'desktop', agent: 'Claude', session: 's1' }, ...over,
  })
  return made.id as string
}
const rows = async () => (await env.DB.prepare('SELECT id, env, state, kind, asked_by FROM requests').all<{ id: string; env: string; state: string; kind: string }>()).results
const writes = () => calls.filter((c) => c.method !== 'GET')
const only = () => {
  expect(waiting.cards).toHaveLength(1)
  return waiting.cards[0]!
}
const square = (key = 'two') => homePanel(keyRows(state.keys, state.apps, new Date(), state.data)).squares.find((s) => s.key.key === key)!.state
const ticks = () => only().page!.places.filter((p) => p.ticked).map((p) => p.label)
const place = (envName: string, key = 'two') => state.keys.find((k) => k.key === key)!.places.find((p) => p.env === envName)!
/** The key's Replace page, as it opens. */
const openPage = async (key = 'two') => {
  const it = effectScope().run(() => createReplacePage(state.keys.find((k) => k.key === key)!.id))!
  await it.own.load()
  return it
}
const paste = async (value = NEW) => {
  waiting.type(only(), value)
  await nextTick()
}

describe('a refused key on Home', () => {
  it('has one card that names Live, counts, and writes nothing until Save', async () => {
    await two()
    calls.length = 0
    await load()
    const card = only()
    expect(square()).toBe('refused')
    expect([card.req.key, card.req.project, card.req.why]).toEqual(['two', 'Shop', 'OpenRouter did not accept this key.'])
    expect(card.page!.phase).toBe('form')
    expect(ticks()).toEqual(['Live'])
    const { key, secret } = card.page!
    expect(testLines(key!.test, ownTests(key!, secret), 'OpenRouter', true).map((l) => [l.state, l.text])).toEqual([
      ['refused', expect.stringMatching(/^Live: refused, OpenRouter did not accept it/)],
      ['works', expect.stringMatching(/^Development: works/)],
    ])
    expect(card.page!.provider.page).toBe('https://openrouter.ai/settings/keys')
    expect(waiting.needing.value).toBe(1)
    expect(((await door('/api/bootstrap', 'GET')).body.activity as ApiActivity[]).filter((a) => a.action === 'test')).toHaveLength(1)
    await load()
    await paste()
    only().page!.tick('dev', true)
    await waiting.dismiss(only())
    expect(waiting.dirty()).toBe(false)
    expect([waiting.cards.length, waiting.needing.value, square()]).toEqual([0, 0, 'refused'])
    await poll()
    await refresh()
    expect(waiting.cards).toHaveLength(0)
    await load()
    expect(only().page!.value).toBe('')
    expect(writes()).toEqual([])
    expect(await rows()).toEqual([])
  })

  it('takes the new key: dev stays as it is, the square is green and the card goes by itself', async () => {
    await two()
    await facts('devkey', 'dev', 'aaaaaaaa', { app: 'other' })
    await load()
    const before = { ...place('dev') }
    await paste()
    await only().page!.save()
    expect(place('dev')).toEqual(before)
    expect([place('prod').test!.state, place('prod').fingerprint, square()]).toEqual(['works', 'cccccccc', 'works'])
    const page = only().page!
    expect([page.phase, page.title, page.value]).toEqual(['done', 'Saved', ''])
    expect(page.advice).toBe('Now delete the old key on OpenRouter, so it stops working.')
    expect([waiting.leaves(only()), waiting.needing.value]).toEqual([true, 0])
    await waiting.dismiss(only())
    await poll()
    expect(waiting.cards).toHaveLength(0)
  })

  it('stays with Done while another key uses the one it replaced', async () => {
    await two()
    await facts('devkey', 'dev', 'bbbbbbbb', { app: 'other' })
    await load()
    await paste()
    await only().page!.save()
    expect(only().page!.advice).toBe('Keep the old key on OpenRouter. Still using it: devkey in Other.')
    expect(waiting.leaves(only())).toBe(false)
  })

  it('is refused again: Paste again opens an empty box and asks for nothing', async () => {
    await two()
    await load()
    laptop = answers('refused')
    await paste()
    await only().page!.save()
    const page = only().page!
    expect([page.phase, page.settled, page.title, square()]).toEqual(['done', false, 'Saved, but OpenRouter refused it', 'refused'])
    expect([waiting.leaves(only()), waiting.needing.value]).toEqual([false, 1])
    await poll()
    expect(only().page!.phase).toBe('done')
    calls.length = 0
    page.reopen()
    await poll()
    expect([only().page!.phase, page.value, ticks()]).toEqual(['form', '', ['Live']])
    expect(writes()).toEqual([])
    laptop = answers('works', 'dddddddd')
    await paste()
    await page.save()
    expect([square(), waiting.leaves(only())]).toEqual(['works', true])
    // Refused by his own save, it reads the same after a load.
    await report('two', 'prod', 'dddddddd', 'refused')
    await load()
    expect(only().req.why).toBe('OpenRouter did not accept this key.')
  })

  it('makes no request for a key that looks wrong, and keeps the paste when the desktop is off or nothing answers', async () => {
    await two()
    await load()
    await paste('abcde')
    await only().page!.save()
    expect(only().page!.fault).toMatch(/too short/)
    expect(await rows()).toEqual([])
    await paste()
    net = async () => {
      throw new TypeError('Failed to fetch')
    }
    await only().page!.save()
    expect(only().page!.fault).toMatch(/could not be reached/)
    net = null
    expect(await rows()).toEqual([])
    laptop = async () => ({ status: 503, body: { ok: false, error: OFF } })
    await only().page!.save()
    expect([only().page!.phase, only().page!.fault, only().page!.value, ticks()]).toEqual(['form', OFF, NEW, ['Live']])
    laptop = answers('works')
    await only().page!.save()
    expect(square()).toBe('works')
    expect((await rows()).filter((r) => r.kind === 'replace')).toHaveLength(2)
  })

  it('comes and goes with a read of the keys, but not while something is pasted in it', async () => {
    await two('one')
    await two()
    await report('one', 'prod', 'bbbbbbbb', 'works')
    await report('two', 'prod', 'bbbbbbbb', 'works')
    await load()
    expect(waiting.cards).toHaveLength(0)
    await report('two', 'prod', 'bbbbbbbb', 'refused')
    await refresh(true)
    expect([only().req.key, waiting.needing.value]).toEqual(['two', 1])
    await paste()
    await report('two', 'prod', 'bbbbbbbb', 'works')
    await refresh(true)
    expect([only().page!.value, ticks()]).toEqual([NEW, ['Live']])
    await paste('')
    await nextTick()
    expect(waiting.cards).toHaveLength(0)
  })

  it('leaves when its key is deleted', async () => {
    await two()
    await load()
    await env.DB.prepare("UPDATE secrets SET deleted_at = '2026-12-01T00:00:00Z'").run()
    await refresh(true)
    expect(waiting.cards).toHaveLength(0)
  })

  it('takes up his own open replace, with only the refused place ticked, and says how one ended elsewhere', async () => {
    await two()
    await load()
    const id = state.keys.find((k) => k.key === 'two')!.id
    await door(`/api/keys/${id}/replace`, 'POST', {})
    await poll()
    expect([only().page!.phase, ticks()]).toEqual(['form', ['Live']])
    await env.DB.prepare("UPDATE requests SET expires_at = '2000-01-01T00:00:00.000Z'").run()
    await poll()
    expect(only().page!.ended).toMatch(/^Time ran out at .+\. If you still want to replace this key, press Paste again\.$/)
    only().page!.reopen()
    await poll()
    expect(only().page!.phase).toBe('form')
    await door(`/api/keys/${id}/replace`, 'POST', {})
    await poll()
    const group = (await env.DB.prepare("SELECT group_id AS id FROM requests WHERE state = 'waiting'").first<{ id: string }>())!.id
    await door(`/api/requests/groups/${group}/cancel`, 'POST', {})
    await poll()
    expect(only().page!.ended).toBe('This replace was cancelled.')
  })

  it('says on Home and on the Replace page that his replace ended somewhere else, once the Worker no longer lists it', async () => {
    await two()
    await load()
    await door(`/api/keys/${only().keyId}/replace`, 'POST', {})
    const it = await openPage()
    expect([only().page!, it.own].map((page) => [page.phase, page.group === null])).toEqual([['form', false], ['form', false]])
    // Another tab ended it, and the minute the Worker still lists it is over.
    await env.DB.prepare("UPDATE requests SET state = 'cancelled', updated_at = '2000-01-01T00:00:00.000Z'").run()
    await poll()
    await nextTick()
    const said = 'This replace ended somewhere else. Look at the key to see where it stands.'
    expect([only().page!.ended, it.own.ended]).toEqual([said, said])
  })
})

describe('which box', () => {
  it('two refused keys take no Ctrl+V, one does, and an ask for another key stands first', async () => {
    await two('one')
    await two()
    await load()
    expect(waiting.cards).toHaveLength(2)
    expect([waiting.paste(NEW), waiting.dirty(), waiting.alone.value]).toEqual([false, false, false])
    await report('one', 'prod', 'bbbbbbbb', 'works')
    await refresh(true)
    expect(waiting.alone.value).toBe(true)
    expect(waiting.paste(NEW)).toBe(true)
    expect(only().page!.value).toBe(NEW)
    await ask({ key: 'fresh' })
    await poll()
    expect(waiting.cards.map((c) => c.req.key)).toEqual(['fresh', 'two'])
    expect(waiting.needing.value).toBe(2)
  })

  it('has none for a key it cannot replace, and names no provider it does not know', async () => {
    const env_file = [{ kind: 'env_file', where_at: 'C:\\Users\\anna\\shop\\.env', machine: 'laptop', env: 'dev', fingerprint: 'aaaaaaaa' }]
    await facts('plain', 'dev', 'aaaaaaaa', { provider: undefined, places: env_file, details: 'A key | shop | made by hand | never | keystore' })
    await facts('plain', 'prod', 'bbbbbbbb', { provider: undefined, details: 'A key | shop | made by hand | never | keystore' })
    await report('plain', 'dev', 'aaaaaaaa', 'refused')
    await load()
    // Live could be saved, but that is not what was refused.
    expect([only().page!.phase, waiting.needing.value, waiting.paste(NEW)]).toEqual(['stuck', 1, false])
    expect(only().req.why).toBe('The provider did not accept this key.')
    expect(only().page!.provider.page).toBeNull()
    await waiting.dismiss(only())
    expect(waiting.cards).toHaveLength(0)
  })
})

describe('an agent asks for the same key', () => {
  it.each([
    ['an ordinary ask', {}],
    ['a replace', { kind: 'replace', envs: ['prod'] }],
  ])('%s for Live takes the card and what was pasted, and is saved', async (_, over) => {
    await two()
    await load()
    await paste()
    const old = only().id
    const id = await ask(over)
    await poll()
    const card = only()
    expect(card.keyId).toBeUndefined()
    expect([waiting.value(card), waiting.needing.value]).toEqual([NEW, 1])
    expect(waiting.handed.value).toEqual({ from: old, to: card.id, box: true })
    waiting.type(card, '')
    expect(waiting.paste(NEW)).toBe(true)
    if (card.page) await card.page.save()
    else await waiting.save(card)
    await refresh(true)
    expect((await agent(`/api/agent/requests/${id}`, 'GET')).state).toBe('saved')
    expect(square()).toBe('works')
    expect(waiting.cards.filter((c) => c.keyId)).toEqual([])
  })

  it('for Development has an empty box; the paste comes back when that ask is cancelled', async () => {
    await two()
    await load()
    await paste()
    await ask({ env: 'dev' })
    await poll()
    const card = only()
    expect([card.keyId, waiting.value(card), waiting.dirty()]).toEqual([undefined, '', true])
    expect(waiting.handed.value!.box).toBe(false)
    await waiting.cancel(card)
    const back = waiting.cards.find((c) => c.keyId)!
    expect([back.page!.phase, back.page!.value]).toEqual(['form', NEW])
    waiting.drop()
    expect(waiting.dirty()).toBe(false)
  })

  it('an ask that ran out or was put away does not hold the card back', async () => {
    await two()
    await load()
    await ask()
    await poll()
    await env.DB.prepare("UPDATE requests SET expires_at = '2000-01-01T00:00:00.000Z'").run()
    await poll()
    expect(waiting.cards.map((c) => [c.req.state, !!c.keyId])).toEqual([['expired', false], ['waiting', true]])
  })

  it.each([
    ['an ordinary ask', {}],
    ['one for Development', { env: 'dev' }],
    ['a replace', { kind: 'replace', envs: ['prod'] }],
  ])('%s that came after the last poll is not ended by Save', async (_, over) => {
    await two()
    await load()
    await paste()
    const id = await ask(over)
    const before = await rows()
    await only().page!.save()
    expect(await rows()).toEqual(before)
    expect((await agent(`/api/agent/requests/${id}`, 'GET')).state).toBe('waiting')
    expect(calls.filter((c) => c.method === 'POST')).toEqual([])
    expect(only().keyId).toBeUndefined()
    expect(waiting.value(only())).toBe('env' in over ? '' : NEW)
    expect(waiting.dirty()).toBe(true)
  })

  it('one that lands while the replace is being made is not touched either', async () => {
    await two()
    await load()
    await paste()
    let id = ''
    net = async (url, go) => {
      if (url.endsWith('/replace')) id = await ask({ kind: 'replace', envs: ['prod'] })
      return go()
    }
    await only().page!.save()
    expect((await agent(`/api/agent/requests/${id}`, 'GET')).state).toBe('waiting')
    expect(waiting.value(only())).toBe(NEW)
    expect(calls.filter((c) => /\/(save|choose)$/.test(c.url))).toEqual([])
  })

  it('ends his open replace: the paste goes along', async () => {
    await two()
    await load()
    await paste()
    laptop = async (id) => {
      await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking'] })
      await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed', error: 'The save did not finish (OSError). Save again.' })
      items.set(id, { state: 'failed', error: 'The save did not finish (OSError). Save again.' })
      return { status: 200, body: { ok: true } }
    }
    await only().page!.save()
    expect([only().page!.phase, only().page!.value]).toEqual(['failed', NEW])
    await ask()
    await poll()
    expect(only().keyId).toBeUndefined()
    expect(waiting.value(only())).toBe(NEW)
  })

  it('for a key of that name in another project does not hide the card', async () => {
    await two()
    await facts('two', 'prod', 'eeeeeeee', { app: 'other' })
    await load()
    await ask({ app: 'other' })
    await poll()
    expect(waiting.cards.map((c) => [c.req.project, !!c.keyId])).toEqual([['Other', false], ['Shop', true]])
  })
})

describe('a Cloudflare key', () => {
  it('is saved from its card without a test: the square is grey and the card goes', async () => {
    await door('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'TEST_KEY', envs: ['prod', 'uat'], value: OLD, provider: 'openAI', details: DETAILS })
    await env.DB.prepare("UPDATE secret_envs SET test_state = 'refused', test_at = '2026-12-01T00:00:00Z' WHERE env = 'prod'").run()
    await load()
    expect([only().page!.phase, ticks()]).toEqual(['form', ['Live']])
    await paste()
    await only().page!.save()
    expect([only().page!.phase, square('TEST_KEY')]).toEqual(['done', 'untested'])
    // Testing holds the same value, so the old key is still in use.
    expect(only().page!.advice).toBe('Keep the old key on OpenAI. Still using it: Testing.')
  })
})

describe('the old key is what the replaced places held', () => {
  it('on the replace page too: a kept place with another value is not named, one whose value is not known is', async () => {
    await two()
    await facts('other', 'dev', 'aaaaaaaa')
    const save = async () => {
      await load()
      const page = (await openPage()).own
      page.tick('dev', false)
      page.value = NEW
      await page.save()
      return page.advice
    }
    expect(await save()).toBe('Now delete the old key on OpenRouter, so it stops working.')
    await env.DB.prepare("UPDATE places SET fingerprint = NULL WHERE env = 'dev' AND where_at LIKE '%two.local'").run()
    laptop = answers('works', 'dddddddd')
    expect(await save()).toBe('Keep the old key on OpenRouter. Still using it: Development.')
  })
})

/** The laptop saves one environment and breaks off in the other. */
const half = (good: string, tested: 'works' | 'refused', fingerprint: string): Laptop => async (id) => {
  if ((await agent(`/api/agent/requests/${id}`, 'GET')).env === good) return answers(tested, fingerprint)(id)
  const error = 'The save did not finish (OSError). Save again.'
  await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking'] })
  await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed', error })
  items.set(id, { state: 'failed', error })
  return { status: 200, body: { ok: true } }
}
const saveAsk = async () => {
  const card = waiting.cards.find((c) => !c.keyId)!
  waiting.type(card, NEW)
  await (card.page ? card.page.save() : waiting.save(card))
  await refresh(true)
}
const fixed = () => waiting.cards.find((c) => c.keyId)!
const STILL = 'Keep the old key on OpenRouter. Still using it: devkey in Other.'

describe('one refusal after another', () => {
  it.each([
    ['an ordinary ask', {}],
    ['a replace', { kind: 'replace', envs: ['prod'] }],
  ])('%s that was saved before does not hide the result of the next save', async (_, over) => {
    await two()
    await load()
    await ask(over)
    await poll()
    laptop = answers('refused')
    await saveAsk()
    expect(waiting.cards.map((c) => !!c.keyId)).toEqual([false, true])
    laptop = answers('refused', 'dddddddd')
    fixed().page!.value = NEW
    await fixed().page!.save()
    await poll()
    expect([fixed()?.page!.phase, fixed()?.page!.settled]).toEqual(['done', false])
    fixed().page!.reopen()
    await poll()
    expect(fixed().page!.phase).toBe('form')
  })

  it('a half-failed save leaves the refused place ticked and savable after a load, and also at once', async () => {
    await two()
    await load()
    only().page!.tick('dev', true)
    laptop = half('prod', 'refused', 'cccccccc')
    await paste()
    await only().page!.save()
    expect([only().page!.phase, only().page!.refusedToo]).toEqual(['failed', true])
    only().page!.reopen()
    await poll()
    expect([only().page!.phase, ticks()]).toEqual(['form', ['Live']])
    calls.length = 0
    await load()
    expect([only().page!.phase, ticks()]).toEqual(['form', ['Live']])
    expect(only().page!.places.map((p) => p.status)).toEqual(['waiting', 'waiting'])
    expect(writes()).toEqual([])
    laptop = answers('works', 'dddddddd')
    await paste()
    await only().page!.save()
    expect([place('prod').fingerprint, place('dev').fingerprint, square(), only().page!.title]).toEqual(['dddddddd', 'aaaaaaaa', 'works', 'Saved'])
  })

  it('a replace another tab is still saving is waited for, not ended', async () => {
    await two()
    await load()
    only().page!.tick('dev', true)
    laptop = half('prod', 'refused', 'cccccccc')
    await paste()
    await only().page!.save()
    await env.DB.prepare("UPDATE requests SET state = 'saving', updated_at = ? WHERE env = 'dev'").bind(new Date().toISOString()).run()
    await load()
    expect(only().page!.phase).toBe('saving')
    expect((await rows()).map((r) => r.state).sort()).toEqual(['saved', 'saving'])
  })

  it('with both refused, the good key goes to both', async () => {
    await two()
    await report('two', 'dev', 'aaaaaaaa', 'refused')
    await load()
    laptop = half('prod', 'refused', 'cccccccc')
    await paste()
    await only().page!.save()
    await load()
    expect(ticks()).toEqual(['Live', 'Development'])
    laptop = answers('works', 'dddddddd')
    await paste()
    await only().page!.save()
    expect([only().page!.title, square()]).toEqual(['Saved in all 2 places', 'works'])
  })

  it('leaving Home after a half-failed save opens the box for the refused place too', async () => {
    await two()
    await load()
    only().page!.tick('dev', true)
    laptop = half('prod', 'refused', 'cccccccc')
    await paste()
    await only().page!.save()
    waiting.drop()
    await nextTick()
    expect([only().page!.phase, only().page!.places.map((p) => p.status)]).toEqual(['form', ['waiting', 'waiting']])
  })

  it('the replace page does not say the key just accepted was refused', async () => {
    await two()
    await load()
    const page = (await openPage()).own
    page.tick('dev', true)
    laptop = half('prod', 'refused', 'cccccccc')
    page.value = NEW
    await page.save()
    expect([page.phase, page.refusedToo]).toEqual(['failed', true])
    const again = (await openPage()).own
    laptop = answers('works', 'dddddddd')
    again.value = NEW
    await again.save()
    // The first replace is spent, so a new one brought the good key to Live, and nothing is said of the refusal before it.
    expect([again.title, place('prod').fingerprint, place('prod').test!.state]).toEqual(['Saved', 'dddddddd', 'works'])
    expect(again.advice).not.toMatch(/refused/)
  })

  it.each(['the card', 'an ordinary ask', 'a replace'])('a half-copied key saved through %s does not make the first one forgotten', async (by) => {
    await two()
    await facts('devkey', 'dev', 'bbbbbbbb', { app: 'other' })
    // For an ask the key still worked, so no refused card has seen it.
    if (by !== 'the card') await report('two', 'prod', 'bbbbbbbb', 'works')
    await load()
    laptop = answers('refused')
    if (by === 'the card') {
      await paste()
      await only().page!.save()
      only().page!.reopen()
    } else {
      await ask(by === 'a replace' ? { kind: 'replace', envs: ['prod'] } : {})
      await poll()
      await saveAsk()
      await waiting.dismiss(waiting.cards.find((c) => !c.keyId)!)
    }
    laptop = answers('works', 'dddddddd')
    fixed().page!.value = NEW
    await fixed().page!.save()
    expect(only().page!.advice).toBe(STILL)
    expect(waiting.leaves(only())).toBe(false)
  })

  it('an ask that still waits for Done does not make the first key forgotten either', async () => {
    await two()
    await facts('devkey', 'dev', 'bbbbbbbb', { app: 'other' })
    await load()
    await ask({ kind: 'replace', envs: ['prod'] })
    await poll()
    laptop = answers('refused')
    await saveAsk()
    laptop = answers('refused', 'dddddddd')
    fixed().page!.value = NEW
    await fixed().page!.save()
    await poll()
    fixed().page!.reopen()
    await poll()
    laptop = answers('works', 'eeeeeeee')
    fixed().page!.value = NEW
    await fixed().page!.save()
    expect(fixed().page!.advice).toBe(STILL)
  })

  it.each([
    ['the new key', 'prod', 'cccccccc', 'Live'],
    ['the other place', 'dev', 'aaaaaaaa', 'Development'],
  ])('a card that waits for Done gives way when %s is refused', async (_, envName, fingerprint, label) => {
    await two()
    await facts('devkey', 'dev', 'bbbbbbbb', { app: 'other' })
    await load()
    await paste()
    await only().page!.save()
    await refresh(true)
    expect([only().page!.advice, waiting.needing.value]).toEqual([STILL, 0])
    await report('two', envName, fingerprint, 'refused')
    await refresh(true)
    expect([only().page!.phase, ticks(), waiting.needing.value, square()]).toEqual(['form', [label], 1, 'refused'])
  })

  it('a card that waits for Done still counts while a place he left out is refused', async () => {
    await two()
    await facts('devkey', 'dev', 'bbbbbbbb', { app: 'other' })
    await report('two', 'dev', 'aaaaaaaa', 'refused')
    await load()
    only().page!.tick('dev', false)
    await paste()
    await only().page!.save()
    await refresh(true)
    expect([only().page!.phase, waiting.needing.value]).toEqual(['done', 1])
    await waiting.dismiss(only())
    expect([only().page!.phase, ticks()]).toEqual(['form', ['Development']])
  })
})

describe('a key’s page and its Replace page, on the shapes of the real list', () => {
  const BEN = 'OpenRouter key for Ben, one for dev and one for production, limit US$1 each'
  const about = (what: string, end: string) => `${what} | the shop | openrouter.ai/settings/keys | ${end} | keystore`
  const row = (key: string) => state.keys.find((k) => k.key === key)!
  const secretOf = (key: string) => state.data!.secrets.find((s) => s.id === row(key).id) ?? null
  const top = (key: string) => {
    const { what, words } = headline(row(key), secretOf(key))
    return [what, words]
  }
  const lines = (key: string) => placeLines(row(key), secretOf(key)).map((l) => [l.env, l.test.state])
  const ticked = (it: Awaited<ReturnType<typeof openPage>>) => it.own.places.filter((p) => p.ticked).map((p) => p.label)
  /** Files on the desktop for Live and Development. */
  const ben = async (key: string, live: string) => {
    await facts(key, 'dev', 'aaaaaaaa', { details: about(BEN, 'never') })
    await facts(key, 'prod', 'bbbbbbbb', { details: about(BEN, 'never') })
    await report(key, 'dev', 'aaaaaaaa', 'works')
    await report(key, 'prod', 'bbbbbbbb', live)
  }

  it('refused in Live, working in both, or asked for by an agent: each opens as it stands, and nothing is written before Save', async () => {
    await ben('refused-ben', 'refused')
    await ben('openrouter-ben', 'works')
    await ben('asked-ben', 'works')
    const id = await ask({ key: 'asked-ben', kind: 'replace', envs: ['prod'] })
    await load()
    const before = await rows()
    calls.length = 0

    expect(top('refused-ben')).toEqual([BEN, 'Refused'])
    expect(lines('refused-ben')).toEqual([['prod', 'refused'], ['dev', 'works']])
    const refused = await openPage('refused-ben')
    expect([refused.card.value, refused.own.phase, ticked(refused), refused.mine.value!.page!.refusal?.envs]).toEqual([null, 'form', ['Live'], ['prod']])

    expect(top('openrouter-ben')).toEqual([BEN, 'Working'])
    expect(lines('openrouter-ben')).toEqual([['prod', 'works'], ['dev', 'works']])
    const works = await openPage('openrouter-ben')
    expect([works.card.value, works.own.phase, ticked(works), works.mine.value!.page!.refusal]).toEqual([null, 'form', ['Live', 'Development'], null])

    const asked = await openPage('asked-ben')
    const card = asked.card.value!
    expect([card.id, card.req.asked_by.agent, card.req.expires_at > Date.now() / 1000, card.page!.phase]).toEqual([id, 'Claude', true, 'form'])
    expect(waiting.cards).toContain(card)

    for (const page of [refused.own, works.own, card.page!]) page.value = NEW
    await nextTick()
    expect([writes(), await rows()]).toEqual([[], before])

    await works.own.save()
    expect(writes().filter((c) => c.url.endsWith('/replace'))).toHaveLength(1)
    expect(works.own.places.map((p) => [p.label, p.status, p.tested])).toEqual([['Live', 'saved', 'works'], ['Development', 'saved', 'works']])
    // It waits for Done.
    expect([works.own.phase, works.own.quiet]).toEqual(['done', false])
  })

  it('a Pages key, an end that is not known, and one that is far off', async () => {
    await env.DB.prepare("UPDATE apps SET kind = 'pages' WHERE id = 'app_shop_web'").run()
    await door('/api/secrets', 'POST', { appId: 'app_shop_web', name: 'SITE_KEY', envs: ['prod'], value: OLD, provider: 'openAI', details: about('The site key', 'never') })
    await facts('shopchat-message-claude-task-token', 'prod', 'eeeeeeee', { details: about('Chat token', 'not known, checked 22 Dec 2026') })
    await facts('shop-inbox-diary-access-token', 'prod', 'ffffffff', { details: about('Inbox token', '1 Dec 2027') })
    await load()

    const site = await openPage('SITE_KEY')
    expect([site.own.phase, site.own.secret!.kind, ticked(site)]).toEqual(['form', 'pages', ['Live']])
    expect(steps).toContain(`<p v-if="page.secret?.kind === 'pages'" class="text-xs text-muted">A new key takes effect at the project's next deployment.</p>`)

    const today = new Date(2026, 11, 26)
    const ends = (key: string) => [expiryLine(row(key).details, today), endLine(row(key).details, today).warn]
    expect(top('shopchat-message-claude-task-token')).toEqual(['Chat token', 'Not tested'])
    expect(ends('shopchat-message-claude-task-token')).toEqual([{ text: 'Not known', warn: false }, false])
    expect(ends('shop-inbox-diary-access-token')).toEqual([{ text: '1 Dec 2027', warn: false }, false])
  })
})
