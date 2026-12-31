import { Cloud, Laptop, Monitor, Server } from 'lucide-vue-next'
import { describe, expect, it } from 'vitest'
import { problems } from '../src/lib/keypage'
import { homePanel, stateCounts } from '../src/lib/home'
import { envsOf, findRows, grouped, keptIn, keyRows, projectsByKeys, testWord } from '../src/lib/keys'
import type { ConsoleApp, ConsoleKey, KeyPlace } from '../src/lib/console-types'

// What Home's keys show, without a browser: their order, the search and the projects they stand under.
const TODAY = new Date(2026, 11, 22)

const apps = [
  { slug: 'diary', name: 'Diary' },
  { slug: 'blog', name: 'Blog' },
] as ConsoleApp[]

const place = (env: string, kind: KeyPlace['kind'] = 'worker', fingerprint = 'aaaaaaaa') =>
  ({ id: `${kind}-${env}-${fingerprint}`, kind, env, fingerprint, where_at: 'x', machine: 'cloudflare', checked_at: null }) as KeyPlace

const key = (name: string, over: Partial<ConsoleKey> = {}): ConsoleKey => ({
  id: name,
  key: name,
  app: 'diary',
  provider: null,
  details: null,
  paid: false,
  envs: [],
  places: [],
  pushFailed: false,
  test: { state: 'works', at: null, detail: null },
  created_at: '',
  updated_at: '',
  differs: false,
  ...over,
})

const described = (expires: string, what = 'Pays for the model calls', readers = 'the invoice Worker') =>
  `${what} | ${readers} | openrouter.ai | ${expires} | diary`

const names = (keys: ConsoleKey[]) => keyRows(keys, apps, TODAY).map((row) => row.key.key)

describe('the order of the list', () => {
  it('puts what needs him first: refused, expiring, not saved, a different copy, then by project and name', () => {
    expect(
      names([
        key('b-fine'),
        key('differs', { differs: true }),
        key('unsaved', { pushFailed: true }),
        key('soon', { details: described('15 Jan 2027') }),
        key('refused', { places: [{ ...place('prod', 'file'), test: { state: 'refused', at: null, detail: null } }] }),
        key('z-fine', { app: 'blog' }),
        key('a-fine'),
      ]),
    ).toEqual(['refused', 'soon', 'unsaved', 'differs', 'z-fine', 'a-fine', 'b-fine'])
  })

  it('counts an expired key and one 30 days ahead as needing him, not one 31 days ahead', () => {
    expect(names([key('a-later', { details: described('22 Jan 2027') }), key('edge', { details: described('21 Jan 2027') }), key('gone', { details: described('1 Dec 2026') })])).toEqual([
      'edge',
      'gone',
      'a-later',
    ])
  })
})

describe('what a row says', () => {
  const [row] = keyRows([key('openrouter', { details: described('15 Jan 2027'), pushFailed: true, differs: true })], apps, TODAY)

  it('leads with what the key does and names the project as the projects list does', () => {
    expect(row).toMatchObject({ what: 'Pays for the model calls', project: 'Diary', expiry: { text: 'Expires in 24 days', warn: true } })
  })

  it('says both warnings in words', () => {
    expect(row!.warnings).toEqual(['Not saved everywhere', 'Not every place has the same key'])
  })

  it('blames one place only when the places say which', () => {
    const of = (...prints: string[]) =>
      keyRows([key('k', { differs: true, places: prints.map((f) => place('prod', 'file', f)) })], apps, TODAY)[0]!.warnings[0]
    expect([of('a', 'a', 'b'), of('a', 'b'), of('a', 'a', 'b', 'c')]).toEqual([
      'One place has a different key',
      'Not every place has the same key',
      'Not every place has the same key',
    ])
  })

  it('shows a description that is not in five parts whole, and the slug of a project nobody lists', () => {
    const [plain] = keyRows([key('k', { details: 'the #ops webhook', app: 'other' })], apps, TODAY)
    expect(plain).toMatchObject({ what: 'the #ops webhook', project: 'other', expiry: { text: 'Expiry not known', warn: false } })
  })

  it('marks a date that has passed', () => {
    const [gone] = keyRows([key('k', { details: described('1 Dec 2026') })], apps, TODAY)
    expect(gone!.expiry).toEqual({ text: 'Expired 21 days ago', warn: true })
  })

  it('names the test in the words agreed', () => {
    expect([testWord('works'), testWord('refused'), testWord('unverified'), testWord('no_answer')]).toEqual([
      'Works',
      'Refused',
      'Not tested',
      'The provider did not answer',
    ])
  })
})

describe('a key gone from Cloudflare', () => {
  const at = (...found: KeyPlace['on_cloudflare'][]) => found.map((on_cloudflare, i) => ({ ...place('prod'), id: String(i), where_at: `shop-${i}`, on_cloudflare }))
  const warnings = (over: Partial<ConsoleKey>) => keyRows([key('k', over)], apps, TODAY)[0]!.warnings

  it('says so once, after the warnings that were there before, and only for gone', () => {
    const gone = 'Not found on Cloudflare'
    expect([warnings({ places: at('gone') }), warnings({ places: at('gone', 'there', 'gone') })]).toEqual([[gone], [gone]])
    expect(warnings({ places: at('gone'), differs: true, pushFailed: true })).toEqual(['Not saved everywhere', 'Not every place has the same key', gone])
    expect([warnings({ places: at('there', null, undefined) }), warnings({ places: [place('prod')] }), warnings({})]).toEqual([[], [], []])
  })

  it('changes no order, no rank, no square and no number', () => {
    const list = (found: KeyPlace['on_cloudflare']) => {
      const on = (state: string) => at(found).map((p) => ({ ...p, test: { state, at: null, detail: null } }) as KeyPlace)
      return keyRows(
        [
          key('z-gone', { places: on('works') }),
          key('a-fine', { places: at('there') }),
          key('differs', { differs: true }),
          key('y-soon', { details: described('15 Jan 2027'), places: on('unverified') }),
          key('x-refused', { places: on('refused') }),
          key('b-gone', { app: 'blog', places: on('no_answer') }),
        ],
        apps,
        TODAY,
      )
    }
    const seen = (rows: ReturnType<typeof keyRows>) => {
      const panel = homePanel(rows)
      const squares = panel.squares.map(({ key: { id }, what, state, words, icons, place }) => ({ id, what, state, words, icons, place }))
      return [rows.map((row) => [row.key.id, row.rank]), squares, panel.projects.map((p) => [p.id, p.squares.map((s) => s.key.id)]), panel.legend, stateCounts(panel)]
    }
    expect(list('gone').filter((row) => row.warnings.includes('Not found on Cloudflare'))).toHaveLength(4)
    expect(seen(list('gone'))).toEqual(seen(list(undefined)))
  })
})

describe('environments and where a key is kept', () => {
  it('reads uat as Testing, as the place records it, though the list of the key calls it dev', () => {
    expect(envsOf(key('k', { envs: ['prod', 'dev'], places: [place('uat'), place('prod')] }))).toEqual(['prod', 'uat'])
  })

  it('keeps an environment that has no place yet', () => {
    expect(envsOf(key('k', { envs: ['prod', 'dev'], places: [place('prod')] }))).toEqual(['prod', 'dev'])
  })

  const on = (machine: string, kind: KeyPlace['kind'] = 'file', env = 'prod') => ({ ...place(env, kind), machine })
  const labels = (...places: KeyPlace[]) => keptIn(key('k', { places })).map((kept) => kept.label)

  it('says each place once', () => {
    expect(labels(on('desktop', 'file', 'dev'), on('desktop'))).toEqual(['Desktop'])
    expect(labels(place('prod', 'worker'), place('dev', 'pages'), on('desktop'))).toEqual(['Cloudflare', 'Desktop'])
    expect(labels(on('both', 'env_file'))).toEqual(['Desktop', 'Laptop'])
    expect(labels(on('both', 'env_file'), on('laptop'))).toEqual(['Desktop', 'Laptop'])
    expect(labels()).toEqual([])
  })

  it('calls a file on any other machine, and a host whatever its machine says, another server', () => {
    for (const other of [on('nas'), on('desktop', 'host'), on('both', 'host')]) expect(labels(other)).toEqual(['Another server'])
  })

  it('keeps one order and gives each place its own icon, however the places are listed', () => {
    const places = [on('nas'), on('laptop'), on('desktop'), place('prod', 'worker')]
    const all = [['cloudflare', 'Cloudflare', Cloud], ['desktop', 'Desktop', Monitor], ['laptop', 'Laptop', Laptop], ['server', 'Another server', Server]]
    for (const listed of [places, [...places].reverse()]) expect(keptIn(key('k', { places: listed })).map(({ id, label, icon }) => [id, label, icon])).toEqual(all)
  })
})

describe('search', () => {
  const rows = keyRows(
    [
      key('OPENROUTER', { details: described('never'), provider: 'openrouter' }),
      key('HITPAY_API_KEY', { app: 'blog', details: 'Takes card payments', provider: 'hitpay' }),
    ],
    apps,
    TODAY,
  )
  const found = (query: string) => findRows(rows, query).map((row) => row.key.key)

  it.each([
    ['model calls', ['OPENROUTER']],
    ['hitpay_api', ['HITPAY_API_KEY']],
    ['blog', ['HITPAY_API_KEY']],
    ['openrouter invoice', ['OPENROUTER']],
    ['  CARD   blog ', ['HITPAY_API_KEY']],
    ['card diary', []],
  ])('finds %j by what it does, name, project, provider and who reads it', (query, expected) => {
    expect(found(query)).toEqual(expected)
  })

  it('finds an accented word typed plain, and a description pasted with its bars', () => {
    const [cafe] = [keyRows([key('k', { details: described('never', 'Books the café tables') })], apps, TODAY)]
    const hits = (query: string) => findRows(cafe, query).length
    expect([hits('cafe'), hits('CAFÉ'), hits('the café tables | the invoice Worker | openrouter.ai | never'), hits('tables|invoice')]).toEqual([1, 1, 1, 1])
  })

  it('does not search where the key was made or who owns it', () => {
    expect(found('openrouter.ai')).toEqual([])
  })

})

describe('the projects', () => {
  it('lists the projects with most keys first, then by name', () => {
    const rows = keyRows([key('a', { app: 'zed' }), key('b', { app: 'zed' }), key('c', { app: 'blog' }), key('d')], apps, TODAY)
    expect(projectsByKeys(rows)).toEqual([
      { id: 'zed', name: 'zed' },
      { id: 'blog', name: 'Blog' },
      { id: 'diary', name: 'Diary' },
    ])
  })

  it('stand over the rows found, in the order they have without a search, and one with none found is left out', () => {
    const rows = keyRows([key('a', { app: 'zed' }), key('b-pay', { app: 'zed' }), key('c-pay', { app: 'blog' }), key('d-pay', { app: 'blog' }), key('e-pay', { app: 'blog' }), key('f')], apps, TODAY)
    const shown = (query: string) => grouped(rows, findRows(rows, query)).map((p) => [p.name, p.rows.map((r) => r.key.key)])
    expect(shown('')).toEqual([['Blog', ['c-pay', 'd-pay', 'e-pay']], ['zed', ['a', 'b-pay']], ['Diary', ['f']]])
    expect(shown('pay')).toEqual([['Blog', ['c-pay', 'd-pay', 'e-pay']], ['zed', ['b-pay']]])
    expect(shown('f diary')).toEqual([['Diary', ['f']]])
    expect(shown('nothing like it')).toEqual([])
  })
})

// `One place` may be said only when every other place that shows a fingerprint agrees. Every mix of up to 5 places.
describe('which place differs, every mix', () => {
  const mixed = (prints: (string | null)[]) =>
    key('k', {
      differs: new Set(prints.filter(Boolean)).size > 1,
      places: prints.map((fingerprint, i) => ({ ...place('prod', 'file'), id: String(i), where_at: `C:/k/f${i}.local`, machine: 'desktop', fingerprint })),
    })
  const mixes = (n: number): (string | null)[][] => (n ? mixes(n - 1).flatMap((m) => ['a', 'b', 'c', null].map((f) => [...m, f])) : [[]])
  const truth = (prints: (string | null)[]) => {
    const held = prints.flatMap((f, i) => (f ? [{ f, i }] : []))
    if (new Set(held.map((h) => h.f)).size < 2) return [[], []]
    const alone = held.length > 2 && held.find((h) => new Set(held.filter((x) => x !== h).map((x) => x.f)).size === 1)
    return alone
      ? [[`One place has a different key: the file f${alone.i}.local in Live.`], ['One place has a different key']]
      : [['Not every place in Live has the same key.'], ['Not every place has the same key']]
  }

  it('says one place only when all the others agree', () => {
    const wrong = [1, 2, 3, 4, 5].flatMap(mixes).filter((m) => JSON.stringify([problems(mixed(m), null), keyRows([mixed(m)], [])[0]!.warnings]) !== JSON.stringify(truth(m)))
    expect(wrong.map((m) => m.join(','))).toEqual([])
  })
})

describe('a failed delete in the list', () => {
  const secrets = [{ id: 'k', name: 'K', appName: 'Diary', envs: [{ env: 'prod', state: 'push_failed' }] }]
  const line = (action: string, state: string) => ({ name: 'K', appName: 'Diary', action, state, at: '2026-12-21T10:00:00Z' })
  const warnings = (activity: unknown[]) => keyRows([key('k', { pushFailed: true })], apps, TODAY, { secrets, activity } as never)[0]!.warnings

  it('says not deleted, and not saved for a failed save', () => {
    expect([warnings([line('delete', 'failed')]), warnings([line('replace', 'failed')])]).toEqual([['Not deleted everywhere'], ['Not saved everywhere']])
  })
})
