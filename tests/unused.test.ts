import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { nextTick } from 'vue'
import worker, { listing } from '../worker/index'
import type { ApiActivity, ApiSecret, ApiTokenMinted } from '../shared/types'
import type { ConsoleKey, KeyPlace } from '../src/lib/console-types'
import { homePanel, stateCounts } from '../src/lib/home'
import { openAt } from '../src/lib/inview'
import { keyRows } from '../src/lib/keys'
import { alive, laptop, NOT_CONFIRMED, NOT_REACHED } from '../src/lib/laptop'
import { poll } from '../src/lib/requests'
import { saves } from '../src/lib/saving'
import { follow, go, openKey, refresh, state } from '../src/lib/store'
import { unused, unusedHeading, unusedRows } from '../src/lib/unused'
import { waiting } from '../src/lib/waiting'

// The box of keys nothing uses: which keys, what a row says, and its delete against the real Worker. Made-up keys only.
vi.mock('vue-sonner', () => ({ toast: Object.assign(() => {}, { success: () => {}, error: () => {} }) }))

const SITE = 'http://keystore.test'
const LAPTOP = 'http://127.0.0.1:47802'
const HEADERS = { 'content-type': 'application/json', origin: SITE }
const LATER = "nothing today, kept for the shop's full report"
const about = (reads: string, what = 'Old mail key') => `${what} | ${reads} | resend.com | never | example-web`

describe('which keys are in the box', () => {
  const place = (over: Partial<KeyPlace> = {}): KeyPlace => ({ id: 'p', kind: 'worker', where_at: 'example-web', machine: 'cloudflare', env: 'prod', fingerprint: null, checked_at: null, ...over })
  const FILE = place({ id: 'f', kind: 'file', where_at: 'C:/keys/k.local', machine: 'desktop' })
  const key = (details: string | null, over: Partial<ConsoleKey> = {}): ConsoleKey => ({
    id: 'k', key: 'OLD_KEY', app: 'example-web', provider: null, details, paid: false, envs: ['prod'], places: [place()], pushFailed: false,
    test: { state: 'unverified', at: null, detail: null }, created_at: '', updated_at: '', differs: false, ...over,
  })
  const secret = (one: ConsoleKey) => ({ id: one.id, name: one.key, envs: [{ env: 'prod', state: 'in_cloudflare', test: one.test }] }) as unknown as ApiSecret
  const rowsOf = (one: ConsoleKey, secrets = [secret(one)]) =>
    unusedRows(keyRows([one], [{ slug: 'example-web', name: 'Example Web' }] as never, new Date(), { secrets, activity: [] }), secrets)
  const boxed = (one: ConsoleKey, secrets?: ApiSecret[]) => rowsOf(one, secrets).length === 1

  it.each(['nothing', 'Nothing', 'NOTHING', 'nothing yet', LATER])('takes one read by "%s"', (reads) => expect(boxed(key(about(reads)))).toBe(true))

  it.each<[string, string | null]>([
    ['the shop', about('the shop')],
    ['not known', about('not known')],
    ['the word later in the part', about('the shop, else nothing')],
    ['no description', null],
    ['an empty one', ''],
    ['the word as the third part', 'Old mail key | the shop | nothing | never | example-web'],
    ['fewer parts', 'Old mail key | nothing'],
    ['more parts', about('nothing') + ' | more'],
  ])('leaves out %s', (_, details) => expect(boxed(key(details))).toBe(false))

  it.each(['refused', 'unverified', 'no_answer'] as const)('does not take a %s test for a sign', (verdict) => {
    expect(boxed(key(about('the shop'), { test: { state: verdict, at: null, detail: null } }))).toBe(false)
  })

  it('leaves out a key that this delete would not remove whole', () => {
    expect(boxed(key(about('nothing'), { places: [place(), FILE] }))).toBe(false)
    expect(boxed(key(about('nothing'), { places: [FILE] }), [])).toBe(false)
    expect(boxed(key(about('nothing'), { places: [place()] }), [])).toBe(false)
  })

  it('says what the key is, where it is, and why it is kept', () => {
    const said = (reads: string) => rowsOf(key(about(reads))).map(({ what, under, kept, named }) => [what, under, kept, named])[0]
    expect(said('nothing today, kept for the full report')).toEqual(['Old mail key', 'Example Web, Cloudflare', 'nothing today, kept for the full report', 'Old mail key, Example Web'])
    for (const reads of ['nothing', 'Nothing', 'nothing.']) expect(said(reads)![2]).toBeNull()
    expect(rowsOf(key(about('nothing', '')))[0]!.what).toBe('OLD_KEY')
  })

  it('has a heading for one and for more', () => {
    expect([1, 3].map(unusedHeading)).toEqual(['Nothing uses this key', 'Nothing uses these 3 keys'])
  })
})

describe('deleting from the box', () => {
  const calls: { method: string; url: string; body: string }[] = []
  type Net = (url: string, method: string, go: () => Promise<Response>) => Promise<Response>
  let net: Net | null
  /** The made-up laptop: what its door answers to a call. */
  let desk: (path: string, body: any) => Promise<Response>
  let token = ''

  async function door(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = HEADERS) {
    const response = await worker.fetch(new Request(SITE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
    return { status: response.status, body: (await response.json()) as any }
  }
  async function agent(path: string, body: unknown) {
    token ||= ((await door('/api/tokens', 'POST', { name: 'box' })).body as ApiTokenMinted).token
    const out = await door(path, 'POST', body, { ...HEADERS, authorization: 'Bearer ' + token })
    expect(out.status, JSON.stringify(out.body)).toBeLessThan(300)
    return out.body
  }
  const add = async (name: string, reads = 'nothing', over: Record<string, unknown> = {}): Promise<string> =>
    (await agent('/api/agent/secrets', { appId: 'app_shop_web', name, envs: ['prod'], value: 'made-up-value-' + name, details: about(reads, name), ...over })).secret.id
  const box = () => unusedRows(keyRows(state.keys, state.apps, new Date(), state.data), state.data?.secrets ?? [])
  const ids = () => box().map((row) => row.key.id)
  const squares = () => homePanel(keyRows(state.keys, state.apps, new Date(), state.data)).squares.map((one) => one.key.id)
  const start = (id: string) => {
    const row = box().find((one) => one.key.id === id)!
    unused.open(id)
    return unused.remove(row)
  }
  const removes = () => calls.filter((c) => c.method !== 'GET')
  const listed = async () => ((await door('/api/keys')).body.keys as ConsoleKey[]).map((key) => key.id)
  const failReads: Net = async (_, method, go) => {
    if (method === 'GET') throw new TypeError('no network')
    return go()
  }
  const lost = (reaches: boolean, reads = true): Net => async (_, method, go) => {
    if (method === 'GET' && reads) return go()
    if (method !== 'GET' && reaches) await go()
    throw new TypeError('no network')
  }

  beforeAll(() => void (listing.waitMs = 0))
  beforeEach(async () => {
    token = ''
    net = null
    desk = async () => Response.json({ ok: true })
    laptop.canDelete = false
    unused.reset()
    waiting.reset()
    Object.assign(state, { data: null, keys: [] })
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      calls.push({ method, url: input, body: String(init.body ?? '') })
      if (input.startsWith(LAPTOP)) return desk(input.slice(LAPTOP.length), JSON.parse(String(init.body)))
      const go = () => worker.fetch(new Request(SITE + input, { ...init, headers: HEADERS }), env)
      return net ? net(input, method, go) : go()
    })
    await poll()
  })
  afterEach(() => vi.unstubAllGlobals())
  const load = async () => {
    await refresh()
    calls.length = 0
  }

  it('sends one delete with the name, after the second press, and leaves the other row', async () => {
    const [a, b] = [await add('OLD_A'), await add('OLD_B', LATER)]
    await add('USED', 'the shop')
    await load()
    expect(ids()).toEqual([a, b])
    const row = box()[0]!
    // Without the first press there is no second.
    await unused.remove(row)
    unused.open(a)
    unused.open(b)
    expect([a, b].map(unused.phase)).toEqual(['shut', 'open'])
    unused.shut()
    await unused.remove(row)
    expect(calls).toEqual([])
    await start(a)
    expect(removes()).toEqual([{ method: 'DELETE', url: `/api/secrets/${a}`, body: '{"confirm":"OLD_A"}' }])
    expect(await listed()).not.toContain(a)
    expect(ids()).toEqual([b])
    expect(squares()).toHaveLength(2)
    expect((state.data!.activity as ApiActivity[]).filter((line) => line.action === 'delete')).toMatchObject([{ name: 'OLD_A', state: 'ok' }])
  })

  it('takes a refused key off the cards and the count as well', async () => {
    const id = await add('OLD_A', 'nothing', { test: { state: 'refused', detail: 'said no' } })
    await load()
    await nextTick()
    expect([waiting.cards.length, waiting.needing.value, ids()]).toEqual([1, 1, [id]])
    await start(id)
    await nextTick()
    expect([waiting.cards.length, waiting.needing.value, ids()]).toEqual([0, 0, []])
  })

  it('keeps the row with a sentence when Cloudflare did not delete it, and can try again', async () => {
    const id = await add('OLD_A')
    await load()
    await env.DB.exec("CREATE TRIGGER refuse BEFORE DELETE ON mock_bindings BEGIN SELECT RAISE(ABORT, 'no'); END;")
    await start(id)
    await env.DB.exec('DROP TRIGGER refuse')
    expect([ids(), unused.phase(id)]).toEqual([[id], 'shut'])
    expect(unused.fault(id)).toMatch(/^Live: /)
    await start(id)
    expect(ids()).toEqual([])
  })

  it('is done when only the read after it failed, and the square goes with the next one', async () => {
    const id = await add('OLD_A')
    await load()
    net = failReads
    await start(id)
    expect([ids(), squares()]).toEqual([[], [id]])
    net = null
    await refresh(true)
    expect([ids(), squares()]).toEqual([[], []])
  })

  it('reads again when the answer was lost: gone is done', async () => {
    const id = await add('OLD_A')
    await load()
    net = lost(true)
    await start(id)
    expect([ids(), unused.fault(id), removes().length]).toEqual([[], null, 1])
  })

  it('reads again when the answer was lost: still there is failed', async () => {
    const id = await add('OLD_A')
    await load()
    net = lost(false)
    await start(id)
    expect([ids(), unused.fault(id), unused.phase(id)]).toEqual([[id], 'Keystore could not be reached', 'shut'])
  })

  it('does not believe a read that ran beside the delete', async () => {
    const id = await add('OLD_A')
    await load()
    net = async (_, method, go) => {
      if (method === 'GET') return go()
      await refresh(true)
      await go()
      throw new TypeError('no network')
    }
    await start(id)
    expect([ids(), unused.fault(id)]).toEqual([[], null])
  })

  it('claims neither when nothing answers, and the next press ends it', async () => {
    const id = await add('OLD_A')
    await load()
    net = lost(true, false)
    await start(id)
    expect([ids(), unused.fault(id)]).toEqual([[id], 'It is not known how the delete ended, because Keystore did not answer.'])
    // Also when only the delete's own answer comes through: the Worker says that the key is gone.
    net = failReads
    await start(id)
    expect(ids()).toEqual([])
  })

  it('sends nothing for a second press while it runs, also after the box was hidden', async () => {
    const id = await add('OLD_A')
    await load()
    let let_go!: () => void
    const held = new Promise<void>((resolve) => (let_go = resolve))
    net = async (_, method, go) => {
      if (method !== 'GET') await held
      return go()
    }
    const first = start(id)
    // Hiding the box shuts what is open, and nothing else.
    unused.shut()
    expect(unused.phase(id)).toBe('runs')
    await start(id)
    expect(removes()).toHaveLength(1)
    let_go()
    await first
    expect(ids()).toEqual([])
  })

  it('leaves out a key with a file place, and a file key saved to Cloudflare later', async () => {
    const id = await add('OLD_A')
    await env.DB.prepare("INSERT INTO places (id, secret_id, kind, where_at, machine, env, checked_at) VALUES ('p1', ?, 'file', 'C:/keys/OLD_A.local', 'desktop', 'prod', '2026-12-24')").bind(id).run()
    await agent('/api/agent/keys/facts', {
      app: 'shop-web', key: 'OLD_FILE', env: 'prod', details: about('nothing'), length: 20,
      places: [{ kind: 'file', where_at: 'C:\\Users\\anna\\keys\\prod\\OLD_FILE.local', machine: 'desktop', env: 'prod', fingerprint: 'aaaaaaaa' }],
    })
    await load()
    expect(state.keys).toHaveLength(2)
    expect(ids()).toEqual([])
  })

  it('sends the focus to the next row, else to the search box after a delete and to the heading without one', async () => {
    const [a, b, c] = [await add('OLD_A'), await add('OLD_B'), await add('OLD_C')]
    await load()
    expect(unused.next([a, b, c], a, [b, c])).toEqual({ row: b })
    expect(unused.next([a, b, c], a, [c])).toEqual({ row: c })
    expect(unused.next([a, b, c], c, [a, b])).toBe('heading')
    let during: unknown
    net = async (_, method, go) => {
      // The read lists the rows without it before the delete has ended here.
      if (method !== 'GET') during = unused.next([a, b, c], c, [a, b])
      return go()
    }
    await start(c)
    expect([during, unused.next([a, b, c], c, [a, b])]).toEqual(['search', 'search'])
  })

  describe('a key in files, by the laptop', () => {
    const FILE_KEY = 'Discord bot token 4 for Shop | nothing yet | Discord | never | shop'
    const path = (envName: string, name = 'discord-bot') => `C:\\Users\\anna\\keys\\${envName}\\${name}.local`
    const place = (envName: string, over: Record<string, unknown> = {}) => ({ kind: 'file', machine: 'desktop', where_at: path(envName), env: envName, fingerprint: 'aaaaaaaa', ...over })
    const facts = async (places: unknown[] = [place('prod')], over: Record<string, unknown> = {}): Promise<string> =>
      (await agent('/api/agent/keys/facts', { app: 'shop', key: 'discord-bot', env: 'prod', details: FILE_KEY, length: 20, places, ...over })).id
    const read = async (route: string) => (await door(route, 'GET', undefined, { ...HEADERS, authorization: 'Bearer ' + token })).body
    const all = async (sql: string) => (await env.DB.prepare(sql).all<Record<string, any>>()).results
    const keyNow = (id: string) => state.keys.find((key) => key.id === id)
    const toLaptop = () => calls.filter((call) => call.url === LAPTOP + '/console/delete')

    type Order = { id: string; places: { where_at: string; env: string }[] }
    /** Reads the order and reports, as the real one: `gone` are the environments whose file it removed. */
    const carriesOut = (answer: unknown = { ok: true }, gone = ['dev', 'prod'], before?: () => Promise<unknown>) => async (route: string, body: any) => {
      if (route === '/console/alive') return Response.json({ ok: true, can: ['delete'] })
      const order: Order = await read('/api/agent/deletes/' + body.delete_id)
      expect(order).toMatchObject({ open: true })
      await before?.()
      const error = (answer as { error?: string }).error ?? null
      await agent(`/api/agent/deletes/${order.id}/result`, { gone: order.places.filter((one) => gone.includes(one.env)).map(({ where_at, env: of }) => ({ where_at, env: of })), error })
      if (answer === 'lost') throw new TypeError('no network')
      return Response.json(answer)
    }
    const off = async () => {
      throw new TypeError('no network')
    }
    /** Home as it opens, with a laptop that can delete. */
    const home = async (does = carriesOut()) => {
      desk = does
      await load()
      await alive(true)
    }
    const counts = () => {
      const panel = homePanel(keyRows(state.keys, state.apps, new Date(), state.data))
      return [...panel.legend.map(({ label, keys }) => [label, keys]), ...stateCounts(panel).map((one) => [one.state, one.keys])]
    }

    it('goes the whole way: the file, the row, the square, the counts, one line in History', async () => {
      const id = await facts()
      await facts([place('prod', { where_at: path('prod', 'other') })], { key: 'other', details: about('the shop') })
      await home()
      expect(box().map(({ what, under, kept }) => [what, under, kept])).toEqual([['Discord bot token 4 for Shop', 'Shop, file on the desktop', 'nothing yet']])
      expect(counts()).toEqual([['Desktop', 2], ['works', 0], ['untested', 2], ['refused', 0]])
      let under = false
      desk = carriesOut({ ok: true }, ['prod'], async () => (under = saves.running()))
      await start(id)
      expect(under).toBe(true)
      expect([ids(), squares().includes(id)]).toEqual([[], false])
      expect(counts()).toEqual([['Desktop', 1], ['works', 0], ['untested', 1], ['refused', 0]])
      expect(((await door('/api/bootstrap')).body.activity as ApiActivity[]).filter((line) => line.action === 'delete')).toMatchObject([{ name: 'discord-bot', env: 'prod', state: 'ok' }])
      expect((await read('/api/agent/keys')).keys.map((key: any) => key.name)).toEqual(['other'])
      const [order] = await all('SELECT id FROM deletes')
      expect(calls.filter((call) => call.url.startsWith(LAPTOP)).map((call) => call.body)).toEqual(['{"visible":true}', '{"visible":true}', JSON.stringify({ delete_id: order!.id })])
    })

    it.each<[string, () => Promise<Response>]>([
      ['ok alone', async () => Response.json({ ok: true })],
      ['nothing in it', async () => new Response('{}')],
      ['text', async () => new Response('fine')],
      ['null', async () => new Response('null')],
      ['an empty list', async () => Response.json({ ok: true, can: [] })],
      ['a word in place of the list', async () => Response.json({ ok: true, can: 'delete' })],
      ['an error', async () => Response.json({ can: ['delete'] }, { status: 500 })],
      ['no answer', off],
    ])('is in the box only while the laptop can delete: %s', async (_, answer) => {
      const cloud = await add('OLD_A')
      const id = await facts()
      await home(answer)
      expect(ids()).toEqual([cloud])
      desk = carriesOut()
      await alive(true)
      expect(ids().sort()).toEqual([cloud, id].sort())
      desk = answer
      await alive(false)
      expect(ids()).toEqual([cloud])
    })

    it('does not let an older question that was answered late decide', async () => {
      await home()
      let fail!: () => void
      desk = () => new Promise((_, reject) => (fail = () => reject(new TypeError('no network'))))
      const slow = alive(true)
      desk = carriesOut()
      await alive(true)
      fail()
      await slow
      expect(laptop.canDelete).toBe(true)
    })

    it('stays open through a laptop that does not answer, and leaves when he shuts it', async () => {
      const [id, other] = [await facts(), await facts([place('prod', { where_at: path('prod', 'other') })], { key: 'other' })]
      await home()
      unused.open(id)
      desk = off
      await alive(true)
      expect([ids(), unused.phase(id)]).toEqual([[id], 'open'])
      desk = carriesOut()
      await alive(true)
      expect([ids(), unused.phase(id)]).toEqual([[id, other], 'open'])
      desk = off
      await alive(true)
      unused.shut()
      expect(ids()).toEqual([])
      expect(unused.next([id, other], id, [])).toBe('heading')
      expect([await all('SELECT * FROM deletes'), toLaptop()]).toEqual([[], []])
    })

    it('says that nothing was deleted when the laptop is off, until he leaves Home, and works after that', async () => {
      const id = await facts()
      await home()
      unused.open(id)
      desk = off
      await alive(true)
      await unused.remove(box()[0]!)
      expect([ids(), unused.phase(id), unused.fault(id)]).toEqual([[id], 'shut', NOT_REACHED])
      expect(keyNow(id)!.places).toHaveLength(1)
      // Hiding the box is not leaving Home.
      unused.shut()
      expect(ids()).toEqual([id])
      unused.leave()
      expect(ids()).toEqual([])

      expect(toLaptop()).toEqual([])
      const [first] = await all('SELECT id FROM deletes')
      await env.DB.prepare('UPDATE deletes SET expires_at = ?').bind(new Date(Date.now() - 1).toISOString()).run()
      desk = carriesOut()
      await alive(true)
      await start(id)
      expect(ids()).toEqual([])
      const sent = toLaptop().map((call) => JSON.parse(call.body).delete_id)
      expect(sent).toHaveLength(1)
      expect(sent[0]).not.toBe(first!.id)
    })

    it.each<[string, unknown[], Record<string, unknown>]>([
      ['a file on the laptop too', [place('prod'), place('dev', { machine: 'laptop' })], {}],
      ['a file on both', [place('prod', { machine: 'both' })], {}],
      ['a .env', [place('prod', { kind: 'env_file' })], {}],
      ['a host', [place('prod', { kind: 'host', machine: 'vps' })], {}],
      ['a file without a fingerprint', [place('prod', { fingerprint: undefined })], {}],
      ['no place', [], {}],
      ['a reader', [place('prod')], { details: about('the shop') }],
    ])('leaves out one with %s', async (_, places, over) => {
      await facts(places, over)
      await home()
      expect([state.keys.length, laptop.canDelete, ids()]).toEqual([1, true, []])
    })

    describe('that another key is in too', () => {
      const blog = (places: unknown[] = [place('prod')], details = about('the blog server, every day')) => facts(places, { app: 'blog', details })

      it.each<[string, unknown[]]>([
        ['at the same path', [place('prod')]],
        ['in other letters', [place('prod', { where_at: 'c:\\users\\Anna\\KEYS\\prod\\discord-bot.local' })]],
        ['with the other slash', [place('prod', { where_at: path('prod').replaceAll('\\', '/') })]],
        ['on both machines', [place('prod', { machine: 'both' })]],
        ["from the user's folder", [place('prod', { where_at: '~/keys/prod/discord-bot.local' })]],
        ['as Git Bash writes it', [place('prod', { where_at: '/c/Users/anna/keys/prod/discord-bot.local' })]],
        ['as Linux on Windows writes it', [place('prod', { where_at: '/mnt/c/Users/anna/keys/prod/discord-bot.local' })]],
        ['with a dot in it', [place('prod', { where_at: 'C:/Users/anna/./keys/prod/discord-bot.local' })]],
        ['by way of another folder', [place('prod', { where_at: 'C:/Users/anna/keys/dev/../prod/discord-bot.local' })]],
        ['with a doubled slash', [place('prod', { where_at: '/c/Users/anna//keys/prod/discord-bot.local' })]],
        ['with a doubled backslash', [place('prod', { where_at: 'C:\\Users\\anna\\\\keys\\prod\\discord-bot.local' })]],
        ['on the machine in other letters', [place('prod', { machine: 'Desktop' })]],
      ])('is not in the box: %s', async (_, places) => {
        await facts([place('dev'), place('prod')])
        await blog(places)
        await home()
        expect([state.keys.length, laptop.canDelete, ids()]).toEqual([2, true, []])
      })

      it('offers neither of two that nothing uses', async () => {
        await facts()
        await blog([place('prod')], about('nothing'))
        await home()
        expect([state.keys.length, ids()]).toEqual([2, []])
      })

      it.each<[string, unknown[]]>([
        ['on the laptop', [place('prod', { machine: 'laptop' })]],
        ["in another folder of the user's", [place('prod', { where_at: '~/keys/dev/discord-bot.local' })]],
      ])('is in the box beside one of the same name %s', async (_, places) => {
        const id = await facts()
        await blog(places)
        await home()
        expect(ids()).toEqual([id])
      })

      it("shows the Worker's sentence when the page did not know", async () => {
        const id = await facts()
        await home()
        await blog()
        await start(id)
        expect([ids(), unused.fault(id), toLaptop()]).toEqual([[id], 'Blog has its key in the same file, so the file stays.', []])
        expect(await all('SELECT * FROM deletes')).toEqual([])
      })
    })

    describe('that Cloudflare holds too', () => {
      const NAME = 'DISCORD_BOT'
      const key = () => facts([place('prod', { where_at: path('prod', NAME) })], { app: 'shop-api', key: NAME })
      async function save(listed: boolean) {
        const { id } = await agent('/api/agent/requests', { app: 'shop-api', key: NAME, env: 'prod', where: 'cloudflare', why: 'It is needed.', details: FILE_KEY })
        if (!listed) await env.DB.exec('CREATE TRIGGER unlisted AFTER INSERT ON mock_bindings BEGIN DELETE FROM mock_bindings; END;')
        await door(`/api/requests/${id}/save`, 'POST', { values: { [NAME]: 'made-up-value-123456' } })
        await env.DB.exec('DROP TRIGGER IF EXISTS unlisted')
      }

      it.each([[true, 2, false], [false, 1, true]])('is not in the box, listed %s', async (listed, places, pushFailed) => {
        const id = await key()
        await save(listed)
        await home()
        expect(keyNow(id)).toMatchObject({ where: 'file', pushFailed })
        expect(keyNow(id)!.places).toHaveLength(places)
        expect(ids()).toEqual([])
      })

      it.each([true, false])("shows the Worker's sentence when the page did not know, listed %s", async (bound) => {
        const id = await key()
        await home()
        await save(bound)
        await start(id)
        expect(unused.fault(id)).toMatch(/^Cloudflare may hold this key too/)
        // The sentence outlives the read that tells the page.
        await refresh(true)
        expect(ids()).toEqual([id])
        unused.leave()
        expect(ids()).toEqual([])
        expect([toLaptop(), await all('SELECT * FROM deletes'), await listed(), (await all('SELECT * FROM mock_store')).length]).toEqual([[], [], [id], 1])
      })

      it('says that it was changed when that save came after the press and no file is left', async () => {
        const id = await key()
        await home(carriesOut({ ok: true }, ['prod'], () => save(true)))
        await start(id)
        expect([ids(), unused.fault(id)]).toEqual([[id], 'The key was changed meanwhile, so it stays.'])
        expect(keyNow(id)!.places).toMatchObject([{ kind: 'worker' }])
      })
    })

    it('waits for a save that runs', async () => {
      const id = await facts()
      await home()
      const ask = (await agent('/api/agent/requests', { app: 'shop', key: 'discord-bot', env: 'prod', where: 'file', why: 'It is needed.', details: FILE_KEY })).id
      await agent(`/api/agent/requests/${ask}/progress`, { done: 0, steps: ['Storing'] })
      await start(id)
      expect([ids(), unused.fault(id), toLaptop()]).toEqual([[id], 'This key is being saved right now: try again in a few minutes.', []])
      await agent(`/api/agent/requests/${ask}/result`, { state: 'saved', result: { length: 20, fingerprint: 'bbbbbbbb', tested: 'no test' }, places: [place('prod', { fingerprint: 'bbbbbbbb' })] })
      await refresh(true)
      await start(id)
      expect([ids(), await listed()]).toEqual([[], []])
    })

    it('keeps the row with the file that is left and why, and the next order names only that', async () => {
      const id = await facts([place('dev'), place('prod')])
      await home(carriesOut({ ok: false, error: 'The prod file is open in another program.' }, ['dev']))
      await start(id)
      expect([ids(), unused.phase(id), unused.fault(id)]).toEqual([[id], 'shut', 'The prod file is open in another program.'])
      expect(keyNow(id)!.places.map((one) => one.where_at)).toEqual([path('prod')])
      desk = carriesOut()
      await start(id)
      expect(ids()).toEqual([])
      const orders = await all('SELECT id, places FROM deletes ORDER BY at, rowid')
      expect(orders.map((one) => JSON.parse(one.places).map((of: any) => of.env))).toEqual([['dev', 'prod'], ['prod']])
      expect(orders[0]!.id).not.toBe(orders[1]!.id)
    })

    it('says that the key was changed when a replace landed after the press', async () => {
      const id = await facts()
      await home(carriesOut({ ok: true }, ['prod'], () => facts([place('prod', { fingerprint: 'bbbbbbbb' })])))
      await start(id)
      expect([ids(), unused.fault(id)]).toEqual([[id], 'The key was changed meanwhile, so it stays.'])
      expect(keyNow(id)!.places).toMatchObject([{ fingerprint: 'bbbbbbbb' }])
    })

    it("believes the list when the laptop's answer was lost", async () => {
      const id = await facts()
      await home(carriesOut('lost'))
      await start(id)
      expect([ids(), unused.fault(id), await listed()]).toEqual([[], null, []])
    })

    it('does not say that nothing was deleted when one of two files went and the answer was lost', async () => {
      const id = await facts([place('dev'), place('prod')])
      await home(carriesOut('lost', ['dev']))
      await start(id)
      expect([ids(), unused.fault(id)]).toEqual([[id], NOT_CONFIRMED])
    })

    it('does not say that nothing was deleted once the laptop may have the order, which it then finishes', async () => {
      const id = await facts()
      let order = ''
      await home(async (route, body) => {
        if (route === '/console/alive') return Response.json({ ok: true, can: ['delete'] })
        order = (await read('/api/agent/deletes/' + body.delete_id)).id
        throw new TypeError('connection reset')
      })
      await start(id)
      expect([ids(), unused.fault(id)]).toEqual([[id], NOT_CONFIRMED])
      // Pressed again while the laptop is away: it is the same order, which the laptop still has.
      desk = off
      await start(id)
      expect([ids(), unused.fault(id), (await all('SELECT id FROM deletes')).length, toLaptop().length]).toEqual([[id], NOT_CONFIRMED, 1, 1])
      await agent(`/api/agent/deletes/${order}/result`, { gone: [{ where_at: path('prod'), env: 'prod' }], error: null })
      await refresh(true)
      expect([ids(), await listed()]).toEqual([[], []])
    })

    it('says so of an order that was open before this page, and not of one it never handed over', async () => {
      const [id, other] = [await facts(), await facts([place('prod', { where_at: path('prod', 'other') })], { key: 'other' })]
      await home()
      await door(`/api/keys/${other}/delete`, 'POST')
      const pressOff = async (key: string) => {
        desk = carriesOut()
        await alive(true)
        unused.open(key)
        desk = off
        await unused.remove(box().find((row) => row.key.id === key)!)
        return unused.fault(key)
      }
      expect([await pressOff(id), await pressOff(id), await pressOff(other)]).toEqual([NOT_REACHED, NOT_REACHED, NOT_CONFIRMED])
      expect(toLaptop()).toEqual([])
    })

    it.each<[string, () => Promise<Response>, string]>([
      ['no answer in time', async () => { throw new DOMException('late', 'TimeoutError') }, NOT_CONFIRMED],
      ['an older program', async () => new Response('not found', { status: 404 }), NOT_CONFIRMED],
      ['an answer without ok', async () => new Response('{}'), NOT_CONFIRMED],
      ['no without a reason', async () => Response.json({ ok: false }), NOT_CONFIRMED],
      ['no with one', async () => Response.json({ ok: false, error: 'The desktop is off.' }, { status: 502 }), 'The desktop is off.'],
    ])('is not deleted by %s', async (_, answer, said) => {
      const id = await facts()
      await home()
      desk = async (route, body) => (route === '/console/delete' ? answer() : carriesOut()(route, body))
      await start(id)
      expect([ids(), unused.fault(id), await listed()]).toEqual([[id], said, [id]])
    })

    it('claims neither when the keys cannot be read, also when an earlier read still had it', async () => {
      const id = await facts()
      const lostAfter = (does: typeof desk): typeof desk => async (route, body) => {
        const answer = await does(route, body)
        if (route === '/console/delete') net = failReads
        return answer
      }
      await home(lostAfter(async (route) => {
        if (route === '/console/delete') await refresh(true)
        return Response.json({ ok: true, can: ['delete'] })
      }))
      await start(id)
      expect([ids(), unused.fault(id)]).toEqual([[id], 'It is not known how the delete ended, because Keystore did not answer.'])
      // It had gone: the Worker says so at the next press, and nothing more goes to the laptop.
      const [order] = await all('SELECT id FROM deletes')
      await agent(`/api/agent/deletes/${order!.id}/result`, { gone: [{ where_at: path('prod'), env: 'prod' }], error: null })
      await start(id)
      expect([ids(), toLaptop().length]).toEqual([[], 1])
    })

    it('takes a refused key off the cards and the count as well', async () => {
      const id = await facts()
      await agent('/api/agent/keys/tests', { tests: [{ app: 'shop', key: 'discord-bot', env: 'prod', fingerprint: 'aaaaaaaa', state: 'refused', at: new Date().toISOString() }] })
      await home()
      await nextTick()
      expect([waiting.cards.length, waiting.needing.value, ids()]).toEqual([1, 1, [id]])
      await start(id)
      await nextTick()
      expect([waiting.cards.length, waiting.needing.value, ids()]).toEqual([0, 0, []])
    })

    it('leaves the key in Cloudflare that the file was a spare copy of', async () => {
      const cloud = await add('DISCORD_BOT', 'the shop')
      const id = await facts([place('prod')], { details: about('nothing, the Workers read it from Cloudflare') })
      await home()
      expect(box().map((row) => row.kept)).toEqual(['nothing, the Workers read it from Cloudflare'])
      const held = async () => [keyNow(cloud), await all(`SELECT * FROM secret_envs WHERE secret_id = '${cloud}'`), await all('SELECT * FROM mock_store')]
      const before = await held()
      await start(id)
      expect([await listed(), await held()]).toEqual([[cloud], before])
    })

    it('orders nothing before the second press, and once while it runs', async () => {
      const id = await facts()
      await home()
      await refresh()
      unused.open(id)
      unused.shut()
      unused.open(id)
      unused.leave()
      unused.shut()
      await unused.remove(box()[0]!)
      expect([await all('SELECT * FROM deletes'), toLaptop(), removes().filter((call) => !call.url.startsWith(LAPTOP))]).toEqual([[], [], []])
      let end!: () => void
      const held = new Promise<void>((resolve) => (end = resolve))
      desk = carriesOut({ ok: true }, ['prod'], () => held)
      const first = start(id)
      await vi.waitFor(() => expect(toLaptop()).toHaveLength(1))
      // The laptop stops answering meanwhile, and he looks at another page.
      laptop.canDelete = false
      unused.leave()
      expect([ids(), unused.phase(id)]).toEqual([[id], 'runs'])
      await start(id)
      end()
      await first
      expect([ids(), toLaptop().length, (await all('SELECT * FROM deletes')).length]).toEqual([[], 1, 1])
    })
  })
})

describe('back from a key opened in the box', () => {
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
    Object.assign(state, { view: 'home', keyId: null, replacing: false, listPlace: null, searchNext: false })
    return (by: number) => {
      at += by
      follow(entries[at]!.path, '')
    }
  }
  /** Home takes the place as it opens. */
  const home = () => {
    expect([state.view, state.keyId]).toEqual(['home', null])
    const place = state.listPlace
    state.listPlace = null
    return place
  }
  afterEach(() => vi.unstubAllGlobals())

  it.each([[true, { id: 'a', top: 300, y: 40, box: true }], [false, { id: 'a', top: 300, y: 40 }]])('remembers it: %s', (inBox, place) => {
    const step = browser()
    openKey('a', inBox)
    expect(state.listPlace).toStrictEqual(place)
    step(-1)
    expect(home()).toStrictEqual(place)
    step(1)
    step(-1)
    expect(home()).toStrictEqual(place)
    step(1)
    go('history')
    step(-1)
    step(-1)
    expect(home()).toStrictEqual(place)
  })

  it('lands on the row, and on the square when the row has left', () => {
    vi.stubGlobal('window', { scrollTo: vi.fn() })
    const landed = (box: true | undefined, ...there: string[]) => {
      let on = ''
      const find = (selector: string) => (there.some((one) => selector.startsWith(one)) ? { focus: () => (on = selector), scrollIntoView: () => {} } : null)
      openAt({ querySelector: find, closest: () => null } as unknown as HTMLElement, { id: 'a', top: 0, y: 0, ...(box ? { box } : {}) })
      return on
    }
    expect(landed(true, '[data-key', '[data-unused')).toBe('[data-unused="a"] button')
    expect(landed(true, '[data-key')).toBe('[data-key="a"]')
    expect(landed(undefined, '[data-key', '[data-unused')).toBe('[data-key="a"]')
  })
})
