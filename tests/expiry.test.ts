import { describe, expect, it } from 'vitest'
import { afterReplace, expiryWords, providerUrl, readExpiry, whatItIs } from '../shared/expiry'

const described = (expires: string, from = 'openai.com account Anna') => `Replies key | shop-api reads it | ${from} | ${expires} | shop-api`
// Local dates, so the expectations hold in any time zone.
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d)
const TODAY = new Date(2026, 11, 22, 23, 50)

describe('readExpiry', () => {
  it.each([
    ['never', 'never'],
    ['27 Oct 2028', day(2028, 10, 27)],
    ['2028-10-27', day(2028, 10, 27)],
    ['1 January 2027', day(2027, 1, 1)],
    ['Feb 2028', day(2028, 2, 29)],
    ['September 2027', day(2027, 9, 30)],
    ['not known, checked 22 Dec 2026', 'unknown'],
    ['no longer valid: LINE rejects it (checked 2026-12-22)', 'unknown'],
    ['31 Feb 2027', 'unknown'],
    ['2027-13-01', 'unknown'],
    ['00 Oct 2028', 'unknown'],
    ['2028-10-00', 'unknown'],
    ['Oct 27, 2028', day(2028, 10, 27)],
    ['27 Oct 2028.', day(2028, 10, 27)],
    ['27-Oct-2028', day(2028, 10, 27)],
    ['27th Oct 2028', day(2028, 10, 27)],
    ['2028-10', day(2028, 10, 31)],
    ['27/10/2028', 'unknown'],
  ])('reads "%s"', (part, answer) => {
    expect(readExpiry(described(part))).toEqual(answer)
  })

  it('does not know without the five parts', () => {
    expect(readExpiry(null)).toBe('unknown')
    expect(readExpiry('Replies and embeddings')).toBe('unknown')
    expect(readExpiry('a | b | c | never')).toBe('unknown')
  })
})

describe('expiryWords', () => {
  it.each([
    [day(2027, 1, 15), 'Expires in 24 days', true],
    [day(2027, 1, 21), 'Expires in 30 days', true],
    [day(2027, 1, 22), 'Expires 22 Jan 2027', false],
    [day(2027, 8, 12), 'Expires 12 Aug 2027', false],
    [day(2026, 12, 23), 'Expires in 1 day', true],
    [day(2026, 12, 22), 'Expires today', true],
    [day(2026, 12, 21), 'Expired 1 day ago', true],
    [day(2026, 12, 19), 'Expired 3 days ago', true],
  ])('words %s', (date, text, warn) => {
    expect(expiryWords(date, TODAY)).toEqual({ text, warn })
  })

  it('says never and not known without a warning', () => {
    expect(expiryWords('never', TODAY)).toEqual({ text: 'Never expires', warn: false })
    expect(expiryWords('unknown', TODAY)).toEqual({ text: 'Expiry not known', warn: false })
  })
})

describe('afterReplace', () => {
  const on = day(2026, 12, 24)
  const mail = (expires: string) => `Mail key | the shop | resend.com | ${expires} | shop`

  it.each(['2027-05-10', '2 Dec 2027', 'Jan 2027'])('takes out the date "%s"', (date) => {
    const after = afterReplace(mail(date), on)
    expect(after).toBe(mail('not known, replaced 24 Dec 2026'))
    expect(readExpiry(after)).toBe('unknown')
  })

  it.each([mail('never'), mail('not known'), mail('not known, checked 22 Dec 2026'), 'a | b | 2027-05-10', null])('leaves "%s"', (text) => {
    expect(afterReplace(text, on)).toBe(text)
  })
})

describe('the other parts', () => {
  it('gives what the key is', () => {
    expect(whatItIs(described('never'))).toBe('Replies key')
    expect(whatItIs('free prose')).toBeNull()
  })

  it.each([
    ['https://platform.openai.com/api-keys, account Anna', 'https://platform.openai.com/api-keys'],
    ['openrouter.ai account Anna', 'https://openrouter.ai'],
    ['dash.cloudflare.com/profile (account Anna)', 'https://dash.cloudflare.com/profile'],
    ['made on the desktop by keystore', null],
    ['Anna at openai.com', null],
    ['javascript:alert(1)', null],
    ['openai.com@evil.example account', null],
    ['https://openai.com@evil.example/', null],
    ['https://example.com:8443/keys', 'https://example.com:8443/keys'],
    ['https://example.com?tab=keys', 'https://example.com?tab=keys'],
    ['example.com#keys, account Anna', 'https://example.com#keys'],
    ['https://example.com/keys.', 'https://example.com/keys'],
    ['openrouter.ai: account Anna', 'https://openrouter.ai'],
    ['http://example.com', 'https://example.com'],
    ['https://docs.example.com/setup.py', 'https://docs.example.com/setup.py'],
    ['keys.py on the laptop', null],
    ['node.js script', null],
    ['keystore.local file', null],
    ['README.md in the repo', null],
    ['deploy.ps1', null],
  ])('finds the page in "%s"', (from, url) => {
    expect(providerUrl(described('never', from))).toBe(url)
  })
})
