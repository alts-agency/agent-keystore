import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanName } from '../worker/core'
import type { ConsoleKey, KeyPlace } from '../src/lib/console-types'
import { odd } from '../src/lib/keys'
import { problems } from '../src/lib/keypage'
import { createPush, pace, proposedName, pushButton } from '../src/lib/push'
import { poll, requests } from '../src/lib/requests'
import { saves } from '../src/lib/saving'
import { state, type PushEnv } from '../src/lib/store'
import keyPage from '../src/components/KeyPage.vue?raw'
import pushPage from '../src/components/PushPage.vue?raw'
import instructions from '../AGENT-INSTRUCTIONS.md?raw'

// The page that puts a key's file into a Worker, without a browser, against a stand-in for the Node part, the list and Cloudflare.
// Every name and account is made up.
const toasts = vi.hoisted(() => [] as string[])
vi.mock('vue-sonner', () => {
  const say = (text: unknown) => void toasts.push(String(text))
  return { toast: Object.assign(say, { success: say, error: say }) }
})

const [A, B, C] = ['aaaaaaaa', 'bbbbbbbb', 'cccccccc']
const ADDRESS = 'https://dash.cloudflare.com/oauth2/auth?state=madeup'
const NOT_FINISHED = 'The sign-in at Cloudflare did not finish.'

interface Sent { env: PushEnv; account: string; worker: string; name: string; replace: boolean }
let keys: ConsoleKey[]
let signedIn: boolean
/** The Workers of each account, by its id. */
let accounts: Record<string, string[]>
let namesError: string | null
/** What the Workers have: `<account> <worker> <name>`. */
let secrets: Set<string>
let pushes: Sent[]
let pushAnswer: (() => Promise<Response>) | null
let calls: string[]
/** The sign-in that waits, for the check to end. */
let waiting: { end: (ok: boolean) => void; closed: boolean } | null
let address: string | undefined

const file = (key: string, env: string, fingerprint = A, over = {}) =>
  ({ id: `${key}-${env}`, kind: 'file', where_at: `/home/me/keys/${env}/${key}.local`, machine: 'this computer', env, fingerprint, checked_at: null, ...over }) as KeyPlace
const inWorker = (worker: string, name: string | null = 'RESEND_API_KEY', { env = 'prod', account = 'acc1' as string | null, fingerprint = A } = {}) =>
  ({ id: `${worker}-${env}`, kind: 'worker', where_at: worker, machine: 'cloudflare', env, fingerprint, checked_at: null, cloudflare_name: name, cloudflare_account: account }) as KeyPlace
const keyOf = (id: string, places: KeyPlace[], app = 'newsletter', appName = 'Newsletter') =>
  ({ id, key: id, app, appName, provider: null, details: null, paid: false, places, envs: [], differs: false, pushFailed: false, test: { state: 'unverified', at: null, detail: null } }) as unknown as ConsoleKey

/** As `keyPushed` takes a push down. */
function noted(id: string, { env, account, worker, name }: Sent) {
  const key = keys.find((k) => k.id === id)!
  const print = key.places.find((p) => p.kind === 'file' && p.env === env)!.fingerprint!
  for (const k of keys) k.places = k.places.filter((p) => !(p.cloudflare_account === account && p.where_at === worker && p.cloudflare_name === name))
  key.places = [...key.places.filter((p) => !(p.kind === 'worker' && p.where_at === worker && p.env === env)), inWorker(worker, name, { env, account, fingerprint: print })]
}

beforeEach(() => {
  vi.stubEnv('VITE_COMPUTER', '1')
  pace.tick = 1
  keys = [keyOf('resend', [file('resend', 'prod')])]
  signedIn = true
  accounts = { acc1: ['newsletter', 'shop', 'website'] }
  namesError = pushAnswer = waiting = null
  secrets = new Set()
  pushes = []
  calls = []
  address = undefined
  toasts.length = 0
  Object.assign(state, { keys: structuredClone(keys), apps: [], data: { apps: [], secrets: [], activity: [] }, keyId: null, pushing: null })
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input)
    calls.push(`${init.method ?? 'GET'} ${url}`)
    if (url === '/api/bootstrap') return Response.json({ apps: [], secrets: [], tokens: [], activity: [] })
    if (url === '/api/keys') return Response.json({ keys })
    if (url === '/api/apps') return Response.json({ apps: [] })
    if (url === '/api/requests') return Response.json({ now: Date.now() / 1000, requests: [{ id: 'ask', state: 'waiting' }], groups: [] })
    if (url === '/api/cloudflare/sign-in' && init.method === 'POST') {
      return new Promise((done, fail) => {
        const close = () => ((mine.closed = true), fail(new DOMException('', 'AbortError')))
        const mine = {
          closed: false,
          end(ok: boolean) {
            init.signal!.removeEventListener('abort', close)
            signedIn ||= ok
            done(Response.json(ok ? { ok } : { ok, error: NOT_FINISHED }))
          },
        }
        waiting = mine
        init.signal!.addEventListener('abort', close)
      })
    }
    if (url === '/api/cloudflare/sign-in') return Response.json({ address })
    if (url.startsWith('/api/cloudflare')) {
      if (!signedIn) return Response.json({ signedIn })
      if (namesError) return Response.json({ signedIn, error: namesError })
      const all = Object.keys(accounts)
      const of = all.length === 1 ? all[0]! : new URL(url, 'http://x').searchParams.get('account')
      return Response.json({ signedIn, accounts: all.map((id) => ({ id, name: `Name of ${id}` })), ...(of && accounts[of] ? { workers: accounts[of] } : {}) })
    }
    const [, id] = /^\/api\/keys\/([^/]+)\/push$/.exec(url) ?? []
    const sent = JSON.parse(init.body as string) as Sent
    pushes.push(sent)
    if (pushAnswer) return pushAnswer()
    const secret = `${sent.account} ${sent.worker} ${sent.name}`
    if (secrets.has(secret) && !sent.replace) return Response.json({ ok: false, taken: true })
    secrets.add(secret)
    noted(id!, sent)
    return Response.json({ ok: true })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

type Page = ReturnType<typeof createPush>
/** The page as it opens on the list as it is now. */
async function open(env: PushEnv = 'prod', id = 'resend') {
  state.keys = structuredClone(keys)
  const page = createPush(id, env)
  await page.load()
  return page
}
const shows = (page: Page) => [page.phase, page.worker, page.name]
const until = (look: () => unknown) => vi.waitFor(() => expect(look()).toBeTruthy())
/** Of the list on screen. */
const button = (env = 'prod', id = 'resend') => {
  const found = pushButton(state.keys.find((k) => k.id === id)!, `${id}-${env}`)
  return found && [found.env, found.again ? 'Push again' : 'Push to Cloudflare']
}

describe('the name in the Worker', () => {
  it.each([
    ['resend', 'RESEND_API_KEY'],
    ['github-token', 'GITHUB_TOKEN'],
    ['openai.key', 'OPENAI_KEY'],
    ['1password', 'PASSWORD_API_KEY'],
    ['stripe--webhook__secret', 'STRIPE_WEBHOOK_SECRET'],
    ['db_password', 'DB_PASSWORD'],
    ['resend-', 'RESEND_API_KEY'],
    ['RESEND_API_KEY', 'RESEND_API_KEY'],
    ['123', 'API_KEY'],
  ])('%s is %s', (key, name) => {
    expect(proposedName(key)).toBe(name)
    expect(cleanName(name)).toBe(name)
  })

  it.each(['a'.repeat(63), `${'a'.repeat(70)}-token`, `${'a'.repeat(54)}-${'b'.repeat(8)}`])('of a long one is cut: %s', (key) => {
    const name = proposedName(key)
    expect(name.length).toBeLessThanOrEqual(63)
    expect(cleanName(name)).toBe(name)
    expect(name).toMatch(/[A-Z](_API_KEY|_TOKEN)$/)
  })

  it('is refused on the page as Keystore refuses it', async () => {
    const page = await open()
    for (const name of ['RESEND_KEY', ' A ', 'A'.repeat(63), '', 'resend', '1A', '_A', 'A-B', 'A'.repeat(64), 'A B']) {
      page.name = name
      const taken = (() => {
        try {
          return !!cleanName(name)
        } catch {
          return false
        }
      })()
      expect([name, page.nameFault === null]).toEqual([name, taken])
    }
    expect(await page.push()).toBe(false)
    expect(pushes).toEqual([])
  })
})

describe('the first push', () => {
  it('goes from the sign-in over the choice to both places', async () => {
    signedIn = false
    expect(button()).toEqual(['prod', 'Push to Cloudflare'])
    const page = await open()
    expect([page.phase, page.fault]).toEqual(['signin', null])
    const signing = page.signIn()
    expect(page.phase).toBe('waiting')
    await until(() => calls.filter((c) => c === 'GET /api/cloudflare/sign-in').length > 1)
    expect(page.address).toBeNull()
    address = ADDRESS
    await until(() => page.address === ADDRESS)
    waiting!.end(true)
    await signing
    expect([...shows(page), page.workers]).toEqual(['choice', 'newsletter', 'RESEND_API_KEY', ['newsletter', 'shop', 'website']])
    expect(await page.push()).toBe(true)
    expect(pushes).toEqual([{ env: 'prod', account: 'acc1', worker: 'newsletter', name: 'RESEND_API_KEY', replace: false }])
    expect(state.keys[0]!.places.map((p) => p.machine)).toEqual(['this computer', 'cloudflare'])
    expect([button(), toasts]).toEqual([['prod', 'Push again'], []])
  })

  it('marks no Worker when none has the name of the project', async () => {
    keys = [keyOf('resend', [file('resend', 'prod')], 'letters', 'Letters')]
    const page = await open()
    expect(shows(page)).toEqual(['choice', null, 'RESEND_API_KEY'])
    expect(await page.push()).toBe(false)
    expect(pushes).toEqual([])
    page.worker = 'shop'
    expect(await page.push()).toBe(true)
    expect(pushes[0]).toMatchObject({ worker: 'shop' })
  })

  it('is sent once for two presses, and nothing else can be started meanwhile', async () => {
    const page = await open()
    const first = page.push()
    expect([page.pushing, saves.running(), await page.push()]).toEqual([true, true, false])
    await page.signIn()
    expect([page.phase, waiting]).toEqual(['choice', null])
    expect([await first, page.pushing, pushes.length]).toEqual([true, false, 1])
  })
})

describe('a sign-in', () => {
  it('closed half way leaves the first card with a sentence', async () => {
    signedIn = false
    const page = await open()
    const signing = page.signIn()
    waiting!.end(false)
    await signing
    expect([page.phase, page.fault, waiting!.closed, button()]).toEqual(['signin', NOT_FINISHED, false, ['prod', 'Push to Cloudflare']])
  })

  it('ends with its connection when he leaves, and says nothing', async () => {
    signedIn = false
    const page = await open()
    const signing = page.signIn()
    expect(waiting!.closed).toBe(false)
    page.leave()
    expect(waiting!.closed).toBe(true)
    await signing
    const asked = calls.length
    await new Promise((done) => setTimeout(done, 20))
    expect([calls.length, page.phase, toasts]).toEqual([asked, 'waiting', []])
  })

  it('that waits is no save: asks and the list are still read', async () => {
    signedIn = false
    const page = await open()
    const signing = page.signIn()
    expect(saves.running()).toBe(false)
    await poll()
    expect(requests.visible.value.map((r) => r.id)).toEqual(['ask'])
    waiting!.end(false)
    await signing
  })

  it('that Cloudflare does not know a moment later is not taken for a good one', async () => {
    signedIn = false
    const page = await open()
    const signing = page.signIn()
    waiting!.end(true)
    signedIn = false
    await signing
    expect([page.phase, page.fault]).toEqual(['signin', NOT_FINISHED])
  })

  it('is asked for again when a push finds none, and the choice comes back', async () => {
    const page = await open()
    page.worker = 'shop'
    page.name = 'MY_KEY'
    pushAnswer = async () => Response.json({ ok: false, signedIn: false })
    expect([await page.push(), page.phase, page.fault]).toEqual([false, 'signin', null])
    const signing = page.signIn()
    waiting!.end(true)
    await signing
    expect(shows(page)).toEqual(['choice', 'shop', 'MY_KEY'])
  })
})

describe('a name that is there already', () => {
  beforeEach(() => void secrets.add('acc1 newsletter RESEND_API_KEY'))

  it('is replaced by the press on `Replace it` alone', async () => {
    const page = await open()
    expect([await page.push(), page.takenWords]).toEqual([false, 'newsletter already has RESEND_API_KEY.'])
    expect(state.keys[0]!.places).toHaveLength(1)
    expect(await page.push(true)).toBe(true)
    expect(pushes.map((one) => one.replace)).toEqual([false, true])
  })

  it.each<[string, (page: Page) => void]>([
    ['the Worker', (page) => ((page.worker = 'shop'), (page.worker = 'newsletter'))],
    ['the name', (page) => ((page.name = 'RESEND_KEY'), (page.name = 'RESEND_API_KEY'))],
  ])('is asked about again once %s was changed', async (_, change) => {
    const page = await open()
    await page.push()
    change(page)
    expect(page.takenWords).toBeNull()
    await page.push()
    expect([page.takenWords, pushes.map((one) => one.replace)]).toEqual(['newsletter already has RESEND_API_KEY.', [false, false]])
  })

  it('says whose key it is when the list knows, and that one loses its place', async () => {
    keys = [keyOf('resend', [file('resend', 'prod'), file('resend', 'dev', B), inWorker('newsletter')])]
    const page = await open('dev')
    expect(shows(page)).toEqual(['choice', 'newsletter', 'RESEND_API_KEY'])
    await page.push()
    expect(page.takenWords).toBe('newsletter already has RESEND_API_KEY. It is resend of Newsletter in Live, which newsletter then no longer has.')
    expect(await page.push(true)).toBe(true)
    expect(state.keys[0]!.places.filter((p) => p.kind === 'worker').map((p) => p.env)).toEqual(['dev'])
    expect([button('prod'), button('dev')]).toEqual([['prod', 'Push to Cloudflare'], ['dev', 'Push again']])
  })

  it('names a key of another project, also one that another page has just pushed', async () => {
    const page = await open()
    keys.push(keyOf('resend-shop', [file('resend-shop', 'prod', B), inWorker('newsletter', 'RESEND_API_KEY', { fingerprint: B })], 'shop', 'Shop'))
    await page.push()
    expect(page.takenWords).toBe('newsletter already has RESEND_API_KEY. It is resend-shop of Shop in Live, which newsletter then no longer has.')
  })

  it('names nobody for the same Worker name in another account, or for its own old key', async () => {
    keys = [
      keyOf('resend', [file('resend', 'prod', B), inWorker('newsletter')]),
      keyOf('resend-shop', [file('resend-shop', 'prod'), inWorker('newsletter', 'RESEND_API_KEY', { account: 'acc2' })], 'shop', 'Shop'),
    ]
    const page = await open()
    await page.push()
    expect(page.takenWords).toBe('newsletter already has RESEND_API_KEY.')
  })
})

describe('an account', () => {
  it('without a Worker says so, looks again, and takes another sign-in', async () => {
    accounts = { acc1: [] }
    const page = await open()
    expect(page.phase).toBe('none')
    accounts = { acc1: ['fresh'] }
    await page.look()
    expect([page.phase, page.workers, page.worker]).toEqual(['choice', ['fresh'], null])
    accounts = { acc1: [] }
    await page.look()
    const signing = page.signIn()
    expect(page.phase).toBe('waiting')
    accounts = { acc9: ['newsletter', 'other'] }
    waiting!.end(true)
    await signing
    expect([page.phase, page.workers, page.worker]).toEqual(['choice', ['newsletter', 'other'], 'newsletter'])
    await page.push()
    expect(pushes[0]!.account).toBe('acc9')
  })

  it('without the one Worker but with others reads anew when the page is opened again, as the instructions say', async () => {
    accounts = { acc1: ['shop', 'website'] }
    const page = await open()
    expect([page.phase, page.worker, page.fault]).toEqual(['choice', null, null])
    // The buttons of that state: the sign-in only after a fault, and no `Look again`.
    const [from, to] = [pushPage.indexOf(`v-else-if="page.phase === 'choice'"`), pushPage.indexOf('<template v-else>')]
    expect(from).toBeGreaterThan(-1)
    expect(to).toBeGreaterThan(from)
    const form = pushPage.slice(from, to)
    expect(form).toContain('>Later</Button>')
    expect(form).toMatch(/<Button v-if="page\.fault"[^\n]*>Sign in at Cloudflare<\/Button>/)
    expect(form).not.toContain('Look again')
    const said = instructions.replace(/\s+/g, ' ')
    expect(said).toContain('Other Workers are in the list, but yours is not: the same reasons. Once it is deployed, or to pick another account of this sign-in, the person presses `Later` and then the button of point 1 again.')
    expect(said).toContain('For an account that this sign-in does not have, the page has no button there')
    page.leave()
    accounts = { acc1: ['newsletter', 'shop', 'website'] }
    expect(shows(await open())).toEqual(['choice', 'newsletter', 'RESEND_API_KEY'])
    // Of two accounts the first look asks which, again each time.
    accounts = { acc1: ['shop'], acc2: ['newsletter'] }
    for (const [account, worker] of [['acc1', null], ['acc2', 'newsletter']] as const) {
      const again = await open()
      expect(again.phase).toBe('account')
      again.account = account
      await again.look()
      expect([again.phase, again.worker]).toEqual(['choice', worker])
      again.leave()
    }
  })

  it('whose Workers cannot be read has the sentence, `Look again` and a new sign-in', async () => {
    namesError = 'Cloudflare did not let Keystore read your Workers.'
    const page = await open()
    expect([page.phase, page.fault]).toEqual(['unread', namesError])
    namesError = null
    await page.look()
    expect([page.phase, page.fault]).toEqual(['choice', null])
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    await page.look()
    expect([page.phase, page.fault]).toEqual(['unread', 'Keystore could not be reached.'])
  })

  it('that is not there at all is no empty choice', async () => {
    accounts = {}
    expect((await open()).phase).toBe('unread')
  })

  it('is picked first of two, and the push names it', async () => {
    accounts = { acc1: ['newsletter'], acc2: ['newsletter', 'shop'] }
    const page = await open()
    expect([page.phase, page.account, page.accounts.map((one) => one.name)]).toEqual(['account', null, ['Name of acc1', 'Name of acc2']])
    page.account = 'acc2'
    await page.look()
    expect(shows(page)).toEqual(['choice', 'newsletter', 'RESEND_API_KEY'])
    await page.push()
    expect(pushes[0]).toMatchObject({ account: 'acc2', worker: 'newsletter' })
  })
})

describe('a push that fails', () => {
  it.each<[string, () => Promise<Response>, string]>([
    ['with a sentence', async () => Response.json({ ok: false, error: 'Cloudflare did not confirm the key. Push it again.', unsure: true }), 'Cloudflare did not confirm the key. Push it again.'],
    ['without an answer', () => Promise.reject(new TypeError('Failed to fetch')), 'Keystore could not be reached.'],
  ])('keeps the choice, %s', async (_, answer, sentence) => {
    const page = await open()
    page.worker = 'shop'
    pushAnswer = answer
    expect([await page.push(), page.fault, ...shows(page)]).toEqual([false, sentence, 'choice', 'shop', 'RESEND_API_KEY'])
    pushAnswer = null
    expect([await page.push(), pushes.map((one) => one.replace)]).toEqual([true, [false, false]])
  })

  it('or works after he left is told in a message', async () => {
    for (const answer of [null, async () => Response.json({ ok: false, error: 'Cloudflare did not answer. Nothing was pushed.' })]) {
      pushAnswer = answer
      const page = await open()
      const pushing = page.push()
      page.leave()
      await pushing
    }
    expect(toasts).toEqual(['resend pushed to newsletter', 'resend: Cloudflare did not answer. Nothing was pushed.'])
  })
})

describe('a key in more than one Worker', () => {
  it('has the button until each has the new key, and the one with the old key is marked', async () => {
    keys = [keyOf('resend', [file('resend', 'prod', B), inWorker('newsletter', 'MAIL_KEY')])]
    secrets.add('acc1 newsletter MAIL_KEY')
    let page = await open()
    expect([button(), shows(page)]).toEqual([['prod', 'Push to Cloudflare'], ['choice', 'newsletter', 'MAIL_KEY']])
    page.worker = 'shop'
    expect(page.name).toBe('RESEND_API_KEY')
    await page.push()
    expect(problems(state.keys[0]!, null)).toEqual([expect.stringContaining('One place has a different key: the Worker newsletter.')])
    expect(button()).toEqual(['prod', 'Push to Cloudflare'])
    page = await open()
    expect(shows(page)).toEqual(['choice', 'newsletter', 'MAIL_KEY'])
    await page.push()
    await page.push(true)
    expect([problems(state.keys[0]!, null), odd(state.keys[0]!), button()]).toEqual([[], [], ['prod', 'Push again']])
  })

  it('marks the account of the one with the old key', async () => {
    accounts = { acc1: ['newsletter'], acc2: ['shop'] }
    keys = [keyOf('resend', [file('resend', 'prod', B), inWorker('newsletter', 'X', { fingerprint: B }), inWorker('shop', 'MAIL_KEY', { account: 'acc2' })])]
    const page = await open()
    expect([page.phase, page.account]).toEqual(['account', 'acc2'])
    await page.look()
    expect(shows(page)).toEqual(['choice', 'shop', 'MAIL_KEY'])
  })

  it('can be given to another, and to one whose secret was deleted at Cloudflare', async () => {
    keys[0]!.places.push(inWorker('newsletter'))
    const page = await open()
    expect([button(), shows(page)]).toEqual([['prod', 'Push again'], ['choice', 'newsletter', 'RESEND_API_KEY']])
    expect(await page.push()).toBe(true)
    page.worker = 'shop'
    expect(await page.push()).toBe(true)
    expect(state.keys[0]!.places.map((p) => p.where_at).slice(1)).toEqual(['newsletter', 'shop'])
    expect(pushes.every((one) => !one.replace)).toBe(true)
    expect(instructions.replace(/\s+/g, ' ')).toContain('When the key\'s Workers all have the newest key, the button reads `Push again`, and it leads to another Worker too.')
  })
})

describe('a push that leaves a secret behind', () => {
  it('says so while the name is another', async () => {
    keys[0]!.places.push(inWorker('newsletter'))
    const page = await open()
    expect(page.leaves).toBeNull()
    page.name = 'RESEND_KEY'
    expect(page.leaves).toBe('The key it has as RESEND_API_KEY stays there, and Keystore no longer lists it.')
    page.worker = 'shop'
    expect(page.leaves).toBeNull()
    page.worker = 'newsletter'
    expect(page.name).toBe('RESEND_KEY')
    page.name = 'RESEND_API_KEY'
    expect(page.leaves).toBeNull()
  })

  it('says so for the same Worker name in another account', async () => {
    accounts = { acc1: ['newsletter'], acc2: ['newsletter'] }
    keys[0]!.places.push(inWorker('newsletter', 'MAIL_KEY'))
    const page = await open()
    page.account = 'acc2'
    await page.look()
    // There it is another Worker, so it has no name of its own yet.
    expect([shows(page), page.leaves]).toEqual([['choice', 'newsletter', 'RESEND_API_KEY'], 'The key in newsletter of the other account stays there, and Keystore no longer lists it.'])
  })
})

describe('the button', () => {
  it('stands on each file, and each pushes its own', async () => {
    keys = [keyOf('resend', [file('resend', 'prod'), file('resend', 'dev', B)])]
    state.keys = structuredClone(keys)
    expect((['prod', 'dev'] as const).map((env) => pushButton(keys[0]!, `resend-${env}`))).toEqual([
      { env: 'prod', again: false, spoken: 'Push to Cloudflare, Live' },
      { env: 'dev', again: false, spoken: 'Push to Cloudflare, Development' },
    ])
    for (const env of ['prod', 'dev'] as const) {
      const page = await open(env)
      page.worker = env === 'prod' ? 'newsletter' : 'shop'
      await page.push()
    }
    expect(pushes.map((one) => [one.env, one.worker])).toEqual([['prod', 'newsletter'], ['dev', 'shop']])
    expect(state.keys[0]!.places.filter((p) => p.kind === 'worker').map((p) => p.fingerprint)).toEqual([A, B])
  })

  it('is on no other place, and not on a file outside the keys folder', () => {
    const key = keyOf('resend', [file('resend', 'prod', A, { elsewhere: true }), inWorker('newsletter')])
    expect(key.places.map((p) => pushButton(key, p.id))).toEqual([null, null])
  })

  it('is quiet only when every place on Cloudflare is known to have the file\'s key', () => {
    const says = (...places: KeyPlace[]) => pushButton(keyOf('resend', [file('resend', 'prod', C), ...places]), 'resend-prod')!.again
    const same = inWorker('newsletter', 'X', { fingerprint: C })
    expect([says(), says(same), says(same, inWorker('shop')), says({ ...same, fingerprint: null }), says(same, inWorker('shop', 'X', { env: 'dev' }))]).toEqual([false, true, false, false, true])
  })

  it('is not on the hosted console', () => {
    vi.stubEnv('VITE_COMPUTER', '')
    const at = { machine: 'desktop', where_at: 'C:\\Users\\me\\keys\\prod\\resend.local' }
    expect(pushButton(keyOf('resend', [file('resend', 'prod', A, at)]), 'resend-prod')).toBeNull()
  })
})

describe('the page as it is written', () => {
  it('lets no name of a Worker be typed, and replaces by one button alone', () => {
    expect(pushPage.match(/type="text"/g)).toHaveLength(1)
    expect(pushPage).toMatch(/v-model="page\.name"\s+type="text"/)
    expect(pushPage.match(/push\(true\)/g)).toHaveLength(1)
    expect(pushPage).toMatch(/type="button"[^>]*@click="push\(true\)">Replace it</)
  })

  it('starts the quiet sign-in where the words above it start, at every width', () => {
    // The margin takes the button's own padding away. In a row that ends at the right only `mr-auto` keeps it there: at full width too.
    const quiet = pushPage.match(/<Button [^>]*>Sign in at Cloudflare</g)!.filter((one) => one.includes('variant="ghost"'))
    expect(quiet).toHaveLength(2)
    for (const one of quiet) expect(/ class="([^"]*)"/.exec(one)![1]!.split(' ')).toEqual(expect.arrayContaining(['-ml-4', 'mr-auto']))
  })

  it('has the quiet button without a frame', () => {
    expect(keyPage).toContain(`:variant="l.push.again ? 'ghost' : 'outline'"`)
  })
})
