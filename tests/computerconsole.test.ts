import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeskRequest, RequestState } from '../src/lib/request-types'

// The console of a computer's own Keystore and the ordinary one, each beside a stand-in for its server: what it calls, and what
// it says. The value is made up.
const toasts = vi.hoisted(() => [] as string[])
vi.mock('vue-sonner', () => {
  const say = (text: unknown) => void toasts.push(String(text))
  return { toast: Object.assign(say, { success: say, error: say }) }
})

const DOOR = 'http://127.0.0.1:47802'
const VALUE = 'madeup-value-0123456789'
const NO_ANSWER = 'Keystore did not answer. Start it again with npm start, then save again. What you pasted is still here.'

const calls: { method: string; url: string; body: string }[] = []
let row: DeskRequest
/** What a save is answered, on a computer and at the laptop's door alike; it may move the row first. */
let answer: () => Response | Promise<Response>
let boot: () => Response

const ask = (): DeskRequest => ({
  id: 'abc', key: 'resend', project: 'Newsletter', why: 'To send the newsletter.', kind: 'new', group_id: null, ticked: true, superseded: false, env: 'PROD',
  provider: 'resend', provider_page: null, steps: [], where: 'file', paid: false, cost: null, asked_by: { machine: '', agent: 'Claude', session: '' },
  asked_at: Date.now() / 1000, expires_at: Date.now() / 1000 + 900, fields: [{ name: 'resend', label: 'Key', secret: true }], state: 'waiting', progress: null, result: null, error: null,
})
const becomes = (state: RequestState, over: Partial<DeskRequest> = {}) => void (row = { ...row, state, ...over })
const saved = () => becomes('saved', { result: { length: VALUE.length, fingerprint: 'cccccccc', tested: 'no test' } })

const load = () =>
  Promise.all([
    import('../src/lib/laptop'), import('../src/lib/requests'), import('../src/lib/saving'), import('../src/lib/store'), import('../src/lib/waiting'), import('../src/lib/keypage'),
  ])
// The first load makes every module ready, which takes many seconds on a busy machine: here it is in no check's time.
await load()

/** The console as its build makes it, freshly loaded. */
async function open(computer: boolean) {
  vi.resetModules()
  if (computer) vi.stubEnv('VITE_COMPUTER', '1')
  const [laptop, requests, saving, store, { waiting }, keypage] = await load()
  saving.pace.tick = 0
  saving.pace.tries = 3
  return { laptop, requests, store, waiting, keypage }
}
/** With the ask's card on Home and a key pasted into it. */
async function pasted(computer: boolean) {
  const console = await open(computer)
  await console.requests.poll()
  const card = console.waiting.cards[0]!
  console.waiting.type(card, VALUE)
  const says = () => [console.waiting.phase(card), console.waiting.fault(card), console.waiting.value(card)]
  return { ...console, card, says }
}

// The first load of the console takes many times as long as the next ones, and on a busy machine longer than a check may.
beforeAll(async () => void (await open(false)), 120_000)

beforeEach(() => {
  calls.length = toasts.length = 0
  row = ask()
  answer = () => (saved(), Response.json({ ok: true }))
  boot = () => Response.json({ apps: [], secrets: [], tokens: [], activity: [] })
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ method: init.method ?? 'GET', url, body: typeof init.body === 'string' ? init.body : '' })
    if (url.endsWith('/save')) return answer()
    if (url.startsWith(DOOR)) return Response.json({})
    if (url === '/api/requests') return Response.json({ now: Math.floor(Date.now() / 1000), requests: [row], groups: [] })
    if (url === '/api/bootstrap') return boot()
    return Response.json({ keys: [], apps: [] })
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  expect([...calls.filter((c) => !c.url.endsWith('/save')).map((c) => c.body), ...calls.map((c) => c.url), ...toasts].join('\n')).not.toContain(VALUE)
})

describe('what the console calls', () => {
  async function used(computer: boolean) {
    const it = await open(computer)
    vi.useFakeTimers()
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval, location: { pathname: '/', hash: '' } }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
    it.requests.startRequests()
    await it.store.refresh()
    await vi.advanceTimersByTimeAsync(11_000)
    document.dispatchEvent(new Event('visibilitychange'))
    const card = it.waiting.cards[0]!
    it.waiting.type(card, VALUE)
    const save = it.waiting.save(card)
    await vi.advanceTimersByTimeAsync(5_000)
    await save
    expect(it.waiting.phase(card)).toBe('saved')
    vi.clearAllTimers()
    return [...new Set(calls.map((c) => c.url))].sort()
  }

  it("is its own address alone on a computer's own Keystore", async () => {
    expect(await used(true)).toEqual(['/api/apps', '/api/bootstrap', '/api/keys', '/api/requests', '/api/requests/abc/save'])
  })

  it('is the laptop too in the ordinary build', async () => {
    expect((await used(false)).filter((url) => !url.startsWith('/api/'))).toEqual([`${DOOR}/console/alive`, `${DOOR}/console/progress/abc`, `${DOOR}/console/save`])
  })

  it('is nothing for a delete by the laptop, on a computer', async () => {
    const { laptop } = await open(true)
    await laptop.deleteFiles('del_1', true)
    expect(calls).toEqual([])
  })
})

describe("saveFile on a computer's own Keystore", () => {
  it('sends the value once, in the body alone', async () => {
    const { laptop } = await open(true)
    expect(await laptop.saveFile('abc', VALUE)).toBeNull()
    expect(calls).toEqual([{ method: 'POST', url: '/api/requests/abc/save', body: JSON.stringify({ value: VALUE }) }])
  })

  it.each<[string, () => Response | Promise<Response>, string]>([
    ['an error', () => Response.json({ ok: false, error: 'x' }), 'x'],
    ['an error with its status', () => Response.json({ error: 'x' }, { status: 400 }), 'x'],
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch')), NO_ANSWER],
    ['an answer that breaks off', () => new Response('{"ok":tr'), 'Keystore did not confirm the save.'],
  ])('says what came back: %s', async (_, given, said) => {
    const { laptop } = await open(true)
    answer = given
    expect(await laptop.saveFile('abc', VALUE)).toBe(said)
  })
})

describe('a save that ends while the row says saving', () => {
  const ends: [string, () => Response | Promise<Response>, string][] = [
    ['an error', () => (becomes('saving'), Response.json({ ok: false, error: 'x' })), 'X.'],
    ['no answer', () => (becomes('saving'), Promise.reject(new TypeError('Failed to fetch'))), NO_ANSWER],
  ]

  it.each(ends)('keeps the box, the paste and the sentence on a computer: %s', async (_, given, sentence) => {
    answer = given
    const { requests, says, waiting, card } = await pasted(true)
    await requests.actions.save(card.req)
    expect(says()).toEqual(['failed', sentence, VALUE])
    await requests.poll()
    expect(says()).toEqual(['failed', sentence, VALUE])
    answer = () => (saved(), Response.json({ ok: true }))
    await requests.actions.save(card.req)
    expect(says()).toEqual(['saved', null, ''])
    expect([waiting.words(card), waiting.leaves(card)]).toEqual(['Saved. Not tested.', true])
  })

  it.each(ends)('follows the row in the ordinary build: %s', async (_, given) => {
    answer = given
    const { requests, says, card } = await pasted(false)
    await requests.actions.save(card.req)
    await requests.poll()
    expect(says()[0]).toBe('saving')
  })

  it.each<[boolean, string]>([
    [true, 'Keystore did not confirm the save. Save it again to be sure.'],
    [false, 'The desktop did not confirm the save. Save it again to be sure.'],
  ])('is not confirmed when the row never says saved (computer: %s)', async (computer, sentence) => {
    answer = () => (becomes('saving'), Response.json({ ok: true }))
    const { requests, says, card } = await pasted(computer)
    await requests.actions.save(card.req)
    expect(says()).toEqual(['failed', sentence, VALUE])
  })
})

describe('what the console says', () => {
  it.each<[boolean, string]>([
    [true, 'Keystore did not load. Start it again with npm start, then refresh the page.'],
    [false, 'Keystore did not load. Refresh the page. If that does not help, tell your agent.'],
  ])('when it does not load (computer: %s)', async (computer, sentence) => {
    const { store } = await open(computer)
    boot = () => Response.json({ error: 'the list is away' }, { status: 500 })
    await store.refresh()
    // The full page says `loadFailed()` whenever there is an error.
    expect([store.state.error, store.loadFailed()]).toEqual(['the list is away', sentence])
    boot = () => Response.json({ apps: [], secrets: [] })
    await store.refresh()
    boot = () => Response.error()
    await store.refresh()
    expect(toasts).toEqual([sentence])
  })

  it('of a saved key without a test, in the ordinary build as before', async () => {
    const { requests, waiting, card } = await pasted(false)
    await requests.actions.save(card.req)
    expect(waiting.words(card)).toBe('Saved. This key cannot be tested here.')
  })

  it('of a key that can be replaced: its file is in the keys folder, whatever that is called', async () => {
    const place = (over = {}) => ({ id: 'p', kind: 'file', machine: 'this computer', env: 'prod', where_at: '/home/me/kskeys/prod/resend.local', fingerprint: 'aaaaaaaa', ...over })
    const key = (...places: object[]) => ({ id: 'sec_1', key: 'resend', app: 'newsletter', details: 'a | b | c | 1 Jan 2020 | d', envs: ['prod'], places, test: { state: 'unverified' } }) as never
    const [here, there] = [place(), place({ where_at: '/home/me/keys/prod/resend.local', elsewhere: true, fingerprint: 'bbbbbbbb' })]
    const { keypage } = await open(true)
    const { endingRows } = await import('../src/lib/ending')
    const { keyRows } = await import('../src/lib/keys')
    const inBox = (one: never) => endingRows(keyRows([one], []), new Set(), []).map((row) => row.replace)
    expect([keypage.replaceable(key(here), null), inBox(key(here))]).toEqual([true, [true]])
    expect([keypage.replaceable(key(there), null), inBox(key(there))]).toEqual([false, [false]])
    expect(keypage.replaceable(key(place({ machine: 'desktop', where_at: 'C:\\Users\\me\\keys\\prod\\resend.local' })), null)).toBe(false)
    expect(keypage.problems(key(here, there), null)).toEqual(['Not every place in Live has the same key.'])
    expect(keypage.problems(key(here, { ...there, elsewhere: undefined }), null)).toEqual(['Not every place in Live has the same key. Replace the key to make them the same.'])
    vi.unstubAllEnvs()
    expect(keypage.replaceable(key(place({ where_at: '/home/me/keys/prod/resend.local' })), null)).toBe(false)
  })

  it('of a key gone from the list while its push page is open: the page has no file to push', async () => {
    const { store } = await open(true)
    const { createPush } = await import('../src/lib/push')
    const place = { id: 'p', kind: 'file', machine: 'this computer', env: 'dev', where_at: '/home/me/keys/dev/resend.local', fingerprint: 'aaaaaaaa' }
    store.state.keys = [{ id: 'sec_1', key: 'resend', places: [place] }] as never
    const [live, dev] = [createPush('sec_1', 'prod'), createPush('sec_1', 'dev')]
    expect([live.file, dev.file?.id]).toEqual([undefined, 'p'])
    await store.refresh()
    expect([dev.key, dev.file]).toEqual([undefined, undefined])
  })

  it('of how an agent gets at a key', async () => {
    const key = (...places: [kind: string, env: string][]) => ({ key: 'resend', envs: [], places: places.map(([kind, env]) => ({ kind, env })) }) as never
    const { keypage } = await open(true)
    const line = 'node run/keystore.mjs run --key resend=KEY -- <program>'
    const dev = 'node run/keystore.mjs run --key resend=KEY --env dev -- <program>'
    expect(keypage.findLine(key(['file', 'prod']))).toBe(line)
    expect(keypage.findLine(key(['file', 'dev'], ['file', 'prod']))).toBe(line)
    expect(keypage.findLine(key(['file', 'dev']))).toBe(dev)
    // The command reads files alone: a Worker that has the live key does not help it.
    expect(keypage.findLine(key(['file', 'dev'], ['worker', 'prod']))).toBe(dev)
    vi.unstubAllEnvs()
    expect(keypage.findLine(key(['file', 'dev']))).toBe('GET /api/agent/keys?q=resend')
  })
})
