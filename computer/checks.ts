// Asks a key's own provider once whether it takes the key: the one call that carries a value out of this computer. Each address is
// fixed here: one that an ask brings along is never called, as it could send the key anywhere.
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'

export type Verdict = 'works' | 'refused' | 'no test'
export type TryKey = (provider: unknown, value: string) => Promise<Verdict>

/** Each only reads. `refused`: the answer to a key that is none, seen 29 Dec 2026. */
interface Check {
  url: string
  headers: (value: string) => Record<string, string>
  refused: { status: number; says: (body: any) => boolean }
  /** A good secret of this provider that is no API key. */
  other: RegExp
}

const TRY_MS = 8_000
// Node gives up on an address after 250 ms: from far away or on a slow line no provider would ever be reached.
setDefaultAutoSelectFamilyAttemptTimeout(2_000)

/** What signs a webhook. */
const WEBHOOK = /^whsec_/

const bearer = (value: string) => ({ authorization: `Bearer ${value}` })

const CHECKS = new Map<string, Check>([
  ['resend', {
    url: 'https://api.resend.com/domains',
    headers: bearer,
    refused: { status: 400, says: (body) => body?.name === 'validation_error' && body.message === 'API key is invalid' },
    other: WEBHOOK,
  }],
  ['openai', {
    url: 'https://api.openai.com/v1/models',
    headers: bearer,
    refused: { status: 401, says: (body) => body?.error?.code === 'invalid_api_key' },
    other: WEBHOOK,
  }],
  ['anthropic', {
    url: 'https://api.anthropic.com/v1/models',
    headers: (value) => ({ 'x-api-key': value, 'anthropic-version': '2023-06-01' }),
    refused: { status: 401, says: (body) => body?.error?.type === 'authentication_error' },
    other: WEBHOOK,
  }],
  ['github', {
    url: 'https://api.github.com/user',
    headers: (value) => ({ ...bearer(value), 'user-agent': 'Keystore' }),
    refused: { status: 401, says: (body) => body?.message === 'Bad credentials' },
    // An OAuth client secret. A token from before April 2021 looks the same, so of that one nothing is said either.
    other: /^[0-9a-f]{40}$/,
  }],
])

/** None for a secret that is no API key: a provider refuses that as it refuses a bad key. Any other such one the ask has to tell, by naming no provider. */
function checkOf(provider: unknown, value: string): Check | undefined {
  const check = typeof provider === 'string' ? CHECKS.get(provider.toLowerCase()) : undefined
  return check?.other.test(value) ? undefined : check
}

export const hasCheck = (provider: unknown, value: string): boolean => !!checkOf(provider, value)

/**
 * Never throws, and gives back nothing but the verdict: an answer can repeat a part of the key, and an error the whole of it. Any
 * other refusal is no proof that the key is bad: one with few rights gets it too.
 */
export const tryKey: TryKey = async (provider, value) => {
  const check = checkOf(provider, value)
  if (!check) return 'no test'
  try {
    const answer = await fetch(check.url, { headers: check.headers(value), redirect: 'manual', signal: AbortSignal.timeout(TRY_MS) })
    const body = await answer.json()
    if (answer.status === 200) return 'works'
    return answer.status === check.refused.status && check.refused.says(body) ? 'refused' : 'no test'
  } catch {
    return 'no test'
  }
}
