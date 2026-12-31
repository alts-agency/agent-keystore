import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { unstable_startWorker } from 'wrangler'

// The real Worker and wrangler.jsonc with the files of `public/`, beside a page and a script that stand in for the build's.
const SENT = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' http://127.0.0.1:47802; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
}

let dir: string
let worker: Awaited<ReturnType<typeof unstable_startWorker>>

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'keystore-headers-'))
  cpSync('public', dir, { recursive: true })
  writeFileSync(join(dir, 'index.html'), '<title>Keystore</title>')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets/index.js'), 'export {}')
  worker = await unstable_startWorker({
    config: 'wrangler.jsonc',
    assets: dir,
    dev: { remote: false, persist: false, watch: false, logLevel: 'error', server: { port: 0 }, inspector: false },
  })
  await worker.ready
})

afterAll(async () => {
  await worker?.dispose()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

const ask = async (path: string, headers: Record<string, string> = {}) => {
  const res = await worker.fetch('http://keystore.test' + path, { headers })
  return { status: res.status, body: await res.text(), sent: Object.fromEntries(Object.keys(SENT).map((name) => [name, res.headers.get(name)])) }
}

it('sends the headers with the page, a path of the app and a script', async () => {
  expect(await ask('/')).toEqual({ status: 200, body: '<title>Keystore</title>', sent: SENT })
  expect(await ask('/assets/index.js')).toEqual({ status: 200, body: 'export {}', sent: SENT })
  // A browser's own navigation is answered by the assets, anything else goes through the Worker's binding.
  expect(await ask('/keys/x')).toEqual({ status: 200, body: '<title>Keystore</title>', sent: SENT })
  expect(await ask('/keys/x', { 'sec-fetch-mode': 'navigate' })).toEqual({ status: 200, body: '<title>Keystore</title>', sent: SENT })
})

it("lets the page reach the laptop's door", () => {
  const door = readFileSync('src/lib/laptop.ts', 'utf8').match(/\?\? '(http[^']+)'/)![1]
  expect(SENT['content-security-policy']).toContain(`connect-src 'self' ${door};`)
})
