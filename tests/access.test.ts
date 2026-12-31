import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type CryptoKey, type JWK } from 'jose'
import worker from '../worker/index'
import { whoIs } from '../worker/access'
import type { ApiBootstrap, ApiTokenMinted } from '../shared/types'

// Production identity is Access's signed token. The team's keys are served by a stubbed fetch, so nothing leaves the test.
const BASE = 'http://keystore.test'
const TEAM = 'https://example.cloudflareaccess.com'
const AUD = 'aud-keystore'
const KID = 'test-key'

let good: CryptoKey
let other: CryptoKey
let jwks: { keys: JWK[] }

beforeAll(async () => {
  const pair = await generateKeyPair('RS256')
  good = pair.privateKey
  other = (await generateKeyPair('RS256')).privateKey
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' }] }
})

afterEach(() => vi.unstubAllGlobals())

function serveKeys() {
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL) => {
      expect(String(input instanceof Request ? input.url : input)).toBe(`${TEAM}/cdn-cgi/access/certs`)
      return Response.json(jwks)
    },
  )
}

function token(over: { key?: CryptoKey; aud?: string; iss?: string; exp?: string | number; email?: string } = {}) {
  return new SignJWT({ email: over.email ?? 'owner@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuer(over.iss ?? TEAM)
    .setAudience(over.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(over.exp ?? '5m')
    .sign(over.key ?? good)
}

function production(over: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = { ENVIRONMENT: 'production', POLICY_AUD: AUD, TEAM_DOMAIN: TEAM, ...over }
  return new Proxy(env, { get: (target, key) => (key in values ? values[key as string] : Reflect.get(target, key)) }) as typeof env
}

function bootstrap(headers: Record<string, string>, e = production()) {
  return worker.fetch(new Request(`${BASE}/api/bootstrap`, { headers }), e)
}

describe('Cloudflare Access token in production', () => {
  it('identifies the email in a valid token', async () => {
    serveKeys()
    const response = await bootstrap({ 'cf-access-jwt-assertion': await token({ email: 'someone@example.com' }) })
    expect(response.status).toBe(200)
    expect(((await response.json()) as ApiBootstrap).me.email).toBe('someone@example.com')
  })

  it('never trusts the plain email header', async () => {
    serveKeys()
    expect((await bootstrap({ 'cf-access-authenticated-user-email': 'owner@example.com' })).status).toBe(401)
  })

  it('refuses a token signed by another key', async () => {
    serveKeys()
    expect((await bootstrap({ 'cf-access-jwt-assertion': await token({ key: other }) })).status).toBe(401)
  })

  it('refuses the wrong audience, the wrong issuer and an expired token', async () => {
    serveKeys()
    expect((await bootstrap({ 'cf-access-jwt-assertion': await token({ aud: 'someone-else' }) })).status).toBe(401)
    expect((await bootstrap({ 'cf-access-jwt-assertion': await token({ iss: 'https://evil.cloudflareaccess.com' }) })).status).toBe(401)
    expect((await bootstrap({ 'cf-access-jwt-assertion': await token({ exp: Math.floor(Date.now() / 1000) - 60 }) })).status).toBe(401)
  })

  it('identifies nobody when POLICY_AUD or TEAM_DOMAIN is missing, even with a good token', async () => {
    serveKeys()
    const headers = { 'cf-access-jwt-assertion': await token() }
    expect((await bootstrap(headers, production({ POLICY_AUD: undefined }))).status).toBe(401)
    expect((await bootstrap(headers, production({ TEAM_DOMAIN: undefined }))).status).toBe(401)
    // The example config ships both empty.
    expect((await bootstrap(headers, production({ POLICY_AUD: '' }))).status).toBe(401)
    expect((await bootstrap(headers, production({ TEAM_DOMAIN: '' }))).status).toBe(401)
  })

  it('takes the key set as a parameter, and the full certs URL as the team domain', async () => {
    const keys = createLocalJWKSet(jwks)
    const request = new Request(BASE, { headers: { 'cf-access-jwt-assertion': await token() } })
    const e = { ENVIRONMENT: 'production', POLICY_AUD: AUD, TEAM_DOMAIN: `${TEAM}/cdn-cgi/access/certs` }
    expect(await whoIs(request, e, keys)).toBe('owner@example.com')
    expect(await whoIs(request, { ...e, POLICY_AUD: 'other' }, keys)).toBeNull()
  })

  it('leaves the agent door to its bearer token, with no Access token', async () => {
    const minted = (await (
      await worker.fetch(
        new Request(`${BASE}/api/tokens`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: BASE },
          body: JSON.stringify({ name: 'ask window' }),
        }),
        env,
      )
    ).json()) as ApiTokenMinted
    const response = await worker.fetch(
      new Request(`${BASE}/api/agent/whoami`, { headers: { authorization: `Bearer ${minted.token}` } }),
      production(),
    )
    expect(response.status).toBe(200)
  })

  it('signs in as the development user only when ENVIRONMENT says development', async () => {
    const response = await bootstrap({}, production({ ENVIRONMENT: 'development' }))
    expect(((await response.json()) as ApiBootstrap).me.email).toBe('you@localhost')
  })

  it('lets nobody in when ENVIRONMENT is unset', async () => {
    const response = await bootstrap({}, production({ ENVIRONMENT: undefined }))
    expect(response.status).not.toBe(200)
  })
})
