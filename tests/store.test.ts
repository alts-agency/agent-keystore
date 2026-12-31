import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'vue-sonner'
import { nextTick, ref } from 'vue'
import { useTurn } from '../src/lib/turn'
import { api, ApiFailure } from '../src/lib/api'
import { closePush, copySecret, deleteSecret, describe as sentence, follow, leaveKey, LOAD_FAILED, openKey, refresh, state, closeReplace, go, guard, openPush, openReplace, pathNow, placeUsed } from '../src/lib/store'
import { KEY_GONE, type ApiBootstrap, type ApiSecret } from '../shared/types'

const BOOT = { apps: [], secrets: [] } as unknown as ApiBootstrap

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Object.assign(state, { data: null, keys: [], keysError: null, apps: [], loading: true, error: null, view: 'home', keyId: null, listPlace: null, searchNext: false })
})

const load = (keys: unknown[] = []) => {
  vi.spyOn(api, 'bootstrap').mockResolvedValue(BOOT)
  vi.spyOn(api, 'keys').mockResolvedValue({ keys } as never)
  vi.spyOn(api, 'apps').mockResolvedValue({ apps: [] })
}

describe('a failed save', () => {
  it('names the environment as the console does', () => {
    expect(sentence([{ env: 'prod', ok: false, detail: 'refused' }])).toBe('Live: refused')
  })
})

describe('a delete that fails', () => {
  const key = { id: 's', name: 'K' } as ApiSecret

  it('answers with what Cloudflare said', async () => {
    load()
    vi.spyOn(api, 'remove').mockResolvedValue({ deleted: false, results: [{ env: 'prod', ok: false, detail: 'api still lists it' }] })
    expect(await deleteSecret(key, 'K')).toBe('Live: api still lists it')
  })

  it("answers with the Worker's sentence when it refused", async () => {
    load()
    vi.spyOn(api, 'remove').mockRejectedValue(new ApiFailure(KEY_GONE, 400))
    expect(await deleteSecret(key, 'K')).toBe(KEY_GONE)
  })

  it('answers nothing when the key is gone', async () => {
    load()
    vi.spyOn(api, 'remove').mockResolvedValue({ deleted: true, results: [] })
    expect(await deleteSecret(key, 'K')).toBeNull()
  })
})

describe('refresh', () => {
  it('shows the full-page error when nothing has loaded', async () => {
    load()
    vi.spyOn(api, 'bootstrap').mockRejectedValue(new ApiFailure('the database is away', 500))
    await refresh()
    expect(state.error).toBe('the database is away')
  })

  it.each(['bootstrap', 'keys'] as const)('keeps the view and says so when %s fails after a good load', async (part) => {
    load([{ id: 'k' }])
    await refresh()
    const said = vi.spyOn(toast, 'error')
    vi.spyOn(api, part).mockRejectedValue(new ApiFailure('gone', 500))
    await refresh()
    expect(state.error).toBeNull()
    expect(state.keys).toHaveLength(1)
    expect(said).toHaveBeenCalledWith(LOAD_FAILED, expect.anything())
  })

  it.each([
    ['with keys on screen', [{ id: 'k' }]],
    ['with none', []],
  ])('says nothing when a read nobody asked for fails, %s', async (_, keys) => {
    load(keys)
    await refresh()
    const said = vi.spyOn(toast, 'error')
    vi.spyOn(api, 'keys').mockRejectedValue(new ApiFailure('gone', 500))
    await refresh(true)
    expect(state).toMatchObject({ keys, keysError: null, error: null })
    expect(said).not.toHaveBeenCalled()
  })

  it('drops an answer that comes after a newer one: a deleted key does not come back', async () => {
    load()
    let late!: (keys: unknown) => void
    vi.spyOn(api, 'keys').mockReturnValueOnce(new Promise((resolve) => (late = resolve)) as never)
    const slow = refresh(true)
    await refresh()
    late({ keys: [{ id: 'deleted' }] })
    await slow
    expect(state.keys).toEqual([])
  })

  it('counts a 200 that is not JSON as a failed load', async () => {
    // Only the bootstrap answer is wrong: the other two succeeding used to leave an empty page with no error.
    vi.stubGlobal('fetch', async (path: string) =>
      new Response(path === '/api/bootstrap' ? '<!doctype html>' : '{"keys":[],"apps":[]}', { status: 200 }),
    )
    await refresh()
    expect(state.data).toBeNull()
    expect(state.error).toBe('')
  })
})

describe('a key deleted in another tab', () => {
  it('is loaded again after a delete', async () => {
    load([{ id: 'k' }])
    await refresh()
    load()
    vi.spyOn(api, 'remove').mockRejectedValue(new ApiFailure(KEY_GONE, 400))
    await deleteSecret({ id: 'k', name: 'K' } as ApiSecret, 'K')
    expect(state.keys).toEqual([])
  })
})

/** Just enough of a browser for the two ways between the list and a key. */
const browser = () => {
  const back = vi.fn()
  const scrollTo = vi.fn()
  vi.stubGlobal('window', { scrollY: 40, scrollTo, location: { pathname: '/' }, history: { state: { fromList: true }, back, pushState: vi.fn(), replaceState: vi.fn() } })
  vi.stubGlobal('document', { querySelector: () => ({ scrollTop: 300, scrollTo }) })
  return { back, scrollTo }
}

describe('between the list and a key', () => {
  it('goes back once for a double click', () => {
    const { back } = browser()
    leaveKey()
    leaveKey()
    expect(back).toHaveBeenCalledTimes(1)
    follow('/', '')
    leaveKey()
    expect(back).toHaveBeenCalledTimes(2)
    follow('/', '')
  })

  it("keeps the list's place when the browser goes forward to the key again", () => {
    browser()
    state.view = 'home'
    openKey('a')
    follow('/', '')
    state.listPlace = null
    follow('/keys/a', '')
    expect(state.listPlace).toEqual({ id: 'a', top: 300, y: 40 })
  })
})

describe('a page opened while the one before it is scrolled down', () => {
  it.each([
    ['History from the menu', { view: 'home' }, () => go('history'), 1],
    ['History by the browser', { view: 'home' }, () => follow('/history', ''), 1],
    ['a key by the browser', { view: 'history' }, () => follow('/keys/a', ''), 1],
    ['the key behind its replace page', { view: 'home', keyId: 'a', replacing: true }, () => closeReplace(), 1],
    // Home looks for its own place as it opens, and a page that stays is not moved.
    ['Home from the menu', { view: 'history' }, () => go('home'), 0],
    ['Home by the browser', { view: 'history' }, () => follow('/', ''), 0],
    ['the page he is on', { view: 'history' }, () => go('history'), 0],
  ] as const)('%s', async (_, from, open, times) => {
    const { scrollTo } = browser()
    window.history.state.fromKey = false
    Object.assign(state, { keyId: null, replacing: false }, from)
    open()
    await nextTick()
    // The page's own scroller and the window's.
    expect(scrollTo.mock.calls).toEqual(Array(times * 2).fill([0, 0]))
    state.replacing = false
  })

  it('forgets the row he came from once he is on another page', () => {
    browser()
    Object.assign(state, { view: 'home', keyId: 'a', listPlace: { id: 'a', top: 300, y: 40 } })
    follow('/history', '')
    expect(state.listPlace).toBeNull()
  })
})

describe('a replace page with something typed', () => {
  const onPage = () => {
    const pushState = vi.fn()
    vi.stubGlobal('window', { scrollY: 0, scrollTo: vi.fn(), location: { pathname: '/keys/a/replace', hash: '' }, history: { state: null, pushState, replaceState: vi.fn(), back: vi.fn() } })
    vi.stubGlobal('document', { querySelector: () => null })
    Object.assign(state, { view: 'home', keyId: 'a' })
    openReplace()
    pushState.mockClear()
    return pushState
  }

  it.each([
    ['the menu', () => go('history')],
    ['the way back to the key', () => closeReplace()],
    ['the browser', () => follow('/keys/a', '')],
  ])('stays on a no, by %s', (_, leave) => {
    onPage()
    guard.ask = vi.fn(() => false)
    leave()
    expect(state).toMatchObject({ view: 'home', keyId: 'a', replacing: true })
    expect(guard.ask).toHaveBeenCalledTimes(1)
    guard.ask = null
  })

  it('leaves on a yes, and asks once', () => {
    onPage()
    const ask = vi.fn(() => true)
    guard.ask = ask
    go('history')
    go('home')
    expect(ask).toHaveBeenCalledTimes(1)
    expect(state.replacing).toBe(false)
  })

  it("puts the page's address back after the browser's back and a no", () => {
    const pushState = onPage()
    guard.ask = () => false
    follow('/keys/a', '')
    expect(pushState).toHaveBeenCalledWith({ fromKey: true }, '', '/keys/a/replace')
    guard.ask = null
  })
})

describe('the push page', () => {
  /** A browser's history, whose back comes at once. */
  const history = (path = '/keys/a') => {
    const entries: { state: any; path: string }[] = [{ state: { fromList: true, box: 'ending' }, path }]
    let at = 0
    const step = (by: number) => {
      at += by
      follow(entries[at]!.path, '')
    }
    const put = (next: unknown, _: string, path = entries[at]!.path) => ({ state: structuredClone(next), path })
    vi.stubEnv('VITE_COMPUTER', '1')
    vi.stubGlobal('window', {
      scrollY: 0, scrollTo: vi.fn(), get location() { return { pathname: entries[at]!.path, hash: '' } },
      history: {
        get state() { return entries[at]!.state },
        pushState: (...next: [unknown, string, string]) => void entries.splice(++at, Infinity, put(...next)),
        replaceState: (...next: [unknown, string, string?]) => void (entries[at] = put(...next)),
        back: () => step(-1),
      },
    })
    vi.stubGlobal('document', { querySelector: () => null })
    follow(path, '')
    return { entries, step, now: () => [state.keyId, state.pushing, pathNow()] }
  }
  afterEach(() => {
    vi.unstubAllEnvs()
    state.pushing = null
  })

  it('has its own entry, with Back, Forward and a reload', () => {
    const { entries, step, now } = history()
    openPush('dev')
    expect([now(), entries.at(-1)]).toEqual([['a', 'dev', '/keys/a/push/dev'], { state: { fromKey: true, box: 'ending' }, path: '/keys/a/push/dev' }])
    step(-1)
    expect(now()).toEqual(['a', null, '/keys/a'])
    step(1)
    expect(now()).toEqual(['a', 'dev', '/keys/a/push/dev'])
    Object.assign(state, { keyId: null, pushing: null })
    follow('/keys/a/push/dev', '')
    expect(now()).toEqual(['a', 'dev', '/keys/a/push/dev'])
  })

  it('goes back to the key without adding an entry, also when its address was opened by itself', () => {
    const one = history()
    openPush('prod')
    closePush()
    expect([one.now(), one.entries.length]).toEqual([['a', null, '/keys/a'], 2])
    const two = history('/keys/a/push/prod')
    two.entries[0]!.state = null
    closePush()
    expect([two.now(), two.entries]).toEqual([['a', null, '/keys/a'], [{ state: null, path: '/keys/a' }]])
  })

  it('is left by the menu, and one environment is another page than the other', () => {
    const { now } = history()
    openPush('prod')
    follow('/keys/a/push/dev', '')
    expect(state.pushing).toBe('dev')
    go('history')
    expect(now()).toEqual([null, null, '/history'])
  })
})

describe('Back twice, from History by way of the key', () => {
  it('finds the row the list entry remembers', () => {
    const entry: { state: unknown } = { state: null }
    vi.stubGlobal('window', {
      scrollY: 40,
      scrollTo: vi.fn(),
      location: { pathname: '/' },
      history: { get state() { return entry.state }, pushState: vi.fn(), replaceState: (next: unknown) => (entry.state = structuredClone(next)) },
    })
    vi.stubGlobal('document', { querySelector: () => ({ scrollTop: 300, scrollTo: vi.fn() }) })
    state.view = 'home'
    openKey('a')
    state.listPlace = null
    follow('/', '')
    expect(state.listPlace).toEqual({ id: 'a', top: 300, y: 40 })
    // After a delete there is no row to find: the list goes to its search box.
    state.listPlace = null
    state.searchNext = true
    follow('/', '')
    expect(state.listPlace).toBeNull()
  })
})

describe('Home reloaded', () => {
  /** A browser's history, with its entries, and Home taking the place as it opens. */
  const browser = () => {
    const entries: { state: any; path: string }[] = [{ state: null, path: '/' }]
    let at = 0
    const history = {
      get state() { return entries[at]!.state },
      pushState: (next: unknown, _: string, path: string) => void (entries.splice(++at, Infinity, { state: structuredClone(next), path })),
      replaceState: (next: unknown) => void (entries[at]!.state = structuredClone(next)),
    }
    vi.stubGlobal('window', { scrollY: 40, scrollTo: vi.fn(), history, get location() { return { pathname: entries[at]!.path, hash: '' } } })
    vi.stubGlobal('document', { querySelector: () => ({ scrollTop: 300, scrollTo: vi.fn() }) })
    const fresh = () => Object.assign(state, { data: null, view: 'home', keyId: null, replacing: false, listPlace: null, searchNext: false, keysError: null })
    const loaded = (keysError: string | null = null) => Object.assign(state, { data: { apps: [], secrets: [], activity: [] }, keysError })
    fresh()
    loaded()
    return {
      step: (by: number) => {
        at += by
        follow(entries[at]!.path, '')
      },
      reload: (keysError?: string) => {
        fresh()
        follow(entries[at]!.path, '')
        loaded(keysError)
      },
      opensOn: () => {
        expect([state.view, state.keyId]).toEqual(['home', null])
        const id = state.listPlace?.id ?? 'its top'
        placeUsed()
        return id
      },
    }
  }

  it('opens at its top once he has come back to the square', () => {
    const { step, reload, opensOn } = browser()
    openKey('a')
    step(-1)
    expect(opensOn()).toBe('a')
    reload()
    expect(opensOn()).toBe('its top')
    // The next key he opens is kept anew, also when Home itself is loaded for the coming back.
    openKey('b')
    step(-1)
    reload()
    expect(opensOn()).toBe('b')
  })

  it('still finds the square from the key, by Forward and after a reload of its page', () => {
    const { step, reload, opensOn } = browser()
    openKey('a')
    reload()
    step(-1)
    expect(opensOn()).toBe('a')
    step(1)
    step(-1)
    expect(opensOn()).toBe('a')
    step(1)
    reload()
    step(-1)
    expect(opensOn()).toBe('a')
    reload()
    expect(opensOn()).toBe('its top')
  })

  it.each([['the first time', false], ['after a Forward to the key', true]])('keeps the place while the keys do not load: %s', (_, again) => {
    const { step, reload, opensOn } = browser()
    openKey('a')
    if (again) {
      step(-1)
      expect(opensOn()).toBe('a')
      step(1)
    }
    reload('the keys could not load')
    step(-1)
    opensOn()
    reload('the keys could not load')
    opensOn()
    reload()
    expect(opensOn()).toBe('a')
    // Used now: a read that fails later does not bring it back.
    reload('the keys could not load')
    expect(opensOn()).toBe('its top')
    reload()
    expect(opensOn()).toBe('its top')
  })

  it('opens at its top by Back from another page too, and after a step from Home to Home', () => {
    const { step, reload, opensOn } = browser()
    openKey('a')
    step(-1)
    expect(opensOn()).toBe('a')
    go('history')
    step(-1)
    expect(opensOn()).toBe('its top')
    openKey('a')
    go('home')
    expect(opensOn()).toBe('a')
    step(-2)
    reload()
    expect(opensOn()).toBe('its top')
  })
})

describe('what a sheet started', () => {
  it('acts on it only while it is still open for the same key', () => {
    const openFor = ref<string | false>('a')
    const turn = useTurn(() => openFor.value)
    const still = turn()
    expect(still()).toBe(true)
    openFor.value = false
    openFor.value = 'a'
    expect(still()).toBe(false)
    const next = turn()
    openFor.value = 'b'
    expect(next()).toBe(false)
  })
})

describe('a half saved copy', () => {
  it('says which environment did not take it', async () => {
    load()
    vi.spyOn(api, 'clone').mockResolvedValue({
      secret: { appName: 'Blog', name: 'K' },
      results: [{ env: 'prod', ok: true, detail: null }, { env: 'dev', ok: false, detail: 'not listed' }],
    } as never)
    const said = vi.spyOn(toast, 'error')
    await copySecret('k', { appId: 'a', name: 'K' })
    expect(said).toHaveBeenCalledWith('K was copied into Blog, but not everywhere. Development: not listed', expect.anything())
  })
})

describe('Home with something typed', () => {
  const onHome = () => {
    const pushState = vi.fn()
    const replaceState = vi.fn()
    vi.stubGlobal('window', { scrollY: 0, scrollTo: vi.fn(), location: { pathname: '/', hash: '' }, history: { state: null, pushState, replaceState, back: vi.fn() } })
    vi.stubGlobal('document', { querySelector: () => null })
    Object.assign(state, { view: 'home', keyId: null, replacing: false })
    return { pushState, replaceState }
  }

  it.each([
    ['the menu', () => go('history')],
    ['the browser', () => follow('/history', '')],
    ['the browser, to a key', () => follow('/keys/a', '')],
    ['a key he presses', () => openKey('a')],
  ])('stays on a no, by %s', (by, leave) => {
    const { pushState, replaceState } = onHome()
    guard.ask = vi.fn(() => false)
    leave()
    expect(state).toMatchObject({ view: 'home', keyId: null, listPlace: null })
    expect(guard.ask).toHaveBeenCalledTimes(1)
    if (by.startsWith('the browser')) expect(pushState).toHaveBeenCalledWith(null, '', '/')
    else expect(pushState).not.toHaveBeenCalled()
    expect(replaceState).not.toHaveBeenCalled()
    guard.ask = null
  })

  it('opens the key on a yes, and asks once', () => {
    const { pushState } = onHome()
    const ask = vi.fn(() => true)
    guard.ask = ask
    openKey('a')
    expect(state.keyId).toBe('a')
    expect(pushState).toHaveBeenCalledWith({ fromList: true }, '', '/keys/a')
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('does not ask when its own menu entry is pressed again', () => {
    onHome()
    const ask = vi.fn(() => false)
    guard.ask = ask
    go('home')
    follow('/', '')
    expect(ask).not.toHaveBeenCalled()
    guard.ask = null
  })
})

describe('the page of agent tokens', () => {
  afterEach(() => vi.unstubAllEnvs())
  const opened = (path: string, hash: string) => {
    vi.stubGlobal('window', { history: { state: null }, scrollTo: () => {} })
    vi.stubGlobal('document', { querySelector: () => null })
    follow(path, hash)
    return [state.view, pathNow()]
  }

  it.each([['/tokens', ''], ['/tokens/', ''], ['/', '#tokens']])('is Home on a computer\'s own Keystore, and opens elsewhere, at %s%s', (path, hash) => {
    expect(opened(path, hash)).toEqual(['tokens', '/tokens'])
    vi.stubEnv('VITE_COMPUTER', '1')
    expect(opened(path, hash)).toEqual(['home', '/'])
    expect(opened('/history', '')).toEqual(['history', '/history'])
  })
})
