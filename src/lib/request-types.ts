import type { ApiTest } from '../../shared/types'
// One key request as `GET /api/requests` answers it and the card shows it. One shape, written once.
export type Env = 'DEV' | 'UAT' | 'PROD'
export type RequestState = 'waiting' | 'saving' | 'saved' | 'cancelled' | 'expired' | 'failed'

export interface DeskField {
  name: string
  label: string
  secret: boolean
}

export interface DeskRequest {
  id: string
  key: string
  project: string
  /** Null for a replace the owner started. */
  why: string | null
  kind: 'new' | 'replace'
  group_id: string | null
  ticked: boolean
  /** A newer ask for the same key took over. */
  superseded: boolean
  env: Env
  provider: string
  provider_page: string | null
  steps: string[]
  where: 'local' | 'file' | 'cloudflare'
  paid: boolean
  cost: string | null
  asked_by: { machine: string; agent: string; session: string }
  asked_at: number
  expires_at: number
  fields: DeskField[]
  state: RequestState
  progress: { done: number; steps: string[] } | null
  result: { length: number; fingerprint: string; tested: 'works' | 'refused' | 'no test' } | null
  error: string | null
}

/** What the replace page shows of the current key: every place it is in, and nothing of the value but the short form. */
export interface ReplaceGroup {
  id: string
  secret_id: string
  where: 'file' | 'cloudflare'
  short: string | null
  /** The key's own; each place has its own too. */
  test: ApiTest
  provider: string | null
  details: string | null
  /**
   * `pushable`, set by the console on a Worker's place that this replace does not reach: `Push to Cloudflare` gives it the new key. On
   * every replace card that is only a Worker with a file to push but without a name or an account there: the others have a tick.
   */
  places: { env: string; kind: string; machine: string; where_at: string; elsewhere: boolean; test?: ApiTest; pushable?: true }[]
}

/** What a computer's own Keystore answers of its sign-in at Cloudflare. With more than one account the Workers come only for a named one. */
export type CloudflareNames = { signedIn: false } | { signedIn: true; error: string } | { signedIn: true; accounts: { id: string; name: string }[]; workers?: string[] }

export interface PushTarget {
  env: 'prod' | 'dev'
  account: string
  worker: string
  name: string
  replace: boolean
}
/** `error` is a whole sentence. `unsure`: the Worker may have the key, or has it; any other failure changed nothing there. */
export type Pushed = { ok: true } | { ok: false; taken: true } | { ok: false; signedIn: false } | { ok: false; error: string; unsure?: true }
