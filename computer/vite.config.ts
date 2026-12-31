import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { isOwn, KEYS_HEADER, NOT_OWN } from '../shared/own'
import { namesCall, signInCalls } from './cloudflare'
import { callAt, fieldsIn, keySaves, keysFolder } from './keyfile'

// A computer's own Keystore: built and served with this config, by `vite preview`. This folder is a vite root of its own,
// because a build leaves a pointer in its root (.wrangler/deploy/config.json) that `vite preview` and `wrangler deploy` follow:
// with one root for both, the preview would serve the hosted build, and a deploy would take this one, which has no sign-in.
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// The Cloudflare plugin reads both when the server starts: it would serve a page that reads the whole database, and keep a
// record of every call and log line on the disk.
process.env.X_LOCAL_EXPLORER = 'false'
process.env.X_LOCAL_OBSERVABILITY = 'false'

/** Before anything else answers. The Worker asks the same of every /api/ call, as its process opens ports of its own beside this one. */
function answer(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  let own = false
  try {
    own = isOwn(new URL(`http://${req.headers.host}${req.url}`), (name) => req.headers[name]?.toString(), req.socket.localPort)
  } catch {
    // An address that is none is not its own.
  }
  if (own) return next()
  res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify({ error: NOT_OWN }))
}

const INSTRUCTIONS = at('../AGENT-INSTRUCTIONS.md')

/**
 * What an agent reads at /agent: that file with the real folder in it, as the agent works in another one. The folder stands
 * between double quotes of bash there, so what bash would read in it is escaped. Git on Windows may write the file's lines with
 * an end that bash does not take.
 */
function instructions(req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void): void {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || new URL(`http://${req.headers.host}${req.url}`).pathname !== '/agent') return next()
  const path = dirname(INSTRUCTIONS)
  const folder = (process.platform === 'win32' ? path.replaceAll('\\', '/') : path).replace(/["$`\\]/g, '\\$&')
  readFile(INSTRUCTIONS, 'utf8').then((text) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end(text.replaceAll('\r\n', '\n').replaceAll('KEYSTORE_FOLDER', () => folder))
  }, next)
}

/** On the Node part's own calls, which do not wait for it. */
const MARK = 'x-keystore-node'

/**
 * Behind `answer`: the save of an ask is taken here and never passed on, as the Worker cannot write files and its server can keep
 * traces of a call. The push of a key's file to a Worker, the sign-in at Cloudflare and the names of the Workers there are answered here too. Every other call waits only until the saves that an earlier run left open are ended, and the list of keys also
 * until the keys whose files were deleted by hand are off it. Each tells the Worker the keys folder: what a caller sends under that
 * name is written over. Only the Node part itself, which looked at Cloudflare, says that a key was pushed.
 */
function takeSaves({ middlewares, httpServer }: { middlewares: { use(handler: typeof answer): unknown }; httpServer: unknown }): void {
  const server = httpServer as Server
  const mark = randomUUID()
  const signsIn = signInCalls()
  let saves: ReturnType<typeof keySaves>
  const ready = new Promise<void>((done) => {
    server.once('listening', () => {
      saves = keySaves(callAt((server.address() as AddressInfo).port, { [MARK]: mark }), at('../.wrangler/computer/unnoted.json'))
      void saves.recover().finally(done)
    })
  })
  middlewares.use((req, res, next) => {
    const address = new URL(`http://${req.headers.host}${req.url}`)
    const { pathname } = address
    if (!pathname.startsWith('/api/')) return next()
    if (signsIn(req, res, pathname) || namesCall(req, res, address)) return
    req.headers[KEYS_HEADER] = encodeURIComponent(keysFolder())
    if (req.headers[MARK] === mark) return next()
    const say = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (/^\/api\/keys\/[^/]+\/pushed$/.test(pathname)) return say(404, { error: 'no such endpoint' })
    void ready.then(async () => {
      const [, save, push] = (req.method === 'POST' && /^\/api\/(?:requests\/([A-Za-z0-9_-]+)\/save|keys\/([A-Za-z0-9_-]+)\/push)$/.exec(pathname)) || []
      if (!save && !push) {
        if (req.method === 'GET' && pathname === '/api/keys') await saves.dropDeleted()
        return next()
      }
      // A call that breaks off before it is whole saves and pushes nothing.
      const fields = await fieldsIn(req).catch(() => ({}) as Record<string, unknown>)
      say(200, save ? await saves.save(save, fields.value) : await saves.push(push!, fields))
    })
  })
}

const own: Plugin = {
  name: 'keystore-own',
  configureServer(server) {
    server.middlewares.use(answer)
    server.middlewares.use(instructions)
    takeSaves(server)
  },
  configurePreviewServer(server) {
    server.middlewares.use(answer)
    server.middlewares.use(instructions)
    takeSaves(server)
  },
}

const listen = { host: '127.0.0.1', port: 5173, strictPort: true, cors: false }

export default defineConfig({
  root: at('.'),
  publicDir: at('../public'),
  plugins: [
    own,
    vue(),
    tailwindcss(),
    cloudflare({
      configPath: at('./wrangler.jsonc'),
      viteEnvironment: { name: 'worker' },
      persistState: { path: at('../.wrangler/computer') },
      inspectorPort: false,
    }),
  ],
  define: { 'import.meta.env.VITE_COMPUTER': JSON.stringify('1') },
  server: listen,
  preview: listen,
  resolve: {
    alias: { '@': at('../src') },
  },
})
