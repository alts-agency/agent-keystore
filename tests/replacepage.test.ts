import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { effectScope, nextTick } from 'vue'
import worker, { listing } from '../worker/index'
import type { ApiSecretResult, ApiTokenMinted } from '../shared/types'
import { refresh, routeFrom, state } from '../src/lib/store'
import { replaceable } from '../src/lib/keypage'
import { pace, saveWords, valueFault } from '../src/lib/replace'
import steps from '../src/components/ReplaceSteps.vue?raw'
import elsewhereRow from '../src/components/ElsewhereRow.vue?raw'
import requestCard from '../src/components/RequestCard.vue?raw'
import replacePage from '../src/components/ReplacePage.vue?raw'
import { changeThere } from '../src/lib/keys'
import { createReplacePage, waiting, whereLine, type Card } from '../src/lib/waiting'
import { poll, requests } from '../src/lib/requests'
import { providerName } from '../shared/providers'

// The replace page without a browser. Its calls go to the real Worker and to a fake laptop.
const toasts = vi.hoisted(() => [] as string[])
vi.mock('vue-sonner', () => {
  const say = (text: unknown) => void toasts.push(String(text))
  return { toast: Object.assign(say, { success: say, error: say }) }
})

const SITE = 'http://keystore.test'
const LAPTOP = 'http://127.0.0.1:47802'
const OLD = 'sk-old-value-1234567890'
const NEW = 'sk-new-value-0987654321-longer'
const DETAILS = 'The smoke test key | the smoke test reads it | openai.com account Anna | never | keystore'
const HEADERS = { 'content-type': 'application/json', origin: SITE }
const desktopFile = (envName: string) => `C:\\Users\\anna\\keys\\${envName}\\benkey.local`

/** Every call the page made, and everything it could have written the value into. */
const calls: { method: string; url: string; body: string }[] = []
const replies: string[] = []
const stored: string[] = []

type Laptop = (requestId: string, value: string) => Promise<{ status: number; body: unknown } | null>
let laptop: Laptop
const laptopItems = new Map<string, { state: string; error: string | null }>()

let token = ''
async function door(path: string, method: string, body?: unknown, headers: Record<string, string> = HEADERS) {
  const response = await worker.fetch(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
  return { status: response.status, body: (await response.json()) as any }
}
async function agent(path: string, method: string, body?: unknown) {
  if (!token) token = ((await door('/api/tokens', 'POST', { name: 'laptop' })).body as ApiTokenMinted).token
  return door(path, method, body, { authorization: 'Bearer ' + token, 'content-type': 'application/json' })
}

/** The laptop as keystore-ask runs it: it answers at once, then reports the save to the agent door. */
const saves: Laptop = async (id) => {
  const steps = ['Checking', 'Storing']
  await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps })
  const got = (await agent(`/api/agent/requests/${id}`, 'GET')).body
  const places = [{ kind: 'file', where_at: desktopFile(got.env), machine: 'desktop', env: got.env, fingerprint: 'bbbbbbbb' }]
  await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'saved', result: { length: NEW.length, fingerprint: 'bbbbbbbb', tested: 'works' }, places })
  laptopItems.set(id, { state: 'saved', error: null })
  return { status: 200, body: { ok: true } }
}
const fails = (error: string): Laptop => async (id) => {
  await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking'] })
  await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed', error })
  laptopItems.set(id, { state: 'failed', error })
  return { status: 200, body: { ok: true } }
}

beforeAll(() => {
  listing.waitMs = 0
  pace.tick = 0
  pace.tries = 20
})

beforeEach(() => {
  token = ''
  calls.length = replies.length = stored.length = toasts.length = 0
  laptopItems.clear()
  laptop = saves
  state.data = null
  state.keys = []
  waiting.reset()
  const storage = { getItem: () => null, setItem: (k: string, v: string) => void stored.push(k + v), removeItem: () => {} }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('sessionStorage', storage)
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input)
    const body = typeof init.body === 'string' ? init.body : ''
    calls.push({ method: init.method ?? 'GET', url, body })
    if (url.startsWith(LAPTOP)) {
      const path = url.slice(LAPTOP.length)
      if (path === '/console/save') {
        const sent = JSON.parse(body) as { request_id: string; value: string }
        const answer = await laptop(sent.request_id, sent.value)
        if (!answer) throw new TypeError('Failed to fetch')
        replies.push(JSON.stringify(answer.body))
        return Response.json(answer.body, { status: answer.status })
      }
      const item = laptopItems.get(path.split('/').pop()!)
      return Response.json(item ?? {}, { status: item ? 200 : 404 })
    }
    const response = await worker.fetch(new Request(SITE + url, { ...init, headers: HEADERS, signal: undefined }), env)
    replies.push(await response.clone().text())
    return response
  })
})

/** The value leaves only in the body of a save, and lands nowhere else. */
afterEach(async () => {
  vi.unstubAllGlobals()
  const elsewhere = calls.filter((c) => !(c.url.endsWith('/save') && c.body))
  let all = [...elsewhere.map((c) => c.body), ...calls.map((c) => c.url), ...replies, ...stored, ...toasts].join('\n')
  for (const table of ['secrets', 'secret_envs', 'pushes', 'requests', 'places', 'failures']) {
    all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
  }
  expect(all).not.toContain(OLD)
  expect(all).not.toContain(NEW)
})

async function cloudKey(envs = ['prod', 'uat']) {
  const made = await door('/api/secrets', 'POST', { appId: 'app_shop_api', name: 'TEST_KEY', envs, value: OLD, provider: 'openAI', details: DETAILS })
  await refresh()
  return (made.body as ApiSecretResult).secret.id
}

async function fileKey() {
  for (const envName of ['dev', 'prod']) {
    const places = [{ kind: 'file', where_at: desktopFile(envName), machine: 'desktop', env: envName, fingerprint: 'aaaaaaaa' }]
    if (envName === 'dev') places.push({ kind: 'env_file', where_at: 'C:\\Users\\anna\\code\\radio\\.env', machine: 'laptop', env: 'dev', fingerprint: 'aaaaaaaa' })
    await agent('/api/agent/keys/facts', 'POST', { app: 'ben-local', key: 'benkey', env: envName, details: DETAILS, length: 20, places, provider: 'OpenAI' })
  }
  await refresh()
  return state.keys.find((k) => k.key === 'benkey')!.id
}

/** The page as it opens: it reads the Worker once, and nothing is written. */
async function openAll(id: string) {
  const it = effectScope().run(() => createReplacePage(id))!
  await it.own.load()
  return it
}
/** His own replace on it. */
const open = async (id: string) => (await openAll(id)).own
/** The same with a replace of his own that is open already, as a save that failed leaves one. */
async function begun(id: string) {
  expect((await door(`/api/keys/${id}/replace`, 'POST', {})).status).toBeLessThan(300)
  return open(id)
}
const saveCalls = () => calls.filter((c) => c.method === 'POST' && /\/(choose|save)$/.test(c.url)).map((c) => c.url.replace(/.*\/requests\//, ''))
const rowId = async (envName: string) => (await env.DB.prepare('SELECT id FROM requests WHERE env = ? ORDER BY asked_at DESC').bind(envName).first<{ id: string }>())!.id
const refuse = () => env.DB.exec("CREATE TRIGGER refuse BEFORE UPDATE ON mock_store BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
const allow = () => env.DB.exec('DROP TRIGGER refuse')
const summary = (page: Awaited<ReturnType<typeof open>>) => page.places.map((p) => [p.env, p.status])

describe('the address', () => {
  it('reads the replace page of a key', () => {
    expect(routeFrom('/keys/sec_1/replace', '')).toEqual({ view: 'home', keyId: 'sec_1', replacing: true })
  })
})

describe('the words', () => {
  it('says what is wrong with a pasted key', () => {
    expect(valueFault('abcde')).toBe('That looks too short. Copy the whole key and paste it again.')
    for (const bad of ['abcd efgh', 'abcdefgh\nijkl']) {
      expect(valueFault(bad)).toBe('There is a space or a line break in it. Copy only the key and paste it again.')
    }
    expect(valueFault('  abcdefgh\n')).toBeNull()
  })

  it('brings the laptop’s and Cloudflare’s sentences to the agreed ones', () => {
    const off = 'The desktop is off or cannot be reached. Turn it on, then save again. What you pasted is still here.'
    expect(saveWords('The desktop is off or cannot be reached, so nothing was saved. Turn it on, then save again.')).toBe(off)
    expect(saveWords(off)).toBe(off)
    expect(saveWords('The desktop did not confirm the save. Ask again.')).toBe('The desktop did not confirm the save. Save it again to be sure.')
    expect(saveWords('This Worker does not exist', 'cloudflare')).toBe('Not saved. Cloudflare said: This Worker does not exist')
    expect(saveWords('something failed on our side', 'cloudflare')).toBe('Something failed on our side.')
  })
})

describe('which keys the page can replace', () => {
  it('is a Cloudflare key, or a file key with a key file on the desktop', async () => {
    const cloud = await cloudKey()
    const files = await fileKey()
    const key = (id: string) => state.keys.find((k) => k.id === id)!
    expect(replaceable(key(cloud), state.data!.secrets.find((s) => s.id === cloud)!)).toBe(true)
    expect(replaceable(key(files), null)).toBe(true)
    expect(replaceable({ ...key(files), places: key(files).places.filter((p) => p.machine === 'laptop') }, null)).toBe(false)
  })
})

describe('a Cloudflare key', () => {
  it('saves the ticks, then each place in turn, and drops the value', async () => {
    const page = await open(await cloudKey())
    expect(page.phase).toBe('form')
    expect(page.places.map((p) => [p.env, p.where, p.ticked])).toEqual([
      ['prod', 'Cloudflare, Worker shop-api', true],
      ['uat', 'Cloudflare, Worker shop-api-uat', true],
    ])
    page.value = NEW
    await page.save()
    const [prod, uat] = [await rowId('prod'), await rowId('uat')]
    expect(saveCalls()).toEqual([expect.stringMatching(/^groups\/\w+\/choose$/), `${prod}/save`, `${uat}/save`])
    expect(page.phase).toBe('done')
    expect(page.title).toBe('Saved in all 2 places')
    expect(page.advice).toBe('Now delete the old key on OpenAI, so it stops working.')
    expect(page.value).toBe('')
    expect(page.provider).toEqual({ name: 'OpenAI', known: true, page: 'https://openai.com' })
  })

  it('does not call anything with a key that looks wrong', async () => {
    const page = await open(await cloudKey())
    page.value = 'short'
    await page.save()
    expect(page.fault).toBe('That looks too short. Copy the whole key and paste it again.')
    expect(saveCalls()).toEqual([])
  })

  it('keeps the old key where a place is unticked, and says so', async () => {
    const page = await open(await cloudKey())
    page.tick('uat', false)
    page.value = NEW
    await page.save()
    expect(summary(page)).toEqual([['prod', 'saved'], ['uat', 'kept']])
    expect(page.title).toBe('Saved in 1 place')
    expect(page.advice).toBe('Keep the old key on OpenAI. Still using it: Testing.')
  })

  it('keeps the value when a place fails, and saves that place alone again', async () => {
    const page = await open(await cloudKey())
    page.value = NEW
    // Cloudflare takes Live and refuses Testing.
    await env.DB.exec("CREATE TRIGGER refuse BEFORE UPDATE ON mock_store WHEN old.name LIKE '%UAT' BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
    await page.save()
    await allow()
    expect(page.phase).toBe('failed')
    expect(page.title).toBe('Testing did not take the new key')
    expect(page.advice).toBe('Keep the old key on OpenAI until Testing is saved.')
    expect(page.places[1]!.error).toMatch(/^Not saved\. Cloudflare said: /)
    expect(page.value).toBe(NEW)
    calls.length = 0
    await page.again('uat')
    expect(saveCalls()).toEqual([`${await rowId('uat')}/save`])
    expect(page.phase).toBe('done')
    expect(page.value).toBe('')
  })

  it('shows the form again after a reload, for the places that are left', async () => {
    const id = await cloudKey()
    const first = await open(id)
    first.value = NEW
    await refuse()
    await first.save()
    await allow()
    const again = await open(id)
    expect(again.phase).toBe('form')
    expect(summary(again)).toEqual([['prod', 'failed'], ['uat', 'failed']])
    again.value = NEW
    await again.save()
    expect(again.phase).toBe('done')
  })

  it('says the time ran out, and drops the value', async () => {
    const page = await begun(await cloudKey())
    page.value = NEW
    await env.DB.prepare("UPDATE requests SET expires_at = '2000-01-01T00:00:00Z'").run()
    await page.load()
    expect(page.phase).toBe('ended')
    expect(page.ended).toMatch(/^Time ran out at .+\. If you still want to replace this key, press Paste again\.$/)
    expect(page.value).toBe('')
  })

  it.each([
    ['no replace of his own', openAll],
    ['one that is open', async (id: string) => (await begun(id), openAll(id))],
  ])('a newer ask takes over with its box and his paste, and is not touched: %s', async (_, opened) => {
    const it = await opened(await cloudKey())
    it.own.value = NEW
    const ask = (await agent('/api/agent/requests', 'POST', { kind: 'replace', app: 'shop-api', key: 'TEST_KEY', why: 'It expires.' })).body.id
    await it.own.load()
    await nextTick()
    expect([it.own.phase, it.own.ended]).toEqual(['form', null])
    const card = it.card.value!
    expect([card.id, card.page!.phase, waiting.value(card)]).toEqual([ask, 'form', NEW])
    expect((await agent(`/api/agent/requests/${ask}`, 'GET')).body.state).toBe('waiting')
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM pushes WHERE action = 'ask'").first<{ n: number }>())!.n).toBe(0)
  })

  it('says the key is gone', async () => {
    const id = await cloudKey()
    const it = await openAll(id)
    it.own.value = NEW
    await door(`/api/secrets/${id}`, 'DELETE', { confirm: 'TEST_KEY' })
    await it.own.save()
    // Without a card the page has its panel.
    expect([it.mine.value, it.card.value, it.own.value]).toEqual([null, null, ''])
    expect(replacePage).toMatch(/<div v-else [^>]*>\s*<h1 [^>]*>This key is not in Keystore any more\.<\/h1>/)
  })

  it('on leaving, drops the value and ends nothing', async () => {
    const id = await cloudKey()
    const count = async (where: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM requests ${where}`).first<{ n: number }>())!.n
    const page = await open(id)
    page.value = NEW
    page.leave()
    expect([page.value, await count('')]).toEqual(['', 0])

    const his = await begun(id)
    his.value = NEW
    his.leave()
    expect([his.value, await count("WHERE state = 'waiting'")]).toEqual(['', 2])

    await agent('/api/agent/requests', 'POST', { kind: 'replace', app: 'shop-api', key: 'TEST_KEY', why: 'It expires.' })
    const theirs = await openAll(id)
    theirs.drop()
    theirs.own.leave()
    expect(await count("WHERE state = 'waiting' AND why IS NOT NULL")).toBe(2)
  })

  it('on leaving after a failure, keeps the replace', async () => {
    const page = await open(await cloudKey())
    page.value = NEW
    await refuse()
    await page.save()
    await allow()
    await page.leave()
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE state = 'failed'").first<{ n: number }>())!.n).toBe(2)
  })
})

describe('a file key', () => {
  it('saves through the laptop, and names the place it cannot change', async () => {
    const page = await open(await fileKey())
    expect(page.places.map((p) => [p.env, p.where])).toEqual([
      ['prod', 'File on the desktop'],
      ['dev', 'File on the desktop'],
    ])
    expect(page.elsewhere.map((p) => p.where_at)).toEqual(['C:\\Users\\anna\\code\\radio\\.env'])
    page.value = NEW
    await page.save()
    expect(page.phase).toBe('done')
    // Not "all": the laptop's .env still holds the old key.
    expect(page.title).toBe('Saved in 2 places')
    expect(page.advice).toBe('Keep the old key on OpenAI. Still using it: the file C:\\Users\\anna\\code\\radio\\.env on the laptop.')
    expect(page.places.map((p) => p.tested)).toEqual(['works', 'works'])
  })

  it.each([
    ['the laptop does not answer', (async () => null) as Laptop, 'Keystore cannot reach your laptop, so nothing was saved. What you pasted is still here.'],
    [
      'the desktop is off',
      (async () => ({ status: 503, body: { ok: false, error: 'The desktop is off or cannot be reached, so nothing was saved. Turn it on, then save again.' } })) as Laptop,
      'The desktop is off or cannot be reached. Turn it on, then save again. What you pasted is still here.',
    ],
  ])('stays on the form when %s', async (_, way, words) => {
    const page = await open(await fileKey())
    page.value = NEW
    laptop = way
    await page.save()
    expect(page.phase).toBe('form')
    expect(page.fault).toBe(words)
    expect(page.value).toBe(NEW)
    laptop = saves
    await page.save()
    expect(page.phase).toBe('done')
  })

  it('shows a save the desktop did not confirm, and saves it again without a new paste', async () => {
    const page = await open(await fileKey())
    page.value = NEW
    laptop = fails('The desktop did not confirm the save. Ask again.')
    await page.save()
    expect(page.phase).toBe('failed')
    expect(page.title).toBe('Live and Development: not confirmed')
    // Nobody knows whether the file changed, so the page may not claim it kept the old key.
    expect(page.places.map((p) => p.unsure)).toEqual([true, true])
    expect(page.places[0]!.error).toBe('The desktop did not confirm the save. Save it again to be sure.')
    // The row still says failed while the laptop's second try starts: that is not the second try's answer.
    laptop = async (id, value) => {
      laptopItems.set(id, { state: 'saving', error: null })
      setTimeout(() => void saves(id, value), 5)
      return { status: 200, body: { ok: true } }
    }
    pace.tick = 2
    pace.tries = 500
    await page.again('prod')
    pace.tick = 0
    pace.tries = 20
    expect(summary(page)).toEqual([['prod', 'saved'], ['dev', 'failed']])
  })

  it('gives up on a laptop that never says how it ended', async () => {
    const page = await open(await fileKey())
    page.value = NEW
    laptop = async () => ({ status: 200, body: { ok: true } })
    await page.save()
    expect(page.places[0]!.error).toBe('The desktop did not confirm the save. Save it again to be sure.')
    expect(page.value).toBe(NEW)
  })
})

/** An agent's ask, as the laptop posts it. */
async function asks(over: Record<string, unknown>) {
  const made = await agent('/api/agent/requests', 'POST', {
    app: 'shop-api',
    why: 'Ben needs it for the inbox.',
    details: DETAILS,
    env: 'prod',
    where: 'cloudflare',
    provider: 'openrouter',
    asked_by: { machine: 'desktop', agent: 'Claude', session: 's1' },
    ...over,
  })
  expect(made.status).toBe(201)
  return made.body.id as string
}
const newKey = (over: Record<string, unknown> = {}) => asks({ key: 'NEW_KEY', ...over })
const fileAsk = (over: Record<string, unknown> = {}) => newKey({ where: 'file', app: 'ben-local', key: 'new-file-key', env: 'dev', ...over })
const sql = (text: string) => env.DB.prepare(text).run()
const long = "'2000-01-01T00:00:00.000Z'"
const card = (): Card => {
  expect(waiting.cards).toHaveLength(1)
  return waiting.cards[0]!
}

describe('Home', () => {
  beforeEach(async () => {
    await sql('DELETE FROM requests')
    waiting.reset()
    await poll()
    await refresh()
  })

  it('shows the rows of one group as one card with one count, ticked as the agent asked', async () => {
    await cloudKey()
    await asks({ kind: 'replace', key: 'TEST_KEY', envs: ['prod'] })
    await poll()
    expect(card().page).not.toBeNull()
    expect(waiting.needing.value).toBe(1)
    expect(card().page!.places.map((p) => [p.env, p.ticked])).toEqual([['prod', true], ['uat', false]])
    expect(card().page!.provider.name).toBe('OpenAI')
    expect(whereLine(card().page!.group!.places)).toBe('Cloudflare for Live and Testing')
    const place = (machine: string, env: string) => ({ env, machine, kind: 'file', where_at: 'x', elsewhere: false })
    expect(whereLine([place('laptop', 'dev'), place('desktop', 'dev'), place('desktop', 'prod')])).toBe('Files on the laptop and the desktop')
  })

  it('shows no card for Anna’s own replace and does not count it', async () => {
    await begun(await cloudKey())
    await poll()
    expect(waiting.cards).toEqual([])
    expect(waiting.needing.value).toBe(0)
  })

  it('saves an agent’s replace from the card, and keeps it until Done', async () => {
    await cloudKey()
    await asks({ kind: 'replace', key: 'TEST_KEY' })
    await poll()
    const page = card().page!
    page.value = NEW
    await page.save()
    expect(page.phase).toBe('done')
    await sql(`UPDATE requests SET updated_at = ${long}`)
    await poll()
    expect(card().page!.title).toBe('Saved in all 2 places')
    expect(waiting.leaves(card())).toBe(false)
    expect(waiting.needing.value).toBe(0)
    await waiting.dismiss(card())
    await poll()
    expect(waiting.cards).toEqual([])
  })

  it('cancels an agent’s replace, says who knows, and lets the card leave by itself', async () => {
    await cloudKey()
    await asks({ kind: 'replace', key: 'TEST_KEY' })
    await poll()
    await card().page!.cancel()
    expect(card().page!.ended).toBe('Cancelled. Nothing was saved, and Claude knows.')
    expect(waiting.leaves(card())).toBe(true)
  })

  it('says a replace ran out, naming the asker, and dismisses the group', async () => {
    await cloudKey()
    await asks({ kind: 'replace', key: 'TEST_KEY' })
    await poll()
    await sql(`UPDATE requests SET expires_at = ${long}`)
    await poll()
    await sql(`UPDATE requests SET updated_at = ${long}`)
    await poll()
    expect(card().page!.ended).toMatch(/^Time ran out at .+\. If you still want to replace this key, ask Claude to send it again\.$/)
    expect(waiting.leaves(card())).toBe(false)
    await waiting.dismiss(card())
    expect(calls.some((c) => /\/groups\/\w+\/dismiss$/.test(c.url))).toBe(true)
    await poll()
    expect(waiting.cards).toEqual([])
  })

  it('dismisses a failed replace, which the Worker ends by cancel', async () => {
    await cloudKey()
    await asks({ kind: 'replace', key: 'TEST_KEY' })
    await poll()
    await refuse()
    card().page!.value = NEW
    await card().page!.save()
    await allow()
    expect(card().page!.phase).toBe('failed')
    await waiting.dismiss(card())
    await poll()
    expect(waiting.cards).toEqual([])
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE state = 'failed'").first<{ n: number }>())!.n).toBe(0)
  })

  it('saves a new Cloudflare key, keeps it on a refusal and saves again without a new paste', async () => {
    await newKey()
    await poll()
    waiting.type(card(), NEW)
    await env.DB.exec("CREATE TRIGGER refuse BEFORE INSERT ON mock_store BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
    expect(await waiting.save(card())).toBeNull()
    await allow()
    expect(waiting.phase(card())).toBe('failed')
    expect(waiting.fault(card())).toMatch(/^Not saved\. Cloudflare said: /)
    expect(waiting.value(card())).toBe(NEW)
    expect(waiting.needing.value).toBe(1)
    await waiting.save(card())
    expect(waiting.phase(card())).toBe('saved')
    expect(waiting.words(card())).toBe('Saved. This key cannot be tested here.')
    expect(waiting.value(card())).toBe('')
    expect(waiting.leaves(card())).toBe(true)
  })

  it('keeps a new file key after a failed save, and shows the second try as saving', async () => {
    await fileAsk()
    await poll()
    waiting.type(card(), NEW)
    laptop = fails('The desktop is off or cannot be reached, so nothing was saved. Turn it on, then save again.')
    await waiting.save(card())
    expect(waiting.phase(card())).toBe('failed')
    expect(waiting.fault(card())).toBe('The desktop is off or cannot be reached. Turn it on, then save again. What you pasted is still here.')
    expect(waiting.value(card())).toBe(NEW)
    // The row still says failed while the laptop's second try runs.
    const seen: string[] = []
    laptop = async (id, value) => {
      laptopItems.set(id, { state: 'saving', error: null })
      setTimeout(() => {
        seen.push(waiting.phase(card()))
        void saves(id, value)
      }, 10)
      return { status: 200, body: { ok: true } }
    }
    pace.tick = 2
    pace.tries = 500
    await waiting.save(card())
    pace.tick = 0
    pace.tries = 20
    expect(seen).toEqual(['saving'])
    expect(waiting.phase(card())).toBe('saved')
    expect(waiting.words(card())).toBe('Saved. OpenRouter accepts it.')
    expect(waiting.value(card())).toBe('')
  })

  it('keeps what was pasted when the laptop does not answer, or never confirms', async () => {
    await fileAsk()
    await poll()
    waiting.type(card(), NEW)
    laptop = async () => null
    expect(await waiting.save(card())).toBe('Keystore cannot reach your laptop, so nothing was saved. What you pasted is still here.')
    expect(waiting.value(card())).toBe(NEW)
    expect(waiting.phase(card())).toBe('form')
    laptop = async () => ({ status: 200, body: { ok: true } })
    await waiting.save(card())
    expect(waiting.phase(card())).toBe('failed')
    expect(waiting.fault(card())).toBe('The desktop did not confirm the save. Save it again to be sure.')
    expect(waiting.value(card())).toBe(NEW)
    await waiting.cancel(card())
    expect(waiting.phase(card())).toBe('cancelled')
    expect(waiting.value(card())).toBe('')
  })

  it('says what is wrong with a new key before it sends anything', async () => {
    await newKey()
    await poll()
    waiting.type(card(), 'short')
    expect(await waiting.save(card())).toBe('That looks too short. Copy the whole key and paste it again.')
    expect(saveCalls()).toEqual([])
  })

  it('keeps a key the provider refused until Done, after the Worker has dropped it', async () => {
    await fileAsk({ asked_by: { machine: 'laptop' } })
    await poll()
    laptop = async (id) => {
      const places = [{ kind: 'file', where_at: desktopFile('dev'), machine: 'desktop', env: 'dev', fingerprint: 'bbbbbbbb' }]
      await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking'] })
      await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'saved', result: { length: NEW.length, fingerprint: 'bbbbbbbb', tested: 'refused' }, places })
      laptopItems.set(id, { state: 'saved', error: null })
      return { status: 200, body: { ok: true } }
    }
    waiting.type(card(), NEW)
    await waiting.save(card())
    await sql(`UPDATE requests SET updated_at = ${long}`)
    await poll()
    expect(waiting.words(card())).toBe('Saved, but OpenRouter refused it. Check that you copied the whole key.')
    expect(waiting.leaves(card())).toBe(false)
    const ask = card().id
    await waiting.dismiss(card())
    await poll()
    await refresh()
    // The ask is put away. The key is refused, so its own card stands there now.
    expect(card().id).not.toBe(ask)
    expect(card().req.why).toBe('OpenRouter did not accept this key.')
  })

  it('says a new ask was cancelled or ran out, and calls an unnamed asker your agent', async () => {
    await newKey({ asked_by: { machine: 'laptop' } })
    await poll()
    await waiting.cancel(card())
    expect(waiting.words(card())).toBe('Cancelled. Nothing was saved, and your agent knows.')
    await sql('DELETE FROM requests')
    waiting.reset()
    await newKey()
    await poll()
    await sql(`UPDATE requests SET expires_at = ${long}`)
    await poll()
    expect(waiting.words(card())).toMatch(/^Time ran out at .+\. If you still want to add this key, ask Claude to send it again\.$/)
    await waiting.dismiss(card())
    await poll()
    expect(waiting.cards).toEqual([])
  })

  it('pastes into the one box that waits, a group counted as one, and into none of two', async () => {
    await cloudKey()
    await asks({ kind: 'replace', key: 'TEST_KEY' })
    await poll()
    expect(waiting.paste(`  ${NEW}\n`)).toBe(true)
    expect(card().page!.value).toBe(NEW)
    expect(waiting.dirty()).toBe(true)
    waiting.drop()
    expect(card().page!.value).toBe('')
    expect(waiting.dirty()).toBe(false)
    await newKey()
    await poll()
    expect(waiting.needing.value).toBe(2)
    expect(waiting.paste(NEW)).toBe(false)
  })

  it('writes a provider’s name as the provider does', () => {
    expect(['openrouter', 'OPENAI', 'xai', 'github', 'resend', null].map(providerName)).toEqual([
      'OpenRouter', 'OpenAI', 'xAI', 'GitHub', 'Resend', null,
    ])
  })
})

describe('the replace page of a key an agent asks for', () => {
  let id = ''
  beforeEach(async () => {
    await sql('DELETE FROM requests')
    waiting.reset()
    for (const envName of ['dev', 'prod']) {
      const places = [{ kind: 'file', where_at: `C:\\Users\\anna\\keys\\${envName}\\two.local`, machine: 'desktop', env: envName, fingerprint: 'aaaaaaaa' }]
      await agent('/api/agent/keys/facts', 'POST', { app: 'shop', key: 'two', env: envName, details: DETAILS, length: 20, places, provider: 'openrouter' })
    }
    await poll()
    await refresh()
    id = state.keys.find((k) => k.key === 'two')!.id
  })
  const forTwo = (over: Record<string, unknown> = {}) => asks({ app: 'shop', key: 'two', where: 'file', ...over })
  const openPage = () => openAll(id)
  const states = async () => (await env.DB.prepare('SELECT state FROM requests ORDER BY asked_at, id').all<{ state: string }>()).results.map((r) => r.state)
  /** His own replace, with a key pasted. */
  const his = async () => {
    const it = await openPage()
    it.own.value = NEW
    return it
  }
  const ticks = (it: Awaited<ReturnType<typeof openPage>>) => it.own.places.filter((p) => p.ticked).map((p) => p.label)
  const print = (envName: string) => state.keys.find((k) => k.key === 'two')!.places.find((p) => p.env === envName && p.kind === 'file')!.fingerprint
  const report = (envName: string, verdict: string, key = 'two', fingerprint = 'aaaaaaaa') =>
    agent('/api/agent/keys/tests', 'POST', { tests: [{ app: 'shop', key, env: envName, fingerprint, state: verdict, at: new Date().toISOString() }] })
  const facts = (key: string, envName: string, places: Record<string, unknown>[]) =>
    agent('/api/agent/keys/facts', 'POST', { app: 'shop', key, env: envName, details: DETAILS, length: 20, places: places.map((p) => ({ env: envName, fingerprint: 'aaaaaaaa', ...p })), provider: 'openrouter' })
  const ENV_FILE = 'C:\\Users\\anna\\code\\radio\\.env'
  const dotEnv = (machine = 'laptop') => ({ kind: 'env_file', where_at: ENV_FILE, machine })
  const keyFile = (key: string, envName: string) => ({ kind: 'file', where_at: `C:\\Users\\anna\\keys\\${envName}\\${key}.local`, machine: 'desktop' })
  const idOf = (key: string) => state.keys.find((k) => k.key === key)!.id
  const posts = () => calls.filter((c) => c.method !== 'GET')
  /** The laptop with the key's own file: one answer for Live, one for Development. */
  const half = (first: Laptop, second: Laptop): Laptop => async (row, value) => ((await agent(`/api/agent/requests/${row}`, 'GET')).body.env === 'prod' ? first : second)(row, value)
  const good: Laptop = async (row) => {
    await agent(`/api/agent/requests/${row}/progress`, 'POST', { done: 1, steps: ['Checking'] })
    const got = (await agent(`/api/agent/requests/${row}`, 'GET')).body
    await agent(`/api/agent/requests/${row}/result`, 'POST', { state: 'saved', result: { length: NEW.length, fingerprint: 'cccccccc', tested: 'works' }, places: [{ ...keyFile(got.key, got.env), env: got.env, fingerprint: 'cccccccc' }] })
    laptopItems.set(row, { state: 'saved', error: null })
    return { status: 200, body: { ok: true } }
  }
  const broken = fails('The save did not finish (OSError). Save again.')

  it('shows the card of a new ask, and opening and leaving write nothing', async () => {
    const ask = await forTwo()
    calls.length = 0
    const it = await openPage()
    expect(it.card.value).toBe(card())
    expect([card().id, waiting.phase(card()), card().req.asked_by.agent]).toEqual([ask, 'form', 'Claude'])
    waiting.type(card(), NEW)
    expect(it.dirty()).toBe(true)
    it.drop()
    expect([it.dirty(), waiting.value(card())]).toEqual([false, ''])
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
    expect(await states()).toEqual(['waiting'])
  })

  it('shows an agent’s replace as its one card, until Done', async () => {
    await forTwo({ kind: 'replace', envs: ['prod'] })
    const it = await openPage()
    expect(it.card.value).toBe(card())
    const page = card().page!
    expect(page.places.map((p) => [p.label, p.ticked])).toEqual([['Live', true], ['Development', false]])
    page.value = NEW
    await page.save()
    await poll()
    expect([it.card.value, page.phase, page.title, waiting.leaves(card()), it.over.value]).toEqual([card(), 'done', 'Saved in 1 place', false, false])
    await waiting.dismiss(card())
    expect(it.over.value).toBe(true)
    expect((await openPage()).card.value).toBeNull()
  })

  it('shows the first of two asks, and keeps it after Cancel', async () => {
    const live = await forTwo()
    await forTwo({ env: 'dev' })
    const it = await openPage()
    expect(waiting.cards).toHaveLength(2)
    expect(it.card.value!.id).toBe(live)
    await waiting.cancel(it.card.value!)
    expect(it.card.value!.id).toBe(live)
    expect(waiting.words(it.card.value!)).toBe('Cancelled. Nothing was saved, and Claude knows.')
    expect(waiting.leaves(it.card.value!)).toBe(true)
  })

  it('shows the card of an ask that another tab is saving', async () => {
    await forTwo({ kind: 'replace' })
    await sql("UPDATE requests SET state = 'saving' WHERE env = 'prod'")
    const it = await openPage()
    expect([it.card.value, it.card.value!.page!.phase, it.own.telling]).toEqual([card(), 'saving', false])
  })

  it('gives way to an ask at once while his own replace is only begun, and shows none that has ended', async () => {
    const it = await his()
    expect([it.card.value, it.own.phase]).toEqual([null, 'form'])
    await forTwo({ kind: 'replace' })
    await poll()
    expect([it.card.value, it.own.value, waiting.value(card())]).toEqual([card(), '', NEW])
    await waiting.cancel(card())
    expect((await openPage()).card.value).toBeNull()
  })

  it('keeps his finished result, also when the Worker no longer lists it, and the ask waits for the next opening', async () => {
    const it = await his()
    await it.own.save()
    const said = [it.own.title, it.own.advice]
    expect(said).toEqual(['Saved in all 2 places', 'Now delete the old key on OpenRouter, so it stops working.'])
    await forTwo({ kind: 'replace' })
    await poll()
    await sql(`UPDATE requests SET updated_at = ${long} WHERE state = 'saved'`)
    await poll()
    expect([it.card.value, it.own.phase, it.own.title, it.own.advice]).toEqual([null, 'done', ...said])
    expect((await openPage()).card.value).toBe(card())
    expect(card().page!.phase).toBe('form')
  })

  it.each([
    ['took the new key', saves, 'Live took the new key.'],
    ['was left unconfirmed', fails('The desktop did not confirm the save. Ask again.'), 'Live: not confirmed.'],
  ])('says that a place %s when an ask ends his save, and Paste again shows the ask', async (_, first, words) => {
    const it = await his()
    const shown: unknown[] = []
    laptop = async (row, value) => {
      const out = await first(row, value)
      await forTwo({ kind: 'replace' })
      await poll()
      shown.push(it.card.value)
      laptop = async () => ({ status: 400, body: { ok: false, error: 'This ask is not open any more.' } })
      return out
    }
    await it.own.save()
    await poll()
    expect(shown).toEqual([null])
    expect([it.card.value, it.own.ended]).toEqual([null, `A newer ask for this key took over, so nothing more is saved here. ${words}`])
    calls.length = 0
    it.own.reopen()
    await nextTick()
    expect(it.card.value).toBe(card())
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
    expect(card().page!.phase).toBe('form')
  })

  it.each(['an ask came since the last look', 'the page never read the asks'])('Save ends no ask when Keystore cannot be reached: %s', async (when) => {
    const real = fetch
    const down = () => vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (url === '/api/requests' ? Response.json({ error: 'down' }, { status: 500 }) : real(url, init)))
    if (when.startsWith('the page')) {
      requests.loaded.value = false
      down()
      const it = await openPage()
      // Nobody knows yet what he left out of a replace of his own, so nothing is ticked and there is no box.
      expect([it.own.decided, ticks(it)]).toEqual([false, []])
      vi.stubGlobal('fetch', real)
      await poll()
      await nextTick()
      return expect([it.own.decided, ticks(it)]).toEqual([true, ['Live', 'Development']])
    }
    const it = await his()
    const ask = await forTwo()
    down()
    calls.length = 0
    await it.own.save()
    expect(posts()).toEqual([])
    expect([it.own.fault, it.own.busy, it.own.value]).toEqual(['Keystore could not be reached, so nothing was saved. What you pasted is still here.', false, NEW])
    vi.stubGlobal('fetch', real)
    await it.own.save()
    await nextTick()
    expect([it.card.value!.id, waiting.value(it.card.value!), it.own.busy]).toEqual([ask, NEW, false])
    expect(await states()).toEqual(['waiting'])
  })

  it('has its box and both ticks at once, and writes nothing until Save', async () => {
    calls.length = 0
    const it = await openPage()
    expect([it.own.phase, it.own.decided, ticks(it)]).toEqual(['form', true, ['Live', 'Development']])
    it.own.tick('dev', false)
    it.own.tick('dev', true)
    it.own.value = NEW
    expect(it.dirty()).toBe(true)
    it.drop()
    expect([it.dirty(), posts(), await states()]).toEqual([false, [], []])
    it.own.value = NEW
    await it.own.save()
    expect([it.own.phase, it.own.title, it.own.advice]).toEqual(['done', 'Saved in all 2 places', 'Now delete the old key on OpenRouter, so it stops working.'])
    // Done stands there until he presses it.
    expect([it.own.settled, it.own.quiet]).toEqual([true, false])
    expect(posts().filter((c) => c.url.endsWith('/replace'))).toHaveLength(1)
  })

  it('keeps its ticks when the key is tested or read again', async () => {
    await report('prod', 'refused')
    await refresh()
    const it = await his()
    expect(ticks(it)).toEqual(['Live'])
    await report('prod', 'works')
    await refresh(true)
    await nextTick()
    expect(ticks(it)).toEqual(['Live'])
    laptop = good
    await it.own.save()
    expect([print('prod'), print('dev')]).toEqual(['cccccccc', 'aaaaaaaa'])
  })

  it('has a saved place as saved and the failed one ticked when it is opened again, and saves on without a second replace', async () => {
    const it = await his()
    laptop = half(good, broken)
    await it.own.save()
    expect([it.own.phase, summary(it.own)]).toEqual(['failed', [['prod', 'saved'], ['dev', 'failed']]])
    it.own.leave()
    const again = await openPage()
    expect([again.own.phase, summary(again.own), ticks(again)]).toEqual(['form', [['prod', 'saved'], ['dev', 'failed']], ['Development']])
    laptop = good
    again.own.value = NEW
    await again.own.save()
    expect([again.own.title, await states()]).toEqual(['Saved in all 2 places', ['saved', 'saved']])
    // And without leaving the page, without a new paste.
    const third = await his()
    laptop = half(good, broken)
    await third.own.save()
    laptop = good
    await third.own.again('dev')
    expect([third.own.phase, third.own.value]).toEqual(['done', ''])
  })

  it.each([
    ['within the hour', false, false],
    ['after the hour', true, false],
    ['and refused by now', false, true],
  ])('a place he left out stays left out when the page is opened again: %s', async (_, late, no) => {
    const first = await his()
    first.own.tick('dev', false)
    laptop = broken
    await first.own.save()
    first.own.leave()
    if (late) await sql(`UPDATE requests SET expires_at = ${long}`)
    if (no) for (const envName of ['dev', 'prod']) await report(envName, 'refused')
    await refresh()
    const it = await openPage()
    expect(ticks(it)).toEqual(['Live'])
    laptop = good
    it.own.value = NEW
    await it.own.save()
    expect([it.own.phase, it.own.title, print('prod'), print('dev')]).toEqual(['done', 'Saved in 1 place', 'cccccccc', 'aaaaaaaa'])
  })

  /** Live failed and the hour is over; Development was not reached, or he left it out, or it failed too. */
  const lateOne = async (dev: 'not reached' | 'left out' | 'failed too') => {
    const first = await his()
    if (dev === 'left out') first.own.tick('dev', false)
    laptop = async (row, value) => {
      if (dev === 'not reached') first.own.leave()
      return broken(row, value)
    }
    await first.own.save()
    first.own.leave()
    await sql(`UPDATE requests SET expires_at = ${long}`)
    await poll()
    laptop = good
    calls.length = 0
  }

  it.each(['not reached', 'left out'] as const)('after the hour Save makes a new replace when a ticked place needs one: Development was %s', async (dev) => {
    await lateOne(dev)
    const it = await openPage()
    expect([it.own.phase, ticks(it), posts()]).toEqual(['form', dev === 'left out' ? ['Live'] : ['Live', 'Development'], []])
    it.own.tick('dev', true)
    it.own.value = NEW
    await it.own.save()
    expect([it.own.phase, it.own.title, print('prod'), print('dev')]).toEqual(['done', 'Saved in all 2 places', 'cccccccc', 'cccccccc'])
    expect(posts().filter((c) => c.url.endsWith('/replace'))).toHaveLength(1)
  })

  it('after the hour a new replace leaves alone what he unticked, and does not call an unconfirmed place kept', async () => {
    await lateOne('failed too')
    const it = await openPage()
    it.own.tick('prod', false)
    it.own.value = NEW
    await it.own.save()
    expect([summary(it.own), it.own.places[0]!.unsure, print('prod'), print('dev')]).toEqual([[['prod', 'kept'], ['dev', 'saved']], true, 'aaaaaaaa', 'cccccccc'])
  })

  it('after the hour the failed place alone is saved without a new replace', async () => {
    const first = await his()
    laptop = half(good, broken)
    await first.own.save()
    first.own.leave()
    await sql(`UPDATE requests SET expires_at = ${long}`)
    const it = await openPage()
    laptop = good
    it.own.value = NEW
    calls.length = 0
    await it.own.save()
    expect([it.own.phase, posts().map((c) => c.url.replace(/.*\//, ''))]).toEqual(['done', ['save']])
  })

  it('Home’s card of a refused key makes a new one after the hour too', async () => {
    for (const envName of ['dev', 'prod']) await report(envName, 'refused')
    await refresh()
    await lateOne('not reached')
    const page = card().page!
    expect(page.phase).toBe('form')
    page.value = NEW
    await page.save()
    expect([page.phase, print('prod'), print('dev')]).toEqual(['done', 'cccccccc', 'cccccccc'])
  })

  it('says why when the Worker does not take the ticks, also when a place failed before, and keeps the paste', async () => {
    await lateOne('left out')
    await sql("UPDATE requests SET expires_at = '2999-01-01T00:00:00.000Z'")
    const it = await openPage()
    it.own.tick('dev', true)
    it.own.value = NEW
    const real = fetch
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (url.endsWith('/choose') ? Response.json({ error: 'the time for that replace has run out' }, { status: 400 }) : real(url, init)))
    await it.own.save()
    expect([it.own.phase, it.own.fault, it.own.value]).toEqual(['form', 'The time for that replace has run out.', NEW])
    vi.stubGlobal('fetch', real)
    await it.own.save()
    expect([it.own.phase, print('prod'), print('dev')]).toEqual(['done', 'cccccccc', 'cccccccc'])
  })

  it.each(['before the keys are read again', 'after it'])('a place that is added after the page was opened keeps its key, and the advice names it: %s', async (when) => {
    await facts('late', 'prod', [{ ...keyFile('late', 'prod'), fingerprint: 'dddddddd' }])
    await refresh()
    id = idOf('late')
    const it = await his()
    expect(ticks(it)).toEqual(['Live'])
    await facts('late', 'dev', [{ ...keyFile('late', 'dev'), fingerprint: 'dddddddd' }])
    if (when === 'after it') await refresh(true)
    laptop = good
    await it.own.save()
    expect(summary(it.own)).toEqual([['prod', 'saved'], ['dev', 'kept']])
    expect(it.own.advice).toBe('Keep the old key on OpenRouter. Still using it: Development.')
    expect(state.keys.find((k) => k.id === id)!.places.map((p) => [p.env, p.fingerprint]).sort()).toEqual([['dev', 'dddddddd'], ['prod', 'cccccccc']])
  })

  it('takes up his own open replace at Save', async () => {
    const it = await his()
    await door(`/api/keys/${id}/replace`, 'POST', {})
    await it.own.save()
    expect([it.own.phase, await states()]).toEqual(['done', ['saved', 'saved']])
  })

  it('names a place it cannot change before any request, and what is only there has no box', async () => {
    await facts('two', 'dev', [dotEnv('both')])
    await facts('plain', 'prod', [{ ...keyFile('plain', 'prod'), fingerprint: 'eeeeeeee' }])
    await facts('plain', 'dev', [{ ...dotEnv(), fingerprint: 'dddddddd' }])
    await facts('lap', 'dev', [{ ...dotEnv(), fingerprint: 'dddddddd' }])
    await report('dev', 'refused', 'plain', 'dddddddd')
    await refresh()
    const two = await openPage()
    expect(two.own.elsewhere.map(changeThere)).toEqual([`Keystore cannot change it. Change it in ${ENV_FILE} on the laptop and the desktop.`])
    id = idOf('plain')
    const it = await openPage()
    expect([it.own.phase, it.own.places.map((p) => [p.label, p.ticked])]).toEqual(['form', [['Live', false]]])
    expect(it.own.elsewhere.map(changeThere)).toEqual([`Keystore cannot change it. Change it in ${ENV_FILE} on the laptop.`])
    id = idOf('lap')
    const lap = await openPage()
    expect([lap.own.phase, lap.own.places, lap.own.elsewhere.length]).toEqual(['stuck', [], 1])
    expect(await states()).toEqual([])
    two.own.value = NEW
    await two.own.save()
    expect(two.own.advice).toBe(`Keep the old key on OpenRouter. Still using it: the file ${ENV_FILE} on the laptop and the desktop.`)
  })

  it('names a file of a Cloudflare key before any request', async () => {
    id = await cloudKey(['prod'])
    await env.DB.prepare("INSERT INTO places (id, secret_id, env, kind, where_at, machine) VALUES ('p_x', ?, 'dev', 'env_file', ?, 'laptop')").bind(id, ENV_FILE).run()
    await refresh()
    const it = await openPage()
    expect([ticks(it), it.own.elsewhere.map((p) => p.where_at), await states()]).toEqual([['Live'], [ENV_FILE], []])
  })

  it('has the same words for a Worker of a file key as for any other place', async () => {
    await facts('two', 'prod', [{ kind: 'worker', where_at: 'shop', machine: 'cloudflare', env: 'prod', fingerprint: 'aaaaaaaa' }])
    await refresh()
    const it = await openPage()
    expect(it.own.elsewhere.map(changeThere)).toEqual(['Keystore cannot change it. Change it in shop on Cloudflare.'])
    it.own.value = NEW
    await it.own.save()
    expect(it.own.advice).toBe('Keep the old key on OpenRouter. Still using it: the file shop on Cloudflare.')
  })

  it('Done also puts away Home’s saved card of the key; Later leaves the red one', async () => {
    await facts('devkey', 'dev', [{ ...keyFile('devkey', 'dev'), fingerprint: 'dddddddd' }])
    await facts('two', 'prod', [{ ...keyFile('two', 'prod'), fingerprint: 'dddddddd' }])
    await report('prod', 'refused', 'two', 'dddddddd')
    await refresh()
    expect(card().keyId).toBe(id)
    const later = await his()
    later.drop()
    later.done()
    expect([card().keyId, card().page!.phase]).toEqual([id, 'form'])
    const it = await his()
    laptop = good
    await it.own.save()
    expect(it.own.advice).toBe('Keep the old key on OpenRouter. Still using it: devkey in Shop.')
    expect([card().keyId, card().page!.phase]).toEqual([id, 'done'])
    it.done()
    await poll()
    await refresh()
    expect(waiting.cards).toEqual([])
  })

  it.each([
    ['cancelled', false],
    ['saved', false],
    ['cancelled', true],
  ])('an ask for a place he did not tick has an empty box, and when it is %s his own paste is back (a second ask: %s)', async (end, second) => {
    const it = await his()
    it.own.tick('dev', false)
    await forTwo({ env: 'dev' })
    if (second) await forTwo()
    await poll()
    const theirs = it.card.value!
    expect([theirs.req.env, waiting.value(theirs), it.own.value, it.dirty()]).toEqual(['DEV', '', NEW, true])
    laptop = good
    if (end === 'saved') {
      waiting.type(theirs, NEW)
      await waiting.save(theirs)
    } else await waiting.cancel(theirs)
    expect(it.back()).toBe(true)
    await nextTick()
    if (second) return expect([it.card.value!.req.env, waiting.value(it.card.value!), it.own.value]).toEqual(['PROD', NEW, ''])
    expect([it.card.value, it.own.phase, it.own.value, ticks(it), waiting.cards]).toEqual([null, 'form', NEW, ['Live'], []])
    laptop = saves
    await it.own.save()
    expect([it.own.phase, it.own.title, print('prod'), print('dev')]).toEqual(['done', end === 'saved' ? 'Saved' : 'Saved in 1 place', 'bbbbbbbb', end === 'saved' ? 'cccccccc' : 'aaaaaaaa'])
  })

  it('has nothing to come back to without a paste of his own', async () => {
    const it = await openPage()
    await forTwo({ env: 'dev' })
    await poll()
    await waiting.cancel(it.card.value!)
    expect([it.back(), it.card.value === null, it.dirty()]).toEqual([false, false, false])
  })

  it('an ask that ended his replace before it saved anything gets the paste of the failed save', async () => {
    const it = await his()
    laptop = broken
    await it.own.save()
    // The Worker says of a broken save that nobody knows, so take one that proved nothing was saved.
    expect(it.own.telling).toBe(true)
    it.own.leave()
    await sql('DELETE FROM requests')
    const next = await his()
    laptop = fails('The file is read-only, so nothing was saved.')
    await next.own.save()
    expect([next.own.phase, next.own.telling]).toEqual(['failed', false])
    await forTwo({ kind: 'replace' })
    await poll()
    await nextTick()
    expect([next.card.value, waiting.value(card()), next.own.ended, next.own.value]).toEqual([card(), NEW, null, ''])
  })

  it('an ask for another place does not stop a save of his own that is not confirmed', async () => {
    await facts('solo', 'prod', [keyFile('solo', 'prod')])
    await refresh()
    id = idOf('solo')
    const it = await his()
    laptop = broken
    await it.own.save()
    const ask = await forTwo({ key: 'solo', env: 'dev' })
    await poll()
    expect([it.card.value, it.own.phase]).toEqual([null, 'failed'])
    laptop = good
    await it.own.again('prod')
    expect([it.own.phase, (await agent(`/api/agent/requests/${ask}`, 'GET')).body.state]).toEqual(['done', 'waiting'])
  })

  it('drops the paste when the key is deleted meanwhile', async () => {
    const it = await his()
    await sql("UPDATE secrets SET deleted_at = '2026-12-01T00:00:00Z'")
    await it.own.save()
    expect([it.own.key, it.own.value, it.dirty()]).toEqual([undefined, '', false])
    const other = await openPage()
    expect(other.own.decided).toBe(false)
  })

  it('is one card with the key’s own words, and says nothing of a refusal when there was none', async () => {
    const it = await openPage()
    const mine = it.mine.value!
    expect([mine.req.key, mine.req.project, mine.req.why, mine.keyId, mine.page!.refusal]).toEqual(['two', 'Shop', '', id, null])
    expect(mine.page).toBe(it.own)
    // Home does not have it, and it does not leave by itself.
    expect([waiting.cards, waiting.leaves(mine)]).toEqual([[], false])
  })

  it('says that the provider refused the key only while it is so; the ticks and the paste stay', async () => {
    await report('prod', 'refused')
    await refresh()
    const it = await his()
    const said = () => [it.mine.value!.req.why, it.mine.value!.page!.refusal?.envs ?? null, ticks(it), it.own.value]
    expect(said()).toEqual(['OpenRouter did not accept this key.', ['prod'], ['Live'], NEW])
    const { id: card } = it.mine.value!
    await report('prod', 'works')
    await refresh(true)
    await nextTick()
    expect(said()).toEqual(['', null, ['Live'], NEW])
    // The same card: another id would draw it anew under his hands.
    expect(it.mine.value!.id).toBe(card)
    await report('dev', 'refused')
    await refresh(true)
    expect(said()).toEqual(['OpenRouter did not accept this key.', ['dev'], ['Live'], NEW])
  })

  it('has no card when the key is deleted', async () => {
    const it = await openPage()
    await sql("UPDATE secrets SET deleted_at = '2026-12-01T00:00:00Z'")
    await refresh(true)
    expect(it.mine.value).toBeNull()
  })

  it('sends nobody to the key’s page for a place that is not recorded', async () => {
    await facts('noplace', 'dev', [dotEnv()])
    await sql("DELETE FROM places WHERE secret_id = (SELECT id FROM secrets WHERE name = 'noplace')")
    await refresh()
    id = idOf('noplace')
    const it = await openPage()
    expect([it.own.phase, it.own.elsewhere, whereLine(it.own.key!.places)]).toEqual(['stuck', [], ''])
    // The sentence is Home's alone, where a refused key always has a place.
    const line = requestCard.split('\n').filter((one) => one.includes("The key's page says where that is."))
    expect(line).toEqual([expect.stringContaining('<p v-if="!alone">')])
    expect(requestCard).toContain("whereLine(facts.places) || 'No place recorded'")
  })

  it('draws the page as that one card, and a key no save reaches with the rows of the form', () => {
    expect(replacePage.match(/<RequestCard /g)).toHaveLength(1)
    expect(replacePage).not.toMatch(/<ReplaceSteps|Replace the key|grid-cols/)
    expect(requestCard).toMatch(/v-else-if="page\?\.elsewhere\.length">\s*<ElsewhereRow /)
    expect(steps).toMatch(/<template v-if="alone">\s*<ElsewhereRow /)
  })

  it('has the icons of a place it cannot change in the tick’s column', () => {
    // The tick is 18 px wide. A second icon beside the first would push the words out of line with the rows above.
    expect(steps).toMatch(/<input type="checkbox" class="size-\[18px\] shrink-0/)
    expect(elsewhereRow).toMatch(/<span class="flex w-\[18px\] shrink-0 flex-col [^>]*><component :is="kept\.icon" v-for/)
  })

  it('names the machine of a place Keystore cannot change', async () => {
    const at = 'C:\\Users\\anna\\code\\radio\\.env'
    const place = { kind: 'env_file', where_at: at, machine: 'both', env: 'dev', fingerprint: 'aaaaaaaa' }
    await agent('/api/agent/keys/facts', 'POST', { app: 'shop', key: 'two', env: 'dev', details: DETAILS, length: 20, places: [place], provider: 'openrouter' })
    await refresh()
    await forTwo({ kind: 'replace' })
    const page = (await openPage()).card.value!.page!
    expect(page.elsewhere.map(changeThere)).toEqual([`Keystore cannot change it. Change it in ${at} on the laptop and the desktop.`])
    expect(changeThere({ where_at: at, machine: 'laptop' })).toBe(`Keystore cannot change it. Change it in ${at} on the laptop.`)
    page.value = NEW
    await page.save()
    expect(page.advice).toBe(`Keep the old key on OpenRouter. Still using it: the file ${at} on the laptop and the desktop.`)
  })
})
