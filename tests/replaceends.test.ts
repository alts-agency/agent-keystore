import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { effectScope, nextTick } from 'vue'
import worker, { deliver, listing } from '../worker/index'
import { pagesProjects, secretsStore, type FetchLike } from '../worker/cloudflare'
import type { ApiSecretResult, ApiTokenMinted } from '../shared/types'
import { refresh, state } from '../src/lib/store'
import { createReplace, pace } from '../src/lib/replace'
import steps from '../src/components/ReplaceSteps.vue?raw'
import { poll } from '../src/lib/requests'
import { nothingSaved } from '../src/lib/saving'
import { createReplacePage, waiting, type Card } from '../src/lib/waiting'

// How a replace ends and what the page may claim then: the page against the real Worker and a fake laptop.
// It says the old key may go, or that a place kept it, only on proof.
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
const LONG = "'2000-01-01T00:00:00.000Z'"
const DELETE_OLD = /delete the old key/
const desktopFile = (envName: string) => `C:\\Users\\anna\\keys\\${envName}\\benkey.local`

const calls: { url: string; body: string }[] = []
const replies: string[] = []
const items = new Map<string, { state: string; error: string | null }>()
type Laptop = (id: string) => Promise<{ status: number; body: unknown } | null>
let laptop: Laptop
/** What the network does to one call of the page: `go` sends it on. */
let net: ((url: string, go: () => Promise<Response>) => Promise<Response>) | null

let token = ''
async function door(path: string, method: string, body?: unknown, headers: Record<string, string> = HEADERS) {
  const response = await worker.fetch(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
  return { status: response.status, body: (await response.json()) as any }
}
async function agent(path: string, method: string, body?: unknown) {
  if (!token) token = ((await door('/api/tokens', 'POST', { name: 'laptop' })).body as ApiTokenMinted).token
  return door(path, method, body, { authorization: 'Bearer ' + token, 'content-type': 'application/json' })
}

const OK = { status: 200, body: { ok: true } }
const saves = (tested = 'works'): Laptop => async (id) => {
  await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking', 'Storing'] })
  const got = (await agent(`/api/agent/requests/${id}`, 'GET')).body
  const places = [{ kind: 'file', where_at: desktopFile(got.env), machine: 'desktop', env: got.env, fingerprint: 'bbbbbbbb' }]
  await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'saved', result: { length: NEW.length, fingerprint: 'bbbbbbbb', tested }, places })
  items.set(id, { state: 'saved', error: null })
  return OK
}
const fails = (error: string): Laptop => async (id) => {
  await agent(`/api/agent/requests/${id}/progress`, 'POST', { done: 1, steps: ['Checking'] })
  await agent(`/api/agent/requests/${id}/result`, 'POST', { state: 'failed', error })
  items.set(id, { state: 'failed', error })
  return OK
}
// console.py's and keyfiles.py's own sentences.
const UNCONFIRMED = 'The desktop did not confirm the save. Save it again to be sure.'
const off: Laptop = async () => ({ status: 503, body: { ok: false, error: 'The desktop is off or cannot be reached. Turn it on, then save again. What you pasted is still here.' } })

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
  laptop = saves()
  state.data = null
  state.keys = []
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input)
    const body = typeof init.body === 'string' ? init.body : ''
    calls.push({ url, body })
    if (url.startsWith(LAPTOP)) {
      if (url.endsWith('/console/save')) {
        const answer = await laptop((JSON.parse(body) as { request_id: string }).request_id)
        if (!answer) throw new TypeError('Failed to fetch')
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
  waiting.reset()
  await poll()
  await refresh()
})
afterEach(() => {
  vi.unstubAllGlobals()
  const all = [...calls.filter((c) => !c.url.endsWith('/save')).map((c) => c.body), ...calls.map((c) => c.url), ...replies, ...toasts].join('\n')
  expect(all).not.toContain(NEW)
})

const sql = (text: string) => env.DB.prepare(text).run()
async function cloudKey(envs = ['prod', 'uat'], appId = 'app_shop_api') {
  const made = await door('/api/secrets', 'POST', { appId, name: 'TEST_KEY', envs, value: OLD, provider: 'openAI', details: DETAILS })
  await refresh()
  return (made.body as ApiSecretResult).secret.id
}
const facts = (envName: string) =>
  agent('/api/agent/keys/facts', 'POST', {
    app: 'ben-local', key: 'benkey', env: envName, details: DETAILS, length: 20, provider: 'OpenAI',
    places: [{ kind: 'file', where_at: desktopFile(envName), machine: 'desktop', env: envName, fingerprint: 'aaaaaaaa' }],
  })
async function fileKey(envs = ['prod', 'dev']) {
  for (const one of envs) await facts(one)
  await refresh()
  return state.keys.find((k) => k.key === 'benkey')!.id
}
/** His own replace on the key's replace page, as it opens. */
async function open(id: string) {
  const page = effectScope().run(() => createReplacePage(id))!.own
  await page.load()
  return page
}
/** With the new key pasted. */
async function pasted(id: string) {
  const page = await open(id)
  page.value = NEW
  return page
}
/** A replace of his own is open before the page is, as a save that failed leaves one. */
async function begun(id: string) {
  expect((await door(`/api/keys/${id}/replace`, 'POST', {})).status).toBeLessThan(300)
  return pasted(id)
}
const asks = async (over: Record<string, unknown>) => {
  const made = await agent('/api/agent/requests', 'POST', {
    app: 'shop-api', why: 'Ben needs it.', details: DETAILS, env: 'prod', where: 'cloudflare', provider: 'openrouter',
    asked_by: { machine: 'desktop', agent: 'Claude', session: 's1' }, ...over,
  })
  expect(made.status).toBe(201)
  await poll()
  return made.body.id as string
}
const askReplace = (over: Record<string, unknown> = {}) => asks({ kind: 'replace', key: 'TEST_KEY', ...over })
const card = (): Card => {
  expect(waiting.cards).toHaveLength(1)
  return waiting.cards[0]!
}
const refuseUat = () => env.DB.exec("CREATE TRIGGER refuse BEFORE UPDATE ON mock_store WHEN old.name LIKE '%UAT' BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
const allow = () => env.DB.exec('DROP TRIGGER refuse')
const of = (page: Awaited<ReturnType<typeof open>>, envName: string) => page.places.find((p) => p.env === envName)!

describe('"delete the old key" only when nothing needs it', () => {
  it('not when the provider refused the new key', async () => {
    const page = await pasted(await fileKey())
    laptop = saves('refused')
    await page.save()
    expect(page.places.map((p) => p.tested)).toEqual(['refused', 'refused'])
    expect(page.advice).not.toMatch(DELETE_OLD)
  })

  it('not while a place added after the ask still has the old key', async () => {
    const page = await pasted(await fileKey(['prod']))
    await facts('dev')
    await page.save()
    expect(page.phase).toBe('done')
    expect(page.group!.places.map((p) => p.env).sort()).toEqual(['dev', 'prod'])
    expect(page.advice).not.toMatch(DELETE_OLD)
  })

  it('not for a Pages project, which uses the old key until its next deployment', async () => {
    await sql("UPDATE apps SET kind = 'pages' WHERE id = 'app_shop_web'")
    const page = await pasted(await cloudKey(['prod'], 'app_shop_web'))
    await page.save()
    expect(page.phase).toBe('done')
    expect(page.advice).toMatch(/deploy/)
  })

  it('a failed place, a second try that fails, and a half-finished group after a reload with it unticked', async () => {
    const id = await cloudKey()
    const page = await pasted(id)
    await refuseUat()
    await page.save()
    expect(page.advice).not.toMatch(DELETE_OLD)
    await page.again('uat')
    await allow()
    expect(page.phase).toBe('failed')
    expect(page.advice).not.toMatch(DELETE_OLD)
    const again = await open(id)
    expect(again.phase).toBe('form')
    expect(again.places.map((p) => p.status)).toEqual(['saved', 'failed'])
  })
})

describe('"Kept the old key" only when it did', () => {
  it('not when Cloudflare took the value and the step after it failed', async () => {
    const page = await pasted(await cloudKey(['prod']))
    await env.DB.exec("CREATE TRIGGER refuse BEFORE UPDATE ON mock_bindings BEGIN SELECT RAISE(ABORT, 'Cloudflare answered 500'); END;")
    const before = state.data!.secrets[0]!.fingerprint
    await page.save()
    await allow()
    // The Worker's own record says the new value is in force.
    expect(state.data!.secrets[0]!.fingerprint).not.toBe(before)
    expect(page.places[0]!.status).toBe('failed')
    expect(page.places[0]!.unsure).toBe(true)
  })

  it('not when a try after an unconfirmed one never reached the desktop', async () => {
    const page = await pasted(await fileKey(['prod']))
    laptop = fails(UNCONFIRMED)
    await page.save()
    expect(page.places[0]!.unsure).toBe(true)
    laptop = off
    await page.again('prod')
    expect(page.places[0]!.status).toBe('failed')
    expect(page.places[0]!.unsure).toBe(true)
  })

  it.each([
    ['the laptop broke off while it was sending', 'The save did not finish (OSError). Save again.'],
    ['the Worker gave up on a save that never reported', 'the save did not finish'],
  ])('not when %s', async (_, error) => {
    const page = await pasted(await fileKey(['prod']))
    laptop = fails(error)
    await page.save()
    expect(page.places[0]!.status).toBe('failed')
    expect(page.places[0]!.unsure).toBe(true)
  })

  it('not while a Cloudflare save runs whose answer was lost on the way', async () => {
    const page = await pasted(await cloudKey())
    net = async (url, go) => {
      const row = await env.DB.prepare("SELECT id FROM requests WHERE env = 'prod'").first<{ id: string }>()
      if (!url.endsWith(`/${row?.id}/save`)) return go()
      await sql(`UPDATE requests SET state = 'saving', updated_at = '${new Date().toISOString()}' WHERE env = 'prod'`)
      throw new TypeError('Failed to fetch')
    }
    await page.save()
    expect(of(page, 'uat').status).toBe('saved')
    expect([of(page, 'prod').status, of(page, 'prod').unsure]).not.toEqual(['failed', false])
  })
})

describe('how an ask ended', () => {
  it('a card whose group was saved elsewhere does not say that nothing was saved', async () => {
    await cloudKey()
    await askReplace()
    expect(card().page!.phase).toBe('form')
    // The other tab saved it and pressed Done, between two polls of this one.
    await sql("UPDATE requests SET state = 'saved', dismissed_at = '2026-12-23T00:00:00Z'")
    await poll()
    expect(waiting.cards[0]?.page?.ended ?? '').not.toMatch(/Nothing was saved/)
  })

  it('an ending names the place that took the new key', async () => {
    const page = await pasted(await cloudKey())
    let n = 0
    net = async (url, go) => {
      if (url.endsWith('/save') && n++ === 1) await sql(`UPDATE requests SET expires_at = ${LONG}`)
      return go()
    }
    await page.save()
    expect(page.places.map((p) => p.status)).toEqual(['saved', 'failed'])
    expect(page.phase).toBe('ended')
    expect(page.ended).toMatch(/Live/)
  })

  it('a failed place can still be saved after a reload past the hour', async () => {
    const id = await cloudKey()
    const first = await pasted(id)
    await refuseUat()
    await first.save()
    await allow()
    await sql(`UPDATE requests SET expires_at = ${LONG}`)
    const again = await open(id)
    expect(again.phase).toBe('form')
    again.value = NEW
    await again.save()
    expect(again.phase).toBe('done')
  })

  it('the hour ending while the only place saves does not end the save', async () => {
    const page = await pasted(await cloudKey(['prod']))
    net = async (url, go) => {
      const answer = await go()
      if (url.endsWith('/save')) await sql(`UPDATE requests SET expires_at = ${LONG}`)
      return answer
    }
    await page.save()
    expect(page.phase).toBe('done')
  })
})

describe('a list that comes late', () => {
  /** Reads the list now and hands it over only when the returned function is called. */
  async function lateList() {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    let read = () => {}
    const wasRead = new Promise<void>((resolve) => (read = resolve))
    let held = false
    net = async (url, go) => {
      if (url !== '/api/requests' || held) return go()
      held = true
      const response = await go()
      read()
      await gate
      return response
    }
    const done = poll()
    await wasRead
    return async () => {
      release()
      await done
    }
  }

  it('does not end a replace that has just started, nor drop its paste', async () => {
    const id = await cloudKey()
    const arrives = await lateList()
    const page = await begun(id)
    expect(page.group).not.toBeNull()
    await arrives()
    await poll()
    expect(page.ended).toBeNull()
    expect(page.value).toBe(NEW)
  })

  it('does not take away a new card’s paste', async () => {
    const arrives = await lateList()
    await asks({ key: 'NEW_KEY' })
    waiting.type(card(), NEW)
    await arrives()
    await poll()
    expect(waiting.value(card())).toBe(NEW)
  })

  it('a list that fails keeps the card and its paste', async () => {
    await asks({ key: 'NEW_KEY' })
    waiting.type(card(), NEW)
    net = async () => {
      throw new TypeError('Failed to fetch')
    }
    await poll()
    await poll()
    expect(waiting.value(card())).toBe(NEW)
  })
})

describe('the value', () => {
  it('is dropped by Dismiss on a failed replace', async () => {
    await cloudKey()
    await askReplace()
    const page = card().page!
    page.value = NEW
    await refuseUat()
    await page.save()
    await allow()
    expect(page.phase).toBe('failed')
    await waiting.dismiss(card())
    expect(page.value).toBe('')
  })

  it('a page left during a save sends it to no further place', async () => {
    const page = await pasted(await cloudKey())
    let left = false
    net = async (url, go) => {
      if (url.endsWith('/save') && !left) {
        left = true
        await page.leave()
      }
      return go()
    }
    await page.save()
    expect(calls.filter((c) => c.url.endsWith('/save'))).toHaveLength(1)
    expect(page.value).toBe('')
    expect(page.phase).toBe('form')
  })

  it('one card’s save never carries another card’s value', async () => {
    await cloudKey()
    await askReplace()
    await asks({ key: 'NEW_KEY' })
    const replace = waiting.cards.find((c) => c.page)!
    const fresh = waiting.cards.find((c) => !c.page)!
    waiting.type(replace, 'sk-for-the-replace')
    waiting.type(fresh, NEW)
    await waiting.save(fresh)
    const sent = calls.filter((c) => c.url.endsWith('/save'))
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toContain(NEW)
    expect(waiting.value(replace)).toBe('sk-for-the-replace')
    expect(waiting.value(fresh)).toBe('')
  })
})

describe('two tabs, and a newer ask', () => {
  it('leaving one tab untouched does not end the replace he types into in the other', async () => {
    const id = await cloudKey()
    const typing = await begun(id)
    const other = await open(id)
    await other.leave()
    await poll()
    expect(typing.ended).toBeNull()
    expect(typing.value).toBe(NEW)
  })

  it('a newer ask during a save stops the rest, and the old page never says delete', async () => {
    const page = await pasted(await cloudKey())
    let n = 0
    net = async (url, go) => {
      if (url.endsWith('/save') && n++ === 1) {
        await agent('/api/agent/requests', 'POST', { kind: 'replace', app: 'shop-api', key: 'TEST_KEY', why: 'Again.' })
      }
      return go()
    }
    await page.save()
    expect(page.phase).toBe('ended')
    expect(page.ended).toMatch(/newer ask/)
    expect(page.value).toBe('')
  })

  it('a newer ask for the same key leaves one box, and paste lands in it', async () => {
    await cloudKey()
    await askReplace()
    await askReplace({ why: 'Second.' })
    expect(waiting.cards.map((c) => c.page!.phase)).toEqual(['ended', 'form'])
    expect(waiting.needing.value).toBe(1)
    expect(waiting.paste(NEW)).toBe(true)
    expect(waiting.cards[1]!.page!.value).toBe(NEW)
  })
})

describe('the words', () => {
  it('a new key’s failure is a sentence, as a replace’s is', async () => {
    await asks({ key: 'NEW_KEY' })
    waiting.type(card(), NEW)
    net = async (url, go) => {
      if (url.endsWith('/save')) throw new TypeError('Failed to fetch')
      return go()
    }
    expect(await waiting.save(card())).toMatch(/^[A-Z].*\.$/)
    expect(waiting.value(card())).toBe(NEW)
  })

  it('a save our side never finished is not put in Cloudflare’s mouth', async () => {
    await asks({ key: 'NEW_KEY' })
    await sql(`UPDATE requests SET state = 'saving', updated_at = ${LONG}`)
    await poll()
    expect(waiting.phase(card())).toBe('failed')
    expect(waiting.fault(card())).not.toMatch(/Cloudflare said/)
  })
})

describe('the sentences, and what the save route answers', () => {
  const save = (id: string) => door(`/api/requests/${id}/save`, 'POST', { values: { TEST_KEY: NEW } })
  const rowOf = async (envName: string) => (await env.DB.prepare('SELECT id FROM requests WHERE env = ?').bind(envName).first<{ id: string }>())!.id

  it('says kept when Cloudflare refused the value, and not when it took it or never answered', async () => {
    await cloudKey()
    await askReplace({ envs: ['prod', 'uat'] })
    await refuseUat()
    expect((await save(await rowOf('uat'))).body).toMatchObject({ ok: false, kept: true })
    await env.DB.exec("CREATE TRIGGER late BEFORE UPDATE ON mock_bindings BEGIN SELECT RAISE(ABORT, 'Cloudflare answered 500'); END;")
    const taken = (await save(await rowOf('prod'))).body
    expect(taken.ok).toBe(false)
    expect(taken.kept).toBeUndefined()
    await allow()
    await env.DB.exec('DROP TRIGGER late')
  })

  it('gives the refusal, and Pages, in the agreed words', async () => {
    const page = await pasted(await fileKey())
    laptop = saves('refused')
    await page.save()
    expect(page.title).toBe('Saved, but OpenAI refused it')
    expect(page.advice).toBe('Keep the old key on OpenAI. OpenAI refused the new one. Check that you copied the whole key.')
    await sql("UPDATE apps SET kind = 'pages' WHERE id = 'app_shop_web'")
    const pages = await pasted(await cloudKey(['prod'], 'app_shop_web'))
    await pages.save()
    expect(pages.advice).toBe("Delete the old key on OpenAI after the project's next deployment. Until then the project still uses it.")
  })

  it('keeps a cancelled card that has a saved place until Done, and names the place', async () => {
    await cloudKey()
    await askReplace({ envs: ['prod', 'uat'] })
    const page = card().page!
    page.value = NEW
    await refuseUat()
    await page.save()
    await allow()
    await page.cancel()
    expect(page.ended).toBe('Cancelled. Live took the new key, and Claude knows.')
    expect(waiting.leaves(card())).toBe(false)
  })

  it('says an ask ended somewhere else when its rows are gone', async () => {
    await cloudKey()
    await askReplace()
    const page = card().page!
    await sql('DELETE FROM requests')
    await poll()
    expect(page.ended).toBe('This ask ended somewhere else. Look at the key to see where it stands.')
    expect(waiting.leaves(card())).toBe(false)
  })

  it('a card whose rows were never read leaves when its group is put away in another tab', async () => {
    const id = await cloudKey()
    await askReplace()
    const { req } = card()
    waiting.reset()
    // The list always brings the rows with the group, so the card is made by hand.
    waiting.cards.push({ id: req.group_id!, req, page: effectScope().run(() => createReplace(id, req.group_id))! })
    expect(card().page!.phase).toBe('unread')
    await sql('DELETE FROM requests')
    await poll()
    await nextTick()
    expect(waiting.cards).toEqual([])
  })

  it('an agent’s replace card keeps Cancel, and Save with the number of places', async () => {
    await cloudKey()
    await askReplace({ envs: ['prod'] })
    const page = card().page!
    expect([page.fix, page.phase, page.places.filter((p) => p.ticked).length]).toEqual([false, 'form', 1])
    expect(steps).toContain("page.fix ? emit('leave') : page.cancel()\">{{ page.fix ? 'Later' : 'Cancel' }}</Button>")
    expect(steps).toContain("Save to {{ ticked }} {{ ticked === 1 ? 'place' : 'places' }}")
  })

  it('names the place that refused the key when another one took it, on an agent’s card', async () => {
    await fileKey()
    await askReplace({ app: 'ben-local', key: 'benkey', where: 'file' })
    const page = card().page!
    page.value = NEW
    laptop = async (id) => ((await agent(`/api/agent/requests/${id}`, 'GET')).body.env === 'prod' ? saves('refused') : fails(UNCONFIRMED))(id)
    await page.save()
    laptop = saves()
    await page.again('dev')
    expect(page.title).toBe('Saved, but OpenAI refused the key in Live')
    expect(page.advice).toBe('Keep the old key on OpenAI. OpenAI refused the key in Live. Replace it there again.')
  })
})

describe('leaving out a place that failed', () => {
  it('unticked after a reload, it keeps the current key and the replace ends', async () => {
    const id = await cloudKey()
    const first = await pasted(id)
    await env.DB.exec("CREATE TRIGGER refuse BEFORE UPDATE ON mock_store BEGIN SELECT RAISE(ABORT, 'This Worker does not exist'); END;")
    await first.save()
    await allow()
    const again = await open(id)
    again.tick('uat', false)
    again.value = NEW
    await again.save()
    expect(of(again, 'prod').status).toBe('saved')
    expect(again.phase).toBe('done')
    expect(again.value).toBe('')
  })
})

describe('another project holds a copy', () => {
  it('does not say delete while a copy made in Keystore still has the old key', async () => {
    const id = await cloudKey(['prod'])
    expect((await door(`/api/secrets/${id}/clone`, 'POST', { appId: 'app_frontdesk' })).status).toBe(201)
    await refresh()
    const [one, two] = state.data!.secrets
    expect(one!.fingerprint).toBe(two!.fingerprint)
    const page = await pasted(id)
    await page.save()
    expect(page.phase).toBe('done')
    expect(page.advice).not.toMatch(DELETE_OLD)
  })
})

describe('what the Worker calls kept', () => {
  const place = { prod: { secretId: 's1', secretName: 'shop-api__TEST_KEY__prod' } }
  const app = { worker: 'shop-api', name: 'Shop API', slug: 'shop-api' }
  const good = (result: unknown) => Response.json({ success: true, result })
  const bad = (status: number) => () => Response.json({ success: false, errors: [{ code: 1, message: 'no' }] }, { status })
  const lost = (): Response => {
    throw new TypeError('lost')
  }
  const cut = () => new Response('{"succ', { status: 200 })
  const bindings = { bindings: [{ name: 'TEST_KEY', type: 'secrets_store_secret' }] }
  const vars = { deployment_configs: { production: { env_vars: { TEST_KEY: { type: 'secret_text' } } } } }
  /** Call number `at` goes wrong. A Worker: 0 the value, 1 read the bindings, 2 bind, 3 list. Pages: 0 the value, 1 list. */
  async function keptAt(at: number, wrong: () => Response, kind: 'worker' | 'pages', bound = true) {
    let n = 0
    const cloudflare: FetchLike = async () => (n++ === at ? wrong() : good(kind === 'pages' ? vars : bindings))
    const store =
      kind === 'pages'
        ? pagesProjects({ accountId: 'a', token: 't' }, 'production', cloudflare)
        : secretsStore({ accountId: 'a', token: 't', storeId: 's' }, cloudflare)
    const out = await deliver(store, { ...app, kind }, 'TEST_KEY', NEW, ['prod'], kind === 'pages' ? {} : place, { bound: bound ? ['prod'] : [] })
    expect(out.results[0]!.ok).toBe(false)
    return out.kept.length > 0
  }

  it.each([
    ['refused', bad(403), true],
    ['broken', bad(500), false],
    ['lost', lost, false],
  ])('is right at each step: %s', async (_, wrong, atValue) => {
    expect(await keptAt(0, wrong, 'worker')).toBe(atValue)
    expect(await keptAt(0, wrong, 'pages')).toBe(atValue)
    for (const step of [1, 2, 3]) expect(await keptAt(step, wrong, 'worker')).toBe(false)
    expect(await keptAt(1, wrong, 'pages')).toBe(false)
  })

  it.each(['worker', 'pages'] as const)('not when Cloudflare said 200 and the answer broke off (%s)', async (kind) => {
    expect(await keptAt(0, cut, kind)).toBe(false)
  })

  it('not when the store took it for a Worker whose binding is not on record', async () => {
    expect(await keptAt(1, bad(403), 'worker', false)).toBe(false)
  })
})

describe('a doubt', () => {
  it('stays when the place is left out: it does not "keep the current key"', async () => {
    const page = await pasted(await fileKey())
    laptop = fails(UNCONFIRMED)
    await page.save()
    // `dev` is left out through the Worker's choice, so that N1 plays no part.
    await sql("UPDATE requests SET state = 'cancelled', ticked = 0, error = NULL WHERE env = 'dev'")
    page.leave()
    page.tick('dev', false)
    page.value = NEW
    laptop = saves()
    await page.save()
    expect(of(page, 'prod').status).toBe('saved')
    expect([of(page, 'dev').status, of(page, 'dev').unsure]).not.toEqual(['kept', false])
  })

  it('known only from the row is still named when a newer ask ends it', async () => {
    const id = await fileKey(['prod'])
    const first = await pasted(id)
    laptop = fails(UNCONFIRMED)
    await first.save()
    const again = await open(id)
    expect(again.places[0]!.unsure).toBe(true)
    await agent('/api/agent/requests', 'POST', { kind: 'replace', app: 'ben-local', key: 'benkey', why: 'Again.' })
    await poll()
    again.sync()
    expect(again.ended).toMatch(/newer ask/)
    expect(again.ended).toMatch(/Live: not confirmed/)
  })

  it('another tab’s unconfirmed try is not covered by this tab’s refused one', async () => {
    const page = await pasted(await fileKey())
    const prod = async () => (await env.DB.prepare("SELECT id FROM requests WHERE env = 'prod'").first<{ id: string }>())!.id
    laptop = async (id) => (id === (await prod()) ? saves()(id) : off(id))
    await page.save()
    expect([of(page, 'dev').status, of(page, 'dev').unsure]).toEqual(['failed', false])
    await sql(`UPDATE requests SET state = 'failed', error = '${UNCONFIRMED}' WHERE env = 'dev'`)
    await poll()
    page.sync()
    expect(of(page, 'dev').unsure).toBe(true)
  })

  it('goes with a confirmed save', async () => {
    const page = await pasted(await fileKey(['prod']))
    laptop = fails(UNCONFIRMED)
    await page.save()
    laptop = off
    await page.again('prod')
    expect(page.places[0]!.unsure).toBe(true)
    laptop = saves()
    await page.again('prod')
    expect([page.phase, page.places[0]!.unsure]).toEqual(['done', false])
    expect(page.advice).toMatch(DELETE_OLD)
  })
})

describe('the laptop’s sentences', () => {
  it.each([
    ['The key file on the desktop is read-only, so nothing was saved: clear Read-only in its properties, then save again.', true],
    ['The key file on the desktop is open in another program, so nothing was saved: close it there, then save again.', true],
    ['That request has ended, so nothing was saved.', true],
    ['The save did not finish (ValueError), so nothing was saved. Save again.', true],
    ['The save did not finish (ValueError). Save again.', false],
    [UNCONFIRMED, false],
    ['the save did not finish', false],
    ['something failed on our side', false],
  ])('%s', (sentence, nothing) => expect(nothingSaved(sentence)).toBe(nothing))

  it('a save the laptop never began, as another still runs, is no doubt', () => {
    expect(nothingSaved('that key is still being saved there: try again in a few minutes')).toBe(true)
  })
})

describe('the list, and leaving', () => {
  it('the list goes on after ones that never come or fail', async () => {
    let first = true
    net = async (url, go) => {
      if (url !== '/api/requests' || !first) return go()
      first = false
      return new Promise<Response>(() => {})
    }
    void poll()
    await poll()
    net = async () => {
      throw new TypeError('Failed to fetch')
    }
    await poll()
    net = null
    await asks({ key: 'NEW_KEY' })
    expect(waiting.cards).toHaveLength(1)
  })

  it('coming back finds the form, and an agent’s ask then takes over', async () => {
    const id = await cloudKey()
    const first = await begun(id)
    first.leave()
    const back = await open(id)
    expect([back.phase, back.value, back.places.every((p) => p.ticked)]).toEqual(['form', '', true])
    expect(waiting.cards).toHaveLength(0)
    await askReplace()
    back.sync()
    // Nothing was saved, so there is nothing to say: the ask's card takes the page.
    expect([back.phase, back.ended]).toEqual(['form', null])
    expect(card().page!.phase).toBe('form')
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM pushes WHERE action = 'ask'").first<{ n: number }>())!.n).toBe(0)
  })
})

describe('another key with the old value', () => {
  const other = async (value = OLD) => {
    const made = await door('/api/secrets', 'POST', { appId: 'app_frontdesk', name: 'COPY_KEY', envs: ['prod'], value, provider: 'openAI', details: DETAILS })
    expect(made.status).toBe(201)
    await refresh()
  }

  it('is named by key and project, and the title does not say all', async () => {
    const id = await cloudKey(['prod'])
    await other()
    const page = await pasted(id)
    await page.save()
    expect(page.title).toBe('Saved in 1 place')
    expect(page.advice).toBe('Keep the old key on OpenAI. Still using it: COPY_KEY in Frontdesk.')
  })

  it('is named when it is a key file of the same project', async () => {
    const id = await cloudKey(['prod'])
    const fp = state.data!.secrets[0]!.fingerprint
    const made = await agent('/api/agent/keys/facts', 'POST', {
      app: 'shop-api', key: 'filecopy', env: 'dev', details: DETAILS, length: OLD.length, provider: 'OpenAI',
      places: [{ kind: 'file', where_at: 'C:\\Users\\anna\\keys\\dev\\filecopy.local', machine: 'desktop', env: 'dev', fingerprint: fp }],
    })
    expect(made.status).toBeLessThan(300)
    await refresh()
    const page = await pasted(id)
    await page.save()
    expect(page.advice).toMatch(/Still using it: filecopy in /)
  })

  it('is not named once it holds the new value', async () => {
    const id = await cloudKey(['prod'])
    await other(NEW)
    const page = await pasted(id)
    await page.save()
    expect(page.advice).toMatch(DELETE_OLD)
  })

  it('is named after a reload with one place saved', async () => {
    const id = await cloudKey()
    await other()
    const first = await pasted(id)
    await refuseUat()
    await first.save()
    await allow()
    const again = await open(id)
    again.value = NEW
    await again.save()
    expect(again.advice).toMatch(/Still using it: COPY_KEY in /)
  })

  it('cannot be ruled out after a reload where the old value is known nowhere', async () => {
    const id = await cloudKey(['prod'])
    const first = await pasted(id)
    await env.DB.exec("CREATE TRIGGER refuse BEFORE UPDATE ON mock_bindings BEGIN SELECT RAISE(ABORT, 'Cloudflare answered 500'); END;")
    await first.save()
    await allow()
    state.data = null
    state.keys = []
    await refresh()
    const again = await open(id)
    again.value = NEW
    await again.save()
    expect(again.phase).toBe('done')
    expect(again.advice).toBe('Keep the old key on OpenAI. Keystore cannot tell whether another key still uses it.')
  })
})
