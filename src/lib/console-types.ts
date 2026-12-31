// The console's side of contract v3: the shapes the Worker answers with for keys and apps. A value is never in any of them.
import type { ApiApp } from '../../shared/types'

export type PlaceKind = 'worker' | 'pages' | 'file' | 'env_file' | 'host'
export type TestVerdict = 'works' | 'refused' | 'no_answer' | 'unverified'

export interface KeyPlace {
  id: string
  kind: PlaceKind
  /** A script, a Pages project, a path or a host. */
  where_at: string
  /** laptop | desktop | both | cloudflare | this computer (of a computer's own Keystore) | a host name */
  machine: string
  env: string
  fingerprint: string | null
  checked_at: string | null
  /** The place's own last test: dev and prod may hold different keys. Absent only from a Worker older than this page. */
  test?: ConsoleKey['test']
  /** What the daily look on Cloudflare found; null when it does not know. Absent on any other place and from a Worker older than this page. */
  on_cloudflare?: 'there' | 'gone' | null
  /** On a computer's own Keystore: a place there that no save reaches, as it is not in the keys folder in use. */
  elsewhere?: true
  /** On a computer's own Keystore, of a Cloudflare place: the name the key has there and the account; null when it was not pushed from here. */
  cloudflare_name?: string | null
  cloudflare_account?: string | null
}

export interface ConsoleKey {
  id: string
  key: string
  app: string
  /** The project's name, as a request's row says it. Absent only from a Worker older than this page. */
  appName?: string
  /** `file`: it began as a key file, though Cloudflare may hold it too by now. */
  where?: 'file' | 'cloudflare'
  provider: string | null
  /** What the key is for, in a few words. */
  details: string | null
  paid: boolean
  envs: string[]
  places: KeyPlace[]
  /** The last push to Cloudflare did not land everywhere. */
  pushFailed: boolean
  test: { state: TestVerdict; at: string | null; detail: string | null }
  created_at: string
  updated_at: string
  differs: boolean
}

/** An app as /api/apps now answers: a non-Cloudflare app has an empty `worker`. */
export type ConsoleApp = ApiApp
