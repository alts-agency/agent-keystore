import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'vue-sonner'
import { LOAD_FAILED, revokeToken, state } from '../src/lib/store'
import type { ApiBootstrap } from '../shared/types'
import view from '../src/views/TokensView.vue?raw'

const token = (id: string, revokedAt: string | null = null) => ({
  id, name: id, prefix: 'ks_00000000', createdAt: '2026-11-28T03:20:00.000Z', lastUsedAt: null, revokedAt, appId: null, appName: null,
})
const boot = (...tokens: ReturnType<typeof token>[]) => ({ apps: [], secrets: [], tokens }) as unknown as ApiBootstrap
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const offAt = (id: string) => state.data!.tokens.find((one) => one.id === id)!.revokedAt

/** The DELETE answers as given; every read as `read` says. */
const server = (deleted: () => Response, read: (path: string) => Response) => {
  const sent: string[] = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (!init?.method) return read(path)
    sent.push(`${init.method} ${path}`)
    return deleted()
  })
  return sent
}
const away = () => {
  throw new TypeError('no network')
}

beforeEach(() => {
  state.data = boot(token('askpage'), token('lemon-shop-tests'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Object.assign(state, { data: null, keys: [], keysError: null, apps: [], loading: true, error: null })
})

it.each([
  ['is refused', () => json({ error: 'no such token' }, 400), 'no such token'],
  ['does not answer', away, 'Keystore could not be reached'],
])('a token stays live when the DELETE %s', async (_, deleted, reason) => {
  const said = vi.spyOn(toast, 'error')
  const sent = server(deleted, away)
  expect(await revokeToken('askpage')).toBe(false)
  expect(sent).toEqual(['DELETE /api/tokens/askpage'])
  expect(offAt('askpage')).toBeNull()
  expect(said).toHaveBeenCalledWith(reason, expect.anything())
})

it('a token is off when the DELETE worked and every read after it fails', async () => {
  const good = vi.spyOn(toast, 'success')
  const bad = vi.spyOn(toast, 'error')
  server(() => json({ revoked: true }), away)
  expect(await revokeToken('askpage')).toBe(true)
  expect(Date.parse(offAt('askpage')!)).toBeGreaterThan(Date.now() - 60_000)
  expect(offAt('lemon-shop-tests')).toBeNull()
  expect(good).toHaveBeenCalledWith('Token turned off')
  expect(bad).toHaveBeenCalledWith(LOAD_FAILED, expect.anything())
})

it("a token has the Worker's own date once the list is read again", async () => {
  const at = '2026-12-26T09:00:00.000Z'
  server(() => json({ revoked: true }), (path) => json(path === '/api/bootstrap' ? boot(token('lemon-shop-tests'), token('askpage', at)) : { keys: [], apps: [] }))
  expect(await revokeToken('askpage')).toBe(true)
  expect(offAt('askpage')).toBe(at)
})

it('the page has one button to create a token, its sentence, and no red', () => {
  expect(view.split('Create a token')).toHaveLength(2)
  expect(view).not.toContain('Create the first one')
  expect(view).toContain('>An agent uses a token to ask for, add and replace keys. It cannot read a key or delete one.</p>')
  expect(view).not.toContain('text-bad')
})

it('only the second press ends a token, and the second click of a double click is not one', () => {
  expect(view.match(/@click="forGood\(/g)).toHaveLength(1)
  expect(view).toMatch(/@click="forGood\([^\n]*>Turn off for good</)
  expect(view.match(/revokeToken\(/g)).toHaveLength(1)
  expect(view).toContain('if (event.detail > 1')
})

it('every column shows from md, and the question has its own line where there is no room beside them', () => {
  const heads = view.split('\n').filter((line) => line.includes('<TableHead ')).slice(1, 4)
  expect(heads.map((line) => />([^<]+)<\/TableHead>/.exec(line)![1])).toEqual(['Starts with', 'Last used', 'Created'])
  for (const line of heads) expect(line).toMatch(/ md:table-cell"/)
  expect(view.match(/ md:table-cell/g)).toHaveLength(6)
  expect(view).not.toMatch(/(lg|xl):table-cell/)
  expect(view).toMatch(/md:max-lg:whitespace-normal"[^\n]*\{\{ token\.name \}\}/)
  expect(view).toMatch(/const ASKS = '[^']*md:max-xl:absolute/)
  expect(view).toMatch(/const ASKS_ROW = '[^']*md:max-xl:relative/)
})
