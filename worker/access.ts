// Keystore has no login of its own: Cloudflare Access sits in front of it. In production the Worker does not believe
// a header; it verifies the signed token Access attaches (cf-access-jwt-assertion), so a request that reached it
// around Access (workers.dev, a stray route) is nobody. Locally there is no Access, so development (ENVIRONMENT=development, said out loud) is one named person;
// an unset or unknown ENVIRONMENT is nobody. A computer's own Keystore (ENVIRONMENT=computer, only in computer/wrangler.jsonc) has
// no sign-in either: whoever may call it is that one person, and `fetch` in index.ts asks shared/own.ts first who may.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

export interface AccessEnv {
  ENVIRONMENT?: string
  DEV_USER?: string
  /** The Access application's audience tag. */
  POLICY_AUD?: string
  /** `https://<team>.cloudflareaccess.com`, or the full `/cdn-cgi/access/certs` URL. */
  TEAM_DOMAIN?: string
}

const CERTS_PATH = '/cdn-cgi/access/certs'
const remoteKeys = new Map<string, JWTVerifyGetKey>()

function accessUrls(teamDomain: string): { issuer: string; certsUrl: URL } {
  const team = new URL(teamDomain)
  const certsUrl = team.pathname.endsWith(CERTS_PATH) ? team : new URL(CERTS_PATH, team.origin)
  return { issuer: team.origin, certsUrl }
}

/** `keys` is the signing-key source; tests pass a local set, production reads the team's (kept per certs URL). */
export async function whoIs(request: Request, env: AccessEnv, keys?: JWTVerifyGetKey): Promise<string | null> {
  if (env.ENVIRONMENT === 'development') return env.DEV_USER || 'you@localhost'
  if (env.ENVIRONMENT === 'computer') return 'you@localhost'
  if (env.ENVIRONMENT !== 'production') return null
  const token = request.headers.get('cf-access-jwt-assertion')
  if (!env.POLICY_AUD || !env.TEAM_DOMAIN || !token) return null
  try {
    const { issuer, certsUrl } = accessUrls(env.TEAM_DOMAIN)
    let source = keys ?? remoteKeys.get(certsUrl.href)
    if (!source) {
      source = createRemoteJWKSet(certsUrl)
      remoteKeys.set(certsUrl.href, source)
    }
    const { payload } = await jwtVerify(token, source, { issuer, audience: env.POLICY_AUD })
    return typeof payload.email === 'string' && payload.email ? payload.email : null
  } catch {
    return null
  }
}

/** A browser sends Origin on every write; anything but this host is refused, so a page elsewhere cannot write here. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return true
  try {
    return new URL(origin).host === new URL(request.url).host
  } catch {
    return false
  }
}
