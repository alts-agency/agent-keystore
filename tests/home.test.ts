import { CircleQuestionMark, Cloud, Laptop, Monitor, Server } from 'lucide-vue-next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { homePanel, matches, squareWords, stateCounts, type SquareState } from '../src/lib/home'
import { holdRows } from '../src/lib/inview'
import { keyRows } from '../src/lib/keys'
import type { ConsoleApp, ConsoleKey, KeyPlace, TestVerdict } from '../src/lib/console-types'
import type { ApiSecret } from '../shared/types'

vi.mock('vue-sonner', () => ({ toast: Object.assign(() => {}, { success() {}, error() {} }) }))

// Home without a browser: what colours a square, what says where its key is, what a pressed number leaves, and what an empty Home says.
const TODAY = new Date(2026, 11, 24)
const test = (state: TestVerdict) => ({ state, at: null, detail: null })

const file = (env: string, state?: TestVerdict, over: Partial<KeyPlace> = {}): KeyPlace => ({
  id: `${env}-${over.machine}-${over.kind}`, kind: 'file', where_at: `C:/keys/${env}/k.local`, machine: 'desktop', env, fingerprint: 'aaaaaaaa', checked_at: null,
  ...(state ? { test: test(state) } : {}),
  ...over,
})
const key = (id: string, places: KeyPlace[], over: Partial<ConsoleKey> = {}): ConsoleKey => ({
  id, key: id, app: 'shop', provider: null, details: null, paid: false, envs: [], places, pushFailed: false, test: test('unverified'), created_at: '', updated_at: '', differs: false,
  ...over,
})
const cloud = (id: string, envs: Record<string, TestVerdict>, deleted: string[] = []) =>
  ({ id, envs: Object.entries(envs).map(([env, state]) => ({ env, state: deleted.includes(env) ? 'deleted' : 'in_cloudflare', test: test(state) })) }) as unknown as ApiSecret

const panelOf = (keys: ConsoleKey[], secrets: ApiSecret[] = [], apps: ConsoleApp[] = []) => homePanel(keyRows(keys, apps, TODAY, { secrets, activity: [] }))
const one = (places: KeyPlace[], over: Partial<ConsoleKey> = {}, secrets: ApiSecret[] = []) => panelOf([key('k', places, over)], secrets).squares[0]!

describe('the colour of a square', () => {
  it('is refused when any place was, and works when none was and one does', () => {
    expect(one([file('dev', 'works'), file('prod', 'refused')]).state).toBe('refused')
    expect(one([file('dev', 'works'), file('prod', 'unverified')]).state).toBe('works')
    expect(one([file('dev', 'works'), file('prod', 'no_answer')]).state).toBe('works')
  })

  it.each<[string, KeyPlace[], Partial<ConsoleKey>]>([
    ['only no answer', [file('prod', 'no_answer')], {}],
    ['no test', [file('prod')], {}],
    ['no place at all', [], {}],
    ['expired', [file('prod', 'unverified')], { details: 'Pays | the shop | openrouter.ai | 1 Dec 2026 | shop' }],
    ['not saved everywhere', [file('prod', 'unverified')], { pushFailed: true }],
    ['copies that differ', [file('prod', 'unverified'), file('prod', 'unverified', { fingerprint: 'bbbbbbbb', machine: 'laptop' })], { differs: true }],
  ])('is grey with %s', (_, places, over) => {
    expect(one(places, over).state).toBe('untested')
  })

  it('comes from the environments of a Cloudflare key, not from its worst one or a deleted one', () => {
    const of = (envs: Record<string, TestVerdict>, deleted: string[] = [], places: KeyPlace[] = []) =>
      one(places, { test: test('unverified') }, [cloud('k', envs, deleted)]).state
    expect(of({ prod: 'works', uat: 'refused' })).toBe('refused')
    expect(of({ prod: 'works', uat: 'unverified' })).toBe('works')
    expect(of({ prod: 'works', uat: 'refused' }, ['uat'])).toBe('works')
    // The place of a Cloudflare key is read from its record; a file of the same key counts beside it.
    expect(of({ prod: 'works' }, [], [file('prod', undefined, { kind: 'worker', machine: 'cloudflare' })])).toBe('works')
    expect(of({ prod: 'works' }, [], [file('dev', 'refused')])).toBe('refused')
  })

  it('says in words what the key is and its state', () => {
    const details = 'OpenRouter key for the demo | the shop | openrouter.ai | never | shop'
    const said = (state: TestVerdict, over: Partial<ConsoleKey> = {}) => {
      const { what, words } = one([file('prod', state)], over)
      return `${what}, ${words}`
    }
    expect(said('refused', { details })).toBe('OpenRouter key for the demo, Refused')
    expect(said('works', { details: 'the #ops webhook' })).toBe('the #ops webhook, Working')
    expect([said('unverified'), said('no_answer'), said('works', { details: '' })]).toEqual(['k, Not tested', 'k, The provider did not answer', 'k, Working'])
  })
})

describe('the row found for a key', () => {
  it('has the state of its square', () => {
    const places = [file('prod', undefined, { kind: 'worker', machine: 'cloudflare' })]
    const states = ['works', 'refused', 'no_answer', 'unverified'] as const
    for (const prod of states) for (const uat of states) {
      // As the Worker says it: the worst environment, and works only when all do.
      const worst = (['refused', 'no_answer', 'unverified', 'works'] as const).find((s) => s === prod || s === uat)!
      const rows = keyRows([key('k', places, { test: test(worst) })], [], TODAY, { secrets: [cloud('k', { prod, uat })], activity: [] })
      const said = { works: 'works', refused: 'refused', no_answer: 'untested', unverified: 'untested' }[rows[0]!.test.state]
      expect([prod, uat, said, rows[0]!.rank === 0]).toEqual([prod, uat, homePanel(rows).squares[0]!.state, prod === 'refused' || uat === 'refused'])
    }
    expect(keyRows([key('k', places)], [], TODAY, { secrets: [cloud('k', { prod: 'works', uat: 'unverified' })], activity: [] })[0]!.test.state).toBe('works')
  })
})

describe('where a key is, in its square', () => {
  const worker = (env = 'prod', state?: TestVerdict) => file(env, state, { kind: 'worker', machine: 'cloudflare' })
  const seen = (places: KeyPlace[]) => {
    const { state, icons, place } = one(places)
    return [state, icons, place]
  }

  it('is an icon for each place, none for a key only on the desktop, and a question mark without a place', () => {
    expect(seen([file('dev', 'works'), file('prod', 'works')])).toEqual(['works', [], 'Desktop'])
    expect(seen([worker()])).toEqual(['untested', [Cloud], 'Cloudflare'])
    expect(seen([file('prod', 'refused'), worker()])).toEqual(['refused', [Cloud, Monitor], 'Cloudflare and Desktop'])
    expect(seen([file('prod', 'works', { machine: 'both' })])).toEqual(['works', [Monitor, Laptop], 'Desktop and Laptop'])
    expect(seen([file('prod', 'works', { machine: 'laptop' })])).toEqual(['works', [Laptop], 'Laptop'])
    expect(seen([file('prod', undefined, { machine: 'nas' })])).toEqual(['untested', [Server], 'Another server'])
    expect(seen([])).toEqual(['untested', [CircleQuestionMark], 'no place recorded'])
  })

  it('is said after the state', () => {
    const said = (...places: KeyPlace[]) => squareWords(one(places))
    expect(said(worker(), file('prod', 'works'))).toBe('Working, Cloudflare and Desktop')
    expect(said(worker(), file('prod', 'refused', { machine: 'both' }))).toBe('Refused, Cloudflare, Desktop and Laptop')
    expect(said()).toBe('Not tested, no place recorded')
    expect(said(file('prod', 'no_answer'))).toBe('The provider did not answer, Desktop')
  })
})

describe('the numbers and the legend', () => {
  const three = [
    key('cloud', [file('prod', 'works', { kind: 'worker', machine: 'cloudflare' })]),
    key('desk', [file('dev', 'refused'), file('prod', 'refused')]),
    key('both', [file('prod', 'unverified', { machine: 'both' })]),
  ]
  const more = [key('host', [file('prod', undefined, { kind: 'host', machine: 'desktop' })]), key('none', [])]

  it('count a key once in every place it is in, and leave out a place without a key', () => {
    expect(panelOf(three).legend).toEqual([
      { label: 'Cloudflare', icon: Cloud, keys: 1 },
      { label: 'Desktop', icon: undefined, keys: 2 },
      { label: 'Laptop', icon: Laptop, keys: 1 },
    ])
    expect(panelOf(more).legend).toEqual([{ label: 'Another server', icon: Server, keys: 1 }])
    expect([panelOf([key('none', [])]).legend, panelOf([]).legend]).toEqual([[], []])
  })

  it('name the computer of a computer\'s own Keystore once and first, with the laptop icon', () => {
    const here = (env: string) => file(env, undefined, { machine: 'this computer', where_at: `/home/u/keys/${env}/resend.local` })
    const pushed = key('pushed', [file('prod', undefined, { kind: 'worker', machine: 'cloudflare' }), here('prod')])
    expect(panelOf([key('resend', [here('prod'), here('dev')])]).legend).toEqual([{ label: 'This computer', icon: Laptop, keys: 1 }])
    expect(panelOf([key('resend', [here('prod')]), pushed]).legend).toEqual([
      { label: 'This computer', icon: Laptop, keys: 2 },
      { label: 'Cloudflare', icon: Cloud, keys: 1 },
    ])
    expect(panelOf([pushed]).squares[0]).toMatchObject({ icons: [Laptop, Cloud], place: 'This computer and Cloudflare' })
  })

  it('count every key in the three numbers, also one on a server or without a place', () => {
    expect(stateCounts(panelOf([...three, ...more])).map(({ keys }) => keys)).toEqual([1, 3, 1])
  })

  it('leave the squares that match the pressed number', () => {
    const left = (state: SquareState | null) => panelOf(three).squares.filter((s) => matches(s, state)).map((s) => s.key.id).sort()
    expect([left(null), left('works'), left('untested'), left('refused')]).toEqual([['both', 'cloud', 'desk'], ['cloud'], ['both'], ['desk']])
  })
})

describe('the projects of the panel', () => {
  it('come by number of keys, then by name, and one without keys is not shown', () => {
    const apps = [{ slug: 'empty', name: 'Empty' }, { slug: 'zed', name: 'Alpha' }] as ConsoleApp[]
    const panel = panelOf([key('a', []), key('b', [], { app: 'zed' }), key('c', [], { app: 'big' }), key('d', [], { app: 'big' })], [], apps)
    expect(panel.projects.map((p) => [p.name, p.squares.map((s) => s.key.id)])).toEqual([['big', ['c', 'd']], ['Alpha', ['b']], ['shop', ['a']]])
  })
})

describe('an ask that comes while Home is scrolled', () => {
  afterEach(() => void vi.unstubAllGlobals())

  /** The scroll after an ask put 328 px above the squares, and `pushed` above the card he is in. */
  async function scrolled({ from = 40, top = 100, pushed = 0, inCard = true, overflowY = 'auto' } = {}) {
    const main = { scrollTop: from, style: {} }
    const page = { scrollTop: from, style: {} }
    vi.stubGlobal('window', { innerHeight: 900 })
    vi.stubGlobal('document', { querySelector: () => null, documentElement: page })
    vi.stubGlobal('getComputedStyle', () => ({ overflowY }))
    vi.stubGlobal('requestAnimationFrame', () => 0)
    // Pushed down, a card is drawn where it was until its motion runs.
    const card = { offsetTop: 28, getBoundingClientRect: () => ({ top, bottom: top + 312 }) }
    const square = { dataset: { key: 'a' }, top: 600, getBoundingClientRect() { return { top: this.top, bottom: this.top + 28 } } }
    const root = { closest: () => main, querySelectorAll: () => [square] } as unknown as HTMLElement
    const held = holdRows(root, inCard ? (card as unknown as HTMLElement) : null)
    square.top += 328
    card.offsetTop += pushed
    await held
    return [main.scrollTop, page.scrollTop]
  }

  it('leaves the card he is in where it is', async () => {
    expect(await scrolled()).toEqual([40, 40])
    expect(await scrolled({ from: 150, top: -10 })).toEqual([150, 150])
    expect(await scrolled({ overflowY: 'visible' })).toEqual([40, 40])
    expect(await scrolled({ pushed: 328 })).toEqual([368, 40])
  })

  it('leaves the squares where they are when he is in no card, or in one off screen', async () => {
    expect(await scrolled({ inCard: false })).toEqual([368, 40])
    expect(await scrolled({ inCard: false, overflowY: 'visible' })).toEqual([40, 368])
    expect(await scrolled({ from: 500, top: -400 })).toEqual([828, 500])
  })

  it('holds nothing at the very top', async () => {
    expect(await scrolled({ from: 0, inCard: false })).toEqual([0, 0])
    expect(await scrolled({ from: 0, pushed: 328 })).toEqual([0, 0])
  })
})

describe('Home without a key', () => {
  let keys: ConsoleKey[] | null
  let asks: Record<string, unknown>[]
  const ask = (state: string) => ({
    id: 'abc', key: 'resend', project: 'Newsletter', why: 'x', kind: 'new', group_id: null, ticked: true, superseded: false, env: 'PROD', provider: null, provider_page: null, steps: [],
    where: 'file', asked_by: { agent: 'An agent' }, asked_at: 0, expires_at: 900, fields: [{ name: 'resend', label: 'Key', secret: true }], state, progress: null, result: null, error: null,
  })
  /** Freshly loaded: `says` is what stands there, `now` changes the asks and the keys and reads both. */
  async function open(computer: boolean) {
    vi.resetModules()
    if (computer) vi.stubEnv('VITE_COMPUTER', '1')
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/requests') return Response.json({ now: 0, requests: asks, groups: [] })
      if (url === '/api/bootstrap') return Response.json({ apps: [], secrets: [], tokens: [], activity: [] })
      if (url === '/api/keys') return keys ? Response.json({ keys }) : Response.json({ error: 'x' }, { status: 500 })
      return Response.json({ apps: [] })
    })
    const [{ emptyHome, GIVE }, { poll }, { refresh, state }] = await Promise.all([import('../src/lib/empty'), import('../src/lib/requests'), import('../src/lib/store')])
    await refresh()
    const now = async (state?: string, listed: ConsoleKey[] | null = []) => {
      asks = state ? [ask(state)] : []
      keys = listed
      await poll()
      await refresh()
      return emptyHome.value
    }
    return { GIVE, now, state, says: () => emptyHome.value }
  }
  beforeEach(() => {
    keys = []
    asks = []
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it("has the text for the agent on a computer's own Keystore, but not while an ask waits", async () => {
    const { GIVE, now, says } = await open(true)
    expect(GIVE).toBe('Read http://localhost:5173/agent. When you need an API key, ask me for it there and use it with the Keystore command, so it never shows up in our chat.')
    // Until the asks were read one could wait.
    expect(says()).toBe(null)
    expect(await now()).toBe('give')
    for (const state of ['waiting', 'saving', 'failed']) expect(await now(state), state).toBe(null)
    for (const state of ['cancelled', 'expired']) {
      expect(await now('waiting')).toBe(null)
      expect(await now(state), state).toBe('give')
    }
    expect(await now('saved', [key('resend', [])])).toBe(null)
    expect(await now(undefined, [key('resend', [])])).toBe(null)
  })

  it('has nothing in place of keys that did not load', async () => {
    const { now, state } = await open(true)
    expect(await now(undefined, null)).toBe(null)
    expect(state.keysError).toBeTruthy()
  })

  it('has the one sentence on a hosted Keystore, also while an ask waits', async () => {
    const { now, says } = await open(false)
    expect(says()).toBe('none')
    for (const state of [undefined, 'waiting', 'expired']) expect(await now(state)).toBe('none')
  })
})
