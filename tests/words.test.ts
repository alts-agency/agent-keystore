import { describe, expect, it } from 'vitest'
import { historyColor, historyDays, historyUnder, historyWords } from '../src/lib/format'
import { cloudflareProjects, workerProjects } from '../src/lib/keys'

// Rows already stored keep what was written; History leaves it out on screen.
describe('the second line of a History row', () => {
  const line = (over: Record<string, unknown>, me = 'anna@example.com') =>
    historyUnder({ action: 'create', appName: 'Tv Guide', actor: 'agent:ask window', detail: null, ...over } as Parameters<typeof historyUnder>[0], me)

  it('shows no fingerprint and no name of a token', () => {
    expect(line({ detail: 'fingerprint 9c41d7e2' })).toBe('Your agent')
  })

  it('says a file project the new way', () => {
    expect(line({ action: 'app', detail: 'not on Cloudflare' })).toBe('Your agent · Keys kept in files')
  })

  it("leaves a failure's sentence and an ask's reason as they are", () => {
    expect(line({ actor: 'owner@example.com', detail: 'refused by Cloudflare' })).toBe('owner@example.com · refused by Cloudflare')
    expect(line({ action: 'ask', actor: 'Claude on the desktop', detail: 'fingerprint 9c41d7e2' })).toBe('Tv Guide · Claude on the desktop · fingerprint 9c41d7e2')
  })

  it.each([
    ['anna@example.com', 'You'],
    ['Anna@Example.com', 'You'],
    ['owner@example.com', 'owner@example.com'],
    ['agent:askpage', 'Your agent'],
    ['agent:keystore', 'Your agent'],
    ['app:shop-worker', 'shop-worker'],
    ['Claude on the laptop', 'Claude on the laptop'],
    ['Keystore', 'Keystore'],
  ])('says %s as %s', (actor, said) => {
    expect(line({ actor })).toBe(said)
  })

  it('knows him however the signed-in address is written', () => {
    expect(line({ actor: 'anna@example.com' }, 'Anna@Example.com')).toBe('You')
  })

  it('names the daily test by what it writes, and only on a test', () => {
    expect(line({ action: 'test', actor: 'agent:askpage', detail: 'Refused by OpenRouter' })).toBe('Daily test · Refused by OpenRouter')
    expect(line({ action: 'test', actor: 'agent:askpage', detail: 'Works again' })).toBe('Daily test · Works again')
    expect(line({ action: 'test', actor: 'app:shop-worker', detail: 'refused: 401' })).toBe('shop-worker · refused: 401')
    expect(line({ action: 'replace', actor: 'anna@example.com', detail: 'refused by Cloudflare' })).toBe('You · refused by Cloudflare')
    expect(line({ action: 'ask', actor: 'agent:askpage', detail: 'Works again' })).toBe('Tv Guide · Your agent · Works again')
  })
})

describe('the colour of a History icon', () => {
  it.each([
    ['delete', 'ok', null, 'muted'],
    ['create', 'ok', 'fingerprint 9c41d7e2', 'muted'],
    ['replace', 'ok', null, 'muted'],
    ['app', 'ok', 'not on Cloudflare', 'muted'],
    ['ask', 'expired', 'Refused by nobody', 'muted'],
    ['ask', 'cancelled', null, 'muted'],
    ['test', 'failed', 'Refused by OpenRouter', 'bad'],
    ['test', 'failed', 'refused: 401', 'bad'],
    ['test', 'failed', 'no_answer: timed out', 'muted'],
    ['test', 'failed', 'unverified: refused: no', 'muted'],
    ['test', 'failed', null, 'muted'],
    ['test', 'ok', 'Works again', 'ok'],
    ['test', 'ok', 'works: 200', 'ok'],
    ['create', 'failed', 'refused by Cloudflare', 'warn'],
    ['replace', 'failed', 'Cloudflare said no', 'warn'],
    ['delete', 'failed', null, 'warn'],
    ['ask', 'failed', 'Refused by Cloudflare', 'warn'],
    ['check', 'failed', 'the Worker shop-old', 'warn'],
  ] as const)('%s, %s, %s: %s', (action, state, detail, colour) => {
    expect(historyColor({ action, state, detail })).toBe(`var(--color-${colour})`)
  })
})

describe('the days of History', () => {
  // Local times, as the reader's clock has them.
  const at = (...when: [number, number, number, number, number]) => ({ at: new Date(...when).toISOString() })
  const now = new Date(2026, 11, 26, 15, 30)

  it('puts each line under its day, each day once, newest first', () => {
    const late = at(2026, 11, 26, 15, 0)
    const early = at(2026, 11, 26, 0, 1)
    const before = at(2026, 11, 25, 23, 59)
    const older = at(2026, 11, 23, 14, 5)
    expect(historyDays([late, early, before, older], now)).toEqual([
      { day: 'Today', entries: [late, early] },
      { day: 'Yesterday', entries: [before] },
      { day: '23 Dec 2026', entries: [older] },
    ])
  })

  it('finds yesterday across a new year, and keeps the same day of another year apart', () => {
    const days = historyDays([at(2026, 11, 31, 9, 0), at(2026, 0, 1, 9, 0)], new Date(2027, 0, 1, 0, 5))
    expect(days.map(({ day }) => day)).toEqual(['Yesterday', '1 Jan 2026'])
  })

  it('has no day without a line', () => {
    expect(historyDays([], now)).toEqual([])
  })
})

describe('a key the daily look no longer found on Cloudflare', () => {
  const entry = { action: 'check', appName: 'Shop', state: 'failed', actor: 'Keystore', detail: 'the Worker shop-old' } as const

  it('says so in words', () => {
    expect(historyWords(entry)).toBe('Not found on Cloudflare, Shop')
    expect(historyUnder(entry, 'anna@example.com')).toBe('Keystore · the Worker shop-old')
  })

  it('leaves the other lines as they were', () => {
    const said = (action: string, state: string) => historyWords({ action, state, appName: 'Shop' } as Parameters<typeof historyWords>[0])
    expect(said('replace', 'ok')).toBe('Replaced in Shop')
    expect(said('test', 'failed')).toBe('Tested in Shop, failed')
    expect(said('app', 'ok')).toBe('Project added')
    expect(said('ask', 'expired')).toBe('Asked for, no answer in time')
    expect(said('ask', 'failed')).toBe('Asked for, not saved')
  })
})

describe('what each project list offers', () => {
  const apps = [
    { name: 'files', worker: '', kind: 'worker' },
    { name: 'api', worker: 'api', kind: 'worker' },
    { name: 'site', worker: 'site', kind: 'pages' },
  ]

  it('knows a project on Cloudflare by its Worker or Pages project', () => {
    expect(cloudflareProjects(apps).map((a) => a.name)).toEqual(['api', 'site'])
  })

  it('makes a token for one project only for a Worker', () => {
    expect(workerProjects(apps).map((a) => a.name)).toEqual(['api'])
  })
})
