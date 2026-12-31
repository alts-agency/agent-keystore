import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { effectScope, nextTick } from 'vue'
import worker, { listing } from '../worker/index'
import type { ApiSecret, ApiSecretResult, ApiTokenMinted } from '../shared/types'
import { dayText } from '../shared/expiry'
import type { ConsoleKey, KeyPlace } from '../src/lib/console-types'
import { endingHeading, endingNext, endingRows, endingShown, isEcho } from '../src/lib/ending'
import { homePanel } from '../src/lib/home'
import { holdRows, openAt } from '../src/lib/inview'
import { keyRows } from '../src/lib/keys'
import { pace } from '../src/lib/replace'
import { poll } from '../src/lib/requests'
import { follow, guard, openKey, openKeyReplace, refresh, state, type Box } from '../src/lib/store'
import { createReplacePage, waiting } from '../src/lib/waiting'

// The box of keys that end soon: which keys, what it says, the ways to a key and back, and a replace against the real Worker.
// Made-up keys and values only.
vi.mock('vue-sonner', () => ({ toast: Object.assign(() => {}, { success: () => {}, error: () => {} }) }))

const about = (expires: string, what = 'Mail key') => `${what} | the shop | resend.com | ${expires} | shop`

describe('which keys are in the box', () => {
  const TODAY = new Date(2026, 11, 24, 15, 30)
  const place = (over: Partial<KeyPlace> = {}): KeyPlace => ({ id: 'p', kind: 'worker', where_at: 'shop', machine: 'cloudflare', env: 'prod', fingerprint: null, checked_at: null, ...over })
  const key = (id: string, details: string | null, over: Partial<ConsoleKey> = {}): ConsoleKey => ({
    id, key: id.toUpperCase(), app: 'shop', provider: null, details, paid: false, envs: ['prod'], places: [place()], pushFailed: false,
    test: { state: 'unverified', at: null, detail: null }, created_at: '', updated_at: '', differs: false, ...over,
  })
  const secret = (one: ConsoleKey) => ({ id: one.id, name: one.key, envs: [{ env: 'prod', state: 'in_cloudflare', test: one.test }] }) as unknown as ApiSecret
  const boxOf = (keys: ConsoleKey[], refused: string[] = [], secrets = keys.map(secret)) =>
    endingRows(keyRows(keys, [{ slug: 'shop', name: 'Shop' }] as never, TODAY, { secrets, activity: [] }), new Set(refused), secrets)
  const said = (keys: ConsoleKey[]) => boxOf(keys).map((row) => [row.key.id, row.ends])
  const ending = (...dates: string[]) => boxOf(dates.map((date, i) => key(`k${i}`, about(date))))

  it('takes a key from 30 days before its end, soonest first', () => {
    expect(said([key('a', about('24 Jan 2027')), key('b', about('23 Jan 2027')), key('c', about('24 Dec 2026')), key('d', about('23 Dec 2026'))])).toEqual([
      ['d', 'Expired 1 day ago'],
      ['c', 'Expires today'],
      ['b', 'Expires in 30 days'],
    ])
  })

  it('sorts one day by what the rows say, then by the key name', () => {
    const on = (id: string, what: string, date = '2027-01-10') => key(id, about(date, what))
    expect(said([on('d', 'Mail'), on('c', 'Zoo'), on('b', 'Mail', '10 Jan 2027'), on('a', 'Shop', '9 Jan 2027')]).map(([id]) => id)).toEqual(['a', 'b', 'd', 'c'])
  })

  it('counts a date in either spelling', () => {
    expect(ending('2027-01-10', '10 Jan 2027').map((row) => row.ends)).toEqual(['Expires in 17 days', 'Expires in 17 days'])
  })

  it('never takes one without a date', () => {
    const none = [...['never', 'not known', 'not known, checked 22 Dec 2026', 'not known, replaced 24 Dec 2026', ''].map((date) => about(date)), null, '', 'ends 24 Dec 2026']
    expect(boxOf(none.map((details, i) => key(`k${i}`, details)))).toEqual([])
  })

  it.each([
    ['1 key ends soon', ['29 Dec 2026']],
    ['4 keys end soon', ['29 Dec 2026', '30 Dec 2026', '31 Dec 2026', '1 Jan 2027']],
    ['1 key has ended', ['23 Dec 2026']],
    ['1 key ends soon', ['24 Dec 2026']],
    ['4 keys have ended', ['20 Dec 2026', '21 Dec 2026', '22 Dec 2026', '23 Dec 2026']],
    ['4 keys end soon', ['21 Dec 2026', '22 Dec 2026', '23 Dec 2026', '24 Dec 2026']],
  ])('says "%s"', (words, dates) => expect(endingHeading(ending(...dates))).toBe(words))

  it('shows five of seven until he asks for all, and counts all', () => {
    const seven = ending(...Array(7).fill('29 Dec 2026'))
    expect([endingShown(seven, false).length, endingShown(seven, true).length, endingHeading(seven)]).toEqual([5, 7, '7 keys end soon'])
    expect(endingShown(seven.slice(0, 5), false)).toHaveLength(5)
  })

  it('says what the key is, else its name, and offers Replace only where Keystore can', () => {
    const file = (machine: string, where_at: string) => place({ kind: 'file', machine, where_at })
    const laptop = key('lap', about('29 Dec 2026'), { places: [file('laptop', 'C:/keys/prod/lap.local')] })
    const desktop = key('desk', about('29 Dec 2026', ''), { places: [file('desktop', 'C:/keys/prod/desk.local')] })
    expect(boxOf([laptop, desktop], [], []).map(({ what, project, named, replace }) => [what, project, named, replace])).toEqual([
      ['DESK', 'Shop', 'DESK, Shop', true],
      ['Mail key', 'Shop', 'Mail key, Shop', false],
    ])
    expect(boxOf([key('cloud', about('29 Dec 2026'))])[0]!.replace).toBe(true)
  })

  it('leaves a key with a refused card to the card', () => {
    expect(boxOf([key('a', about('29 Dec 2026')), key('b', about('29 Dec 2026'))], ['a']).map((row) => row.key.id)).toEqual(['b'])
  })

  it('takes a double click or a held Enter for one press', () => {
    expect([1, 2, 3].map((detail) => isEcho({ detail }))).toEqual([false, true, true])
    // A click by the keyboard has no count.
    expect(isEcho({ detail: 0 })).toBe(false)
    expect([false, true].map((repeat) => isEcho({ detail: 0, key: 'Enter', repeat }))).toEqual([false, true])
    // Tab held down goes on through the rows.
    expect(isEcho({ detail: 0, key: 'Tab', repeat: true })).toBe(false)
  })

  it('gives the focus to the row that stands in place of the one that left, else to the heading', () => {
    expect(endingNext(['a', 'b', 'c'], 'a', ['b', 'c'])).toBe('b')
    expect(endingNext(['a', 'b', 'c'], 'b', ['a', 'c'])).toBe('c')
    expect(endingNext(['a', 'b', 'c'], 'a', ['c'])).toBe('c')
    expect(endingNext(['a', 'b', 'c'], 'c', ['a', 'b'])).toBeNull()
    expect(endingNext(['a'], 'a', [])).toBeNull()
    // The sixth comes up when the fifth leaves.
    expect(endingNext(['a', 'b', 'c', 'd', 'e'], 'e', ['a', 'b', 'c', 'd', 'f'])).toBe('f')
  })
})

describe('from the box to a key and back', () => {
  const LOADED = { apps: [], secrets: [], activity: [] } as never
  /** A browser's history, with its entries. */
  const browser = () => {
    const entries: { state: any; path: string }[] = [{ state: null, path: '/' }]
    let at = 0
    const history = {
      get state() { return entries[at]!.state },
      pushState: (next: unknown, _: string, path: string) => void (entries.splice(++at, Infinity, { state: structuredClone(next), path })),
      replaceState: (next: unknown, _: string, path?: string) => void (entries[at] = { state: structuredClone(next), path: path ?? entries[at]!.path }),
    }
    vi.stubGlobal('window', { scrollY: 40, scrollTo: vi.fn(), history, get location() { return { pathname: entries[at]!.path, hash: '' } } })
    vi.stubGlobal('document', { querySelector: () => ({ scrollTop: 300, scrollTo: vi.fn() }) })
    Object.assign(state, { data: LOADED, view: 'home', keyId: null, replacing: false, listPlace: null, searchNext: false })
    return {
      path: () => entries[at]!.path,
      /** The page is loaded again: only the history is left. */
      reload: () => {
        Object.assign(state, { data: null, view: 'home', keyId: null, replacing: false, listPlace: null })
        follow(entries[at]!.path, '')
        state.data = LOADED
      },
      step: (by: number) => {
        at += by
        follow(entries[at]!.path, '')
      },
    }
  }
  const home = () => {
    expect([state.view, state.keyId]).toEqual(['home', null])
    const place = state.listPlace
    state.listPlace = null
    return place
  }
  const PLACE = { id: 'a', top: 300, y: 40, box: 'ending' }
  afterEach(() => {
    guard.ask = null
    vi.unstubAllGlobals()
    Object.assign(state, { data: null, keyId: null, replacing: false, listPlace: null })
  })

  it('Replace: Back leads to the key, then to its row, and Forward the same way', () => {
    const { path, step } = browser()
    openKeyReplace('a', 'ending')
    expect([path(), state.keyId, state.replacing]).toEqual(['/keys/a/replace', 'a', true])
    step(-1)
    expect([path(), state.keyId, state.replacing]).toEqual(['/keys/a', 'a', false])
    step(-1)
    expect(home()).toStrictEqual(PLACE)
    step(1)
    step(-1)
    expect(home()).toStrictEqual(PLACE)
  })

  it.each<Box>(['ending', true])('finds the row and the scroll again after a reload on the way: %s', (box) => {
    const { reload, step } = browser()
    openKeyReplace('a', box)
    reload()
    expect([state.keyId, state.replacing]).toEqual(['a', true])
    step(-1)
    reload()
    step(-1)
    expect(home()).toStrictEqual({ ...PLACE, box })
    // Straight to the replace page and back again.
    step(2)
    step(-2)
    expect(home()).toStrictEqual({ ...PLACE, box })
  })

  it('still finds the row after a no on the replace page', () => {
    const { path, step } = browser()
    openKeyReplace('a', 'ending')
    guard.ask = () => false
    step(-1)
    expect(path()).toBe('/keys/a/replace')
    guard.ask = null
    step(-2)
    step(2)
    step(-2)
    expect(home()).toStrictEqual(PLACE)
  })

  it('stays on Home on a no, and asks once on a yes', () => {
    const { path } = browser()
    guard.ask = vi.fn(() => false)
    openKeyReplace('a', 'ending')
    expect([path(), state.keyId, state.replacing, state.listPlace]).toEqual(['/', null, false, null])
    const ask = vi.fn(() => true)
    guard.ask = ask
    openKeyReplace('a', 'ending')
    expect([path(), ask.mock.calls.length]).toEqual(['/keys/a/replace', 1])
  })

  it('a key in both boxes comes back to the one it was opened from, else to its square', () => {
    const { step } = browser()
    const landed = (box: Box | undefined, ...there: string[]) => {
      openKey('a', box)
      step(-1)
      let on = ''
      const find = (selector: string) => (there.some((one) => selector.startsWith(one)) ? { focus: () => (on = selector), scrollIntoView: () => {} } : null)
      openAt({ querySelector: find, closest: () => null } as unknown as HTMLElement, home())
      return on
    }
    const all = ['[data-key', '[data-unused', '[data-ending']
    expect(landed('ending', ...all)).toBe('[data-ending="a"] button')
    expect(landed(true, ...all)).toBe('[data-unused="a"] button')
    expect(landed(undefined, ...all)).toBe('[data-key="a"]')
    expect(landed('ending', '[data-key', '[data-unused')).toBe('[data-key="a"]')
  })

  it('holds the rows on screen, each of one key apart', async () => {
    const row = (dataset: Record<string, string>, top: number) => ({ dataset, top, getBoundingClientRect() { return { top: this.top, bottom: this.top + 20 } } })
    const rows = [row({ ending: 'a' }, 100), row({ ending: 'b' }, 150), row({ key: 'a' }, 200), row({ unused: 'a' }, 300)]
    const main = { scrollTop: 500, style: {} }
    vi.stubGlobal('window', { innerHeight: 800 })
    vi.stubGlobal('document', { querySelector: () => null })
    vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'auto' }))
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const matches = (selector: string) => rows.filter(({ dataset }) => Object.keys(dataset).some((name) => selector.includes(`[data-${name}]`)))
    const held = holdRows({ closest: () => main, querySelectorAll: matches } as unknown as HTMLElement)
    // The two rows of the box moved by 60, the same key's others by themselves.
    rows[0]!.top += 60
    rows[1]!.top += 60
    rows[2]!.top += 5
    await held
    expect(main.scrollTop).toBe(560)
  })
})

describe('against the real Worker', () => {
  const SITE = 'http://keystore.test'
  const HEADERS = { 'content-type': 'application/json', origin: SITE }
  const OLD = 'sk-old-value-1234567890'
  const NEW = 'sk-new-value-0987654321-longer'
  const inDays = (days: number) => {
    const now = new Date()
    return dayText(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days))
  }
  /** Today in the time zone the Worker's code runs in: here the machine's, live UTC. */
  const replaced = () => `not known, replaced ${dayText(new Date())}`
  let token = ''
  const replies: string[] = []

  async function door(path: string, method: string, body?: unknown, headers: Record<string, string> = HEADERS) {
    const response = await worker.fetch(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
    const reply = await response.text()
    replies.push(reply)
    expect(response.status, reply).toBeLessThan(300)
    return JSON.parse(reply)
  }
  async function agent(path: string, body: unknown) {
    token ||= ((await door('/api/tokens', 'POST', { name: 'box' })) as ApiTokenMinted).token
    return door(path, 'POST', body, { ...HEADERS, authorization: 'Bearer ' + token })
  }
  const add = async (name: string, envs = ['prod'], over: Record<string, unknown> = {}) =>
    ((await agent('/api/agent/secrets', { appId: 'app_shop_api', name, envs, value: OLD, details: about(inDays(5), name), ...over })) as ApiSecretResult).secret.id
  const load = async () => {
    await poll()
    await refresh()
    await nextTick()
  }
  const rows = () => keyRows(state.keys, state.apps, new Date(), state.data)
  const box = () => endingRows(rows(), waiting.refused.value, state.data?.secrets ?? []).map((row) => [row.key.id, row.ends])
  const details = (id: string) => state.keys.find((key) => key.id === id)!.details
  /** Its replace page, with the new value saved in the places named. */
  async function replace(id: string, envs?: string[]) {
    const scope = effectScope()
    const page = scope.run(() => createReplacePage(id))!.own
    await page.load()
    if (envs) for (const one of page.places) page.tick(one.env, envs.includes(one.env))
    page.value = NEW
    await page.save()
    expect(page.phase).toBe('done')
    scope.stop()
    await nextTick()
  }

  beforeAll(() => {
    listing.waitMs = 0
    pace.tick = 0
    pace.tries = 20
  })
  beforeEach(async () => {
    token = ''
    replies.length = 0
    waiting.reset()
    Object.assign(state, { data: null, keys: [] })
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const response = await worker.fetch(new Request(SITE + input, { ...init, headers: HEADERS, signal: undefined }), env)
      replies.push(await response.clone().text())
      return response
    })
    await poll()
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    let all = replies.join('\n')
    for (const table of ['secrets', 'secret_envs', 'pushes', 'requests', 'places', 'failures']) all += JSON.stringify((await env.DB.prepare('SELECT * FROM ' + table).all()).results)
    for (const value of [OLD, NEW]) expect(all).not.toContain(value)
  })

  it('a key in one place leaves the box when its replace page has saved it', async () => {
    const id = await add('ONE_PLACE')
    await load()
    expect(box()).toEqual([[id, 'Expires in 5 days']])
    await replace(id)
    expect(details(id)).toBe(about(replaced(), 'ONE_PLACE'))
    expect(box()).toEqual([])
  })

  it('a key in two places keeps its date and its row until both have the new key', async () => {
    const id = await add('TWO_PLACES', ['prod', 'uat'])
    await load()
    await replace(id, ['prod'])
    expect(details(id)).toBe(about(inDays(5), 'TWO_PLACES'))
    expect(box()).toEqual([[id, 'Expires in 5 days']])
    await replace(id, ['uat'])
    expect(details(id)).toBe(about(replaced(), 'TWO_PLACES'))
    expect(box()).toEqual([])
  })

  it('a refused key has only its card, also behind an ask, and its row after Later', async () => {
    const id = await add('REFUSED_KEY', ['prod'], { test: { state: 'refused', detail: 'said no' } })
    const other = await add('GOOD_KEY')
    await load()
    const inBox = () => box().map(([key]) => key)
    expect([waiting.cards.map((card) => card.keyId), inBox(), waiting.needing.value]).toEqual([[id], [other], 1])
    const { id: ask } = await agent('/api/agent/requests', { kind: 'replace', app: 'shop-api', key: 'REFUSED_KEY', why: 'It was refused.', asked_by: { machine: 'desktop', agent: 'Claude' } })
    await load()
    expect([waiting.cards.map((card) => card.id), inBox(), waiting.needing.value]).toEqual([[ask], [other], 1])
    await door(`/api/requests/groups/${ask}/cancel`, 'POST')
    await load()
    for (const card of [...waiting.cards]) if (!card.keyId) await waiting.dismiss(card)
    await nextTick()
    expect([waiting.cards.map((card) => card.keyId), inBox()]).toEqual([[id], [other]])
    await waiting.dismiss(waiting.cards[0]!)
    expect([waiting.cards.length, inBox().sort(), waiting.needing.value]).toEqual([0, [id, other].sort(), 0])
  })

  it('changes neither the menu’s number nor a square', async () => {
    await add('GOOD_KEY')
    await add('LATER_KEY', ['prod'], { details: about('never') })
    await load()
    expect(box()).toHaveLength(1)
    expect(waiting.needing.value).toBe(0)
    expect(homePanel(rows()).squares.map((square) => square.state)).toEqual(['untested', 'untested'])
  })
})
