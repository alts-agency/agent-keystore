import { Cloud, Laptop, Monitor, Server } from 'lucide-vue-next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canCopy, endLine, expiryLine, headline, placeLines, problems, savedEnvs, storeNames } from '../src/lib/keypage'
import { homePanel } from '../src/lib/home'
import { keyRows, testLines } from '../src/lib/keys'
import { routeFrom } from '../src/lib/store'
import { whereLine } from '../src/lib/waiting'
import type { ConsoleKey, KeyPlace } from '../src/lib/console-types'
import type { ApiActivity, ApiEnvState, ApiSecret } from '../shared/types'
import { dayText } from '../shared/expiry'

// The page of one key, without a browser: its address, what it says is wrong, and where it says the key is kept.
const TODAY = new Date(2026, 11, 22)

const place = (env: string, kind: KeyPlace['kind'], where_at: string, fingerprint = 'aaaaaaaa', machine = 'cloudflare') =>
  ({ id: `${where_at}-${env}-${fingerprint}`, kind, env, where_at, fingerprint, machine, checked_at: null }) as KeyPlace
const key = (over: Partial<ConsoleKey> = {}) =>
  ({ id: 'k', key: 'K', provider: 'openrouter', places: [], envs: [], differs: false, pushFailed: false, test: { state: 'works', at: null, detail: null }, ...over }) as ConsoleKey
const env = (name: string, state = 'in_cloudflare', test = 'unverified') => ({ env: name, state, test: { state: test, at: null, detail: null } }) as ApiEnvState
const secret = (...envs: ApiEnvState[]) => ({ kind: 'worker', worker: 'diary', envs }) as ApiSecret

describe('the address', () => {
  it.each([
    ['/keys/sec_1', { view: 'home', keyId: 'sec_1' }],
    ['/keys/sec_1/', { view: 'home', keyId: 'sec_1' }],
    ['/keys/sec_1/replace', { view: 'home', keyId: 'sec_1', replacing: true }],
    ['/tokens', { view: 'tokens', keyId: null }],
    ['/history', { view: 'history', keyId: null }],
    ['/activity', { view: 'history', keyId: null }],
  ])('reads %s', (path, route) => {
    expect(routeFrom(path, '')).toEqual(route)
  })

  it.each(['/', '/home', '/requests', '/waiting', '/keys', '/keys/', '/projects', '/apps', '/keys/a/b', '/no-such-page'])('lands on Home from %s', (path) => {
    expect(routeFrom(path, '')).toEqual({ view: 'home', keyId: null })
  })

  describe('of the push page', () => {
    afterEach(() => vi.unstubAllEnvs())

    it("is there on a computer's own Keystore alone", () => {
      for (const env of ['prod', 'dev']) {
        vi.stubEnv('VITE_COMPUTER', '')
        expect(routeFrom(`/keys/sec_1/push/${env}`, '')).toEqual({ view: 'home', keyId: null })
        vi.stubEnv('VITE_COMPUTER', '1')
        for (const end of ['', '/']) expect(routeFrom(`/keys/sec_1/push/${env}${end}`, '')).toEqual({ view: 'home', keyId: 'sec_1', pushing: env })
      }
      for (const path of ['/keys/sec_1/push', '/keys/sec_1/push/uat', '/keys/sec_1/push/prod/x']) expect(routeFrom(path, '')).toEqual({ view: 'home', keyId: null })
    })
  })

  it('still reads an old #hash link', () => {
    for (const hash of ['#secrets', '#requests', '#waiting', '#keys', '#projects', '#apps']) expect(routeFrom('/', hash)).toEqual({ view: 'home', keyId: null })
    for (const [hash, view] of [['#tokens', 'tokens'], ['#history', 'history'], ['#activity', 'history']] as const) expect(routeFrom('/', hash)).toEqual({ view, keyId: null })
  })
})

describe('a key whose environments were not all tested', () => {
  const said = (state: string) => ({ state, at: null, detail: null }) as ConsoleKey['test']
  const live = { ...place('prod', 'worker', 'diary'), test: said('works') }

  it('has the last test of its places, not its worst environment', () => {
    // Testing was never saved, so it has no place.
    expect(testLines(said('unverified'), [live], 'OpenRouter')).toEqual([{ state: 'works', text: 'Works, OpenRouter accepted it' }])
    expect(testLines(said('works'), [{ env: 'prod' }], 'OpenRouter')).toEqual([{ state: 'works', text: 'Works, OpenRouter accepted it' }])
  })

  it('is not called refused for an environment that is deleted', () => {
    const k = key({ places: [live], test: said('refused') })
    expect(problems(k, secret(env('prod', 'in_cloudflare', 'works'), env('uat', 'deleted', 'refused')))).toEqual([])
  })

  it('does not give a place without an environment of its own the test of another', () => {
    const k = key({ places: [{ ...place('prod', 'worker', 'elsewhere'), test: said('unverified') }], test: said('refused') })
    expect(placeLines(k, secret(env('uat', 'in_cloudflare', 'refused')))[0]!.test.state).toBe('unverified')
  })
})

describe('when it expires', () => {
  const line = (date: string) => expiryLine(`a | b | c | ${date} | d`, TODAY).text

  it('does not say "expires" under its label, and puts the date beside a count of days', () => {
    expect(['15 Jan 2027', '19 Dec 2026', '22 Dec 2026', '27 Sep 2027', 'never', 'not known'].map(line)).toEqual([
      'In 24 days, 15 Jan 2027',
      '3 days ago, 19 Dec 2026',
      'Today, 22 Dec 2026',
      '27 Sep 2027',
      'Never',
      'Not known',
    ])
  })

  it('warns of a date that has passed as of one that is near, and of no other', () => {
    const of = (date: string) => expiryLine(`a | b | c | ${date} | d`, TODAY)
    expect(of('1 Dec 2026')).toEqual({ text: '21 days ago, 1 Dec 2026', warn: true })
    expect(['15 Jan 2027', '1 Dec 2027', 'never', 'not known'].map((date) => of(date).warn)).toEqual([true, false, false, false])
  })
})

describe('the end at the top of the page', () => {
  const on = (date: string) => endLine(`a | b | c | ${date} | d`, new Date(2026, 11, 26))

  it('says the end in words of its own, with the date behind a count of days', () => {
    expect(on('1 Dec 2027')).toEqual({ text: 'Expires 1 Dec 2027', warn: false })
    expect(on('31 Dec 2026')).toEqual({ text: 'Expires in 5 days, 31 Dec 2026', warn: true })
    expect(on('26 Dec 2026')).toEqual({ text: 'Expires today, 26 Dec 2026', warn: true })
    expect(on('1 Dec 2026')).toEqual({ text: 'Expired 25 days ago, 1 Dec 2026', warn: true })
    expect(on('never')).toEqual({ text: 'Never expires', warn: false })
    for (const unknown of [on('not known'), endLine('just a sentence'), endLine(null)]) expect(unknown).toEqual({ text: 'Expiry not known', warn: false })
  })
})

describe('the top of the page', () => {
  const said = (state: string) => ({ state, at: null, detail: null }) as ConsoleKey['test']
  const file = (e: string, state: string, machine = 'desktop') => ({ ...place(e, 'file', `C:/keys/${e}/k.local`, 'aaaaaaaa', machine), test: said(state) })

  it.each<[string, KeyPlace[], ApiSecret | null, string, string, string[]]>([
    ['works', [file('prod', 'works')], null, 'Working', 'works', ['Desktop']],
    ['refused in one place', [file('prod', 'refused'), file('dev', 'works')], null, 'Refused', 'refused', ['Desktop']],
    ['not tested', [file('dev', 'unverified', 'laptop')], null, 'Not tested', 'unverified', ['Laptop']],
    ['no answer', [file('prod', 'no_answer', 'both')], null, 'The provider did not answer', 'no_answer', ['Desktop', 'Laptop']],
    ['no place', [], null, 'Not tested', 'unverified', []],
    ['one environment of two tested on Cloudflare', [place('prod', 'worker', 'diary')], { ...secret(env('prod', 'in_cloudflare', 'works'), env('uat')), id: 'k' }, 'Working', 'works', ['Cloudflare']],
  ])("says what the key's square on Home says: %s", (_, places, record, words, verdict, labels) => {
    const k = key({ app: 'shop', places, test: said('unverified') })
    const { verdict: found, ...top } = headline(k, record)
    expect(top).toEqual(homePanel(keyRows([k], [], TODAY, { secrets: record ? [record] : [], activity: [] })).squares[0])
    expect([top.words, found, top.kept.map(({ label }) => label)]).toEqual([words, verdict, labels])
  })

  it("says where a key of a computer's own Keystore is", () => {
    const here = { ...place('prod', 'file', '/home/u/keys/prod/resend.local', 'aaaaaaaa', 'this computer'), test: said('unverified') }
    const k = key({ key: 'resend', app: 'newsletter', details: 'Sends the newsletter | the newsletter | resend.com | never | newsletter', places: [here], test: said('unverified') })
    const { words, kept } = headline(k, null)
    expect([words, kept.map(({ label, icon }) => [label, icon]), endLine(k.details).text]).toEqual(['Not tested', [['This computer', Laptop]], 'Never expires'])
    expect(placeLines(k, null)).toMatchObject([{ kind: 'In a file', how: 'On this computer', icons: [Laptop] }])
    expect(whereLine(k.places)).toBe('Files on this computer')
    expect(problems(k, null)).toEqual([])
  })

  it('leads with what the key does: its description, also one not in five parts, else its name', () => {
    const what = (details: string | null) => headline(key({ app: 'shop', details }), null).what
    expect(['Pays the shop | the shop | stripe.com | never | shop', 'just a sentence', '', null].map(what)).toEqual(['Pays the shop', 'just a sentence', 'K', 'K'])
  })
})

describe('what is wrong', () => {
  it('says nothing about a healthy key', () => {
    expect(problems(key(), secret(env('prod')))).toEqual([])
  })

  it('names the place with a different key, the environments not saved, and who refused it', () => {
    const at = '2026-12-20T12:00:00Z'
    const k = key({
      differs: true,
      places: [place('prod', 'worker', 'diary'), place('prod', 'worker', 'diary-cron'), place('prod', 'file', 'C:/k', 'bbbbbbbb', 'desktop')],
      test: { state: 'refused', at, detail: null },
    })
    expect(problems(k, secret(env('prod', 'push_failed'), env('uat', 'push_failed'), env('dev')))).toEqual([
      'One place has a different key: the file k in Live. Replace the key to make them the same.',
      'Not saved everywhere: Live and Testing. Replace the key to save it again.',
      `OpenRouter refused this key on ${dayText(new Date(at))}.`,
    ])
  })

  const file = (name: string, fingerprint: string, e = 'prod') => place(e, 'file', `C:/keys/${name}.local`, fingerprint, 'desktop')
  const said = (places: KeyPlace[], s: ApiSecret | null = null) => problems(key({ differs: true, places }), s)

  it('tells two files on one machine apart, and gives no advice on a page without the button', () => {
    expect(said([file('a', 'x'), file('b', 'y'), file('c', 'x')])).toEqual(['One place has a different key: the file b.local in Live.'])
    expect(said([file('a', 'x'), file('b', 'x'), file('c', 'y')])).toEqual(['One place has a different key: the file c.local in Live.'])
  })

  it('blames no place when nothing says which is right, or when more than one is out', () => {
    const unsure = ['Not every place in Development has the same key.']
    expect(said([file('a', 'x', 'dev'), file('b', 'y', 'dev')])).toEqual(unsure)
    expect(said([file('b', 'y', 'dev'), file('a', 'x', 'dev')])).toEqual(unsure)
    expect(said([file('a', 'x'), file('b', 'x'), file('c', 'y'), file('d', 'z')])).toEqual(['Not every place in Live has the same key.'])
  })

  it('says a delete failed, not a save, when another environment is already gone', () => {
    expect(problems(key(), secret(env('prod', 'deleted'), env('dev', 'push_failed')))).toEqual(['Not deleted everywhere: Development. Delete the key again.'])
  })

  it('knows a refused delete of a key with one environment by its last change in the activity', () => {
    const s = { ...secret(env('prod', 'push_failed')), name: 'K', appName: 'Diary' }
    const line = (action: string, state: string, at: string, name = 'K') => ({ name, appName: 'Diary', action, state, at }) as ApiActivity
    const said = (...activity: ApiActivity[]) => problems(key(), s, activity)
    const notDeleted = ['Not deleted everywhere: Live. Delete the key again.']
    const notSaved = ['Not saved everywhere: Live. Replace the key to save it again.']
    expect(said(line('test', 'ok', '3'), line('delete', 'failed', '2'), line('create', 'ok', '1'))).toEqual(notDeleted)
    expect(said(line('replace', 'failed', '2'), line('delete', 'failed', '1'))).toEqual(notSaved)
    expect(said(line('delete', 'failed', '2', 'OTHER'))).toEqual(notSaved)
  })

  it('has a word for a provider nobody noted', () => {
    expect(problems(key({ provider: null, test: { state: 'refused', at: null, detail: null } }), null)).toEqual(['The provider refused this key.'])
  })
})

describe('a place gone from Cloudflare', () => {
  const at = (e: string, kind: KeyPlace['kind'], where_at: string, on_cloudflare: KeyPlace['on_cloudflare'] = 'gone') => ({ ...place(e, kind, where_at), id: `${kind}-${e}-${where_at}`, on_cloudflare })
  const said = (...places: KeyPlace[]) => problems(key({ places }), null)
  const site = (words: string) => `The Pages project shop-site in ${words} on Cloudflare no longer has this key.`

  it('is named as the Worker or the Pages project it means, whatever its kind', () => {
    expect(said(at('prod', 'worker', 'shop-old'))).toEqual(['The Worker shop-old on Cloudflare no longer has this key.'])
    for (const kind of ['pages', 'worker', 'host'] as const) expect(said(at('prod', kind, 'shop-site (Pages secret)'))).toEqual([site('Live')])
    expect(said(at('prod', 'pages', 'shop-site'))).toEqual([site('Live')])
  })

  it('has a sentence per environment of a Pages project, and one for two places of the same Worker', () => {
    expect(said(at('prod', 'pages', 'shop-site'), at('dev', 'pages', 'shop-site'))).toEqual([site('Live'), site('Development')])
    expect(said(at('prod', 'pages', 'shop-site', 'there'), at('dev', 'pages', 'shop-site'))).toEqual([site('Development')])
    expect(said(at('prod', 'pages', 'shop-site'), at('prod', 'host', 'shop-site (Pages secret)'))).toEqual([site('Live')])
    expect(said(at('uat', 'worker', 'shop-uat'), at('dev', 'worker', 'shop-uat'))).toEqual(['The Worker shop-uat on Cloudflare no longer has this key.'])
  })

  it('comes after the sentences there were, and those stay as they are', () => {
    const wrong = (found: KeyPlace['on_cloudflare']) =>
      problems(
        key({
          differs: true,
          places: [{ ...at('prod', 'worker', 'shop-site (Pages secret)'), on_cloudflare: found }, { ...at('prod', 'worker', 'shop', 'there'), fingerprint: 'b' }, { ...at('prod', 'worker', 'cron', null), fingerprint: 'b' }],
          test: { state: 'refused', at: null, detail: null },
        }),
        null,
      )
    const before = ['One place has a different key: the Worker shop-site (Pages secret).', 'OpenRouter refused this key.']
    for (const found of ['there', null, undefined] as const) expect(wrong(found)).toEqual(before)
    expect(wrong('gone')).toEqual([...before, site('Live')])
  })
})

describe('a copy into another project', () => {
  it('is offered only for a key saved somewhere', () => {
    expect(canCopy(secret(env('prod', 'push_failed'), env('dev', 'deleted')))).toBe(false)
    expect(canCopy(secret(env('prod', 'push_failed'), env('dev')))).toBe(true)
    expect(canCopy({ ...secret(env('prod')), kind: 'pages' } as ApiSecret)).toBe(false)
  })

  it('copies and names only the environments that hold a saved key', () => {
    expect(savedEnvs(secret(env('prod'), env('uat', 'stale'), env('dev', 'push_failed')))).toEqual(['prod', 'uat'])
    expect(storeNames('chat', 'K', ['prod', 'dev'])).toBe('chat__K__PROD, chat__K__DEV')
  })
})

describe('where it is kept', () => {
  it('has one line per place, each with its environment, Live first', () => {
    const k = key({ places: [place('uat', 'worker', 'diary-uat'), place('prod', 'worker', 'diary'), place('prod', 'pages', 'site')] })
    const found = placeLines(k, secret(env('prod', 'in_cloudflare', 'works'), env('uat', 'in_cloudflare', 'refused'), env('dev')))
    expect(found.map((l) => [l.env, l.kind, l.how, l.test.state])).toEqual([
      ['prod', 'In Cloudflare', 'Read by the Worker diary', 'works'],
      ['prod', 'In Cloudflare', 'Read by the Pages project site', 'works'],
      ['uat', 'In Cloudflare', 'Read by the Worker diary-uat', 'refused'],
    ])
  })

  it('has the icon of the place on its line, and two for a file on both machines', () => {
    const icons = (kind: KeyPlace['kind'], machine: string) => placeLines(key({ places: [place('prod', kind, 'x', 'a', machine)] }), null)[0]!.icons
    expect([icons('file', 'desktop'), icons('file', 'both'), icons('host', 'desktop'), icons('worker', 'cloudflare')]).toEqual([[Monitor], [Monitor, Laptop], [Server], [Cloud]])
  })

  it('gives an old uat place that says dev the test of its own Worker', () => {
    const [line] = placeLines(key({ places: [place('dev', 'worker', 'diary-uat')] }), secret(env('uat', 'in_cloudflare', 'works')))
    expect([line!.env, line!.test.state]).toEqual(['dev', 'works'])
  })

  it('says when a place was recorded only while no test has run', () => {
    const at = '2026-12-21T12:00:00Z'
    const of = (state: string) =>
      placeLines(key({ places: [{ ...place('prod', 'file', 'C:/k'), checked_at: at }], test: { state, at: null, detail: null } as ConsoleKey['test'] }), null)[0]!.recordedAt
    expect([of('unverified'), of('works')]).toEqual([at, null])
  })

  it("says a file's machine, with the place's own test", () => {
    const own = { ...place('dev', 'file', 'C:/k', 'a', 'both'), test: { state: 'no_answer' as const, at: null, detail: null } }
    const [line] = placeLines(key({ places: [own], test: { state: 'refused', at: null, detail: null } }), null)
    expect([line!.kind, line!.how, line!.test.state]).toEqual(['In a file', 'On the laptop and the desktop', 'no_answer'])
  })
})
