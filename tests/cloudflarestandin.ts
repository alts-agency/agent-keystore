import http from 'node:http'
import type { AddressInfo } from 'node:net'

// A stand-in for Cloudflare on this computer, as `wrangler` 4.162.0 and Keystore ask for a push. Every name and value is made up.

export type Answer = { status?: number; errors?: { code: number; message: string }[]; result?: unknown } | 'nothing'
/** Each account's Workers with their secrets. */
export type Workers = Record<string, Record<string, Record<string, string>>>

/** Asks `answer` for each call. Undefined refuses the renewal of a sign-in, and 'nothing' leaves the caller without an answer. */
export async function startCloudflare(answer: (method: string, path: string, body: string) => Promise<Answer | undefined>) {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (part) => (body += part)).on('end', async () => {
      const path = new URL(req.url!, 'http://localhost').pathname.replace('/client/v4', '')
      const said = await answer(req.method!, path, body)
      if (said === 'nothing') return
      if (!said) return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"invalid_grant"}')
      const { status = 200, errors = [], result = null } = said
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ success: status === 200, errors, messages: [], result }))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    /** What leads `wrangler` and Keystore there, with a home folder that is not this computer's own. */
    variables: (home: string): Record<string, string> => ({
      HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home,
      WRANGLER_TOKEN_URL: `${url}/token`, WRANGLER_AUTH_DOMAIN: '127.0.0.1:1', CLOUDFLARE_API_BASE_URL: `${url}/client/v4`,
    }),
    /** Ends the calls that got no answer. */
    hangUp: () => server.closeAllConnections(),
    close: () => void (server.closeAllConnections(), server.close()),
  }
}

/** What Cloudflare says to a call, by these Workers. `puts` gets each call that changes something there. */
export function answerOf(accounts: { id: string; name: string }[], workers: Workers, puts: string[], method: string, path: string, body: string): Answer {
  if (path === '/accounts') return { result: accounts }
  const [, account, worker, secrets] = /^\/accounts\/(\w+)\/workers\/scripts(?:\/([\w-]+)(\/secrets)?)?$/.exec(path) ?? []
  const there = workers[account!]
  if (!there) return { status: 404, errors: [{ code: 7003, message: 'no route' }] }
  if (!worker) return { result: Object.keys(there).map((id) => ({ id })) }
  if (method !== 'GET') puts.push(`${account} ${worker}${secrets ?? ''}`)
  // What `wrangler` does before it puts a secret into a Worker that is not there.
  if (!secrets) return (there[worker] = {}), { result: { id: worker } }
  if (!there[worker]) return { status: 404, errors: [{ code: 10007, message: 'This Worker does not exist on your account.' }] }
  if (method === 'GET') return { result: Object.keys(there[worker]).map((name) => ({ name, type: 'secret_text' })) }
  const { name, text, type } = JSON.parse(body)
  there[worker][name] = text
  return { result: { name, type } }
}

/** `keystore-push.toml` as the sign-in leaves it, in `.wrangler/config` of the home folder. */
export const signInFile = (token: string, hours = 1) =>
  `oauth_token = "${token}"\nrefresh_token = "madeup-refresh"\nexpiration_time = "${new Date(Date.now() + hours * 3_600_000).toISOString()}"\nscopes = [ "account:read" ]\n`
