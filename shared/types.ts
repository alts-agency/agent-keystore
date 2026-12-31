// The contract between the Worker and the app. One file so a field renamed here breaks the build on both sides.

/** A Worker family, or a Cloudflare Pages project (Secrets Store cannot bind into Pages). */
export type AppKind = 'worker' | 'pages'

export const ENVS = ['prod', 'uat', 'dev'] as const
export type TargetEnv = (typeof ENVS)[number]

/** The one place that names the environments on screen. */
export const ENV_LABEL: Record<TargetEnv, string> = {
  prod: 'Live',
  uat: 'Testing',
  dev: 'Development',
}

/** For a place or a key, which carry the environment as a plain string in either case. */
export const envName = (env: string): string => ENV_LABEL[env.toLowerCase() as TargetEnv] ?? env

/** The Worker says these and the console compares with the first, so each is written once. */
export const KEY_GONE = 'This key is not in Keystore any more.'
export const PROJECT_GONE = 'This project is not in Keystore.'

export function isEnv(value: unknown): value is TargetEnv {
  return typeof value === 'string' && (ENVS as readonly string[]).includes(value)
}

export type SecretState = 'in_cloudflare' | 'push_failed' | 'stale' | 'deleted'

/** What the window saw when it last tried the value against its service, and when. */
export type TestState = 'works' | 'refused' | 'no_answer' | 'unverified'

export interface ApiTest {
  state: TestState
  at: string | null
  detail: string | null
}

/** One verdict over the tests of several files: refused if any was, else works if any does. Within one, the newest. */
export function verdictOf(tests: ApiTest[]): ApiTest {
  const newest = (state: TestState) => tests.filter((t) => t.state === state).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0]
  return newest('refused') ?? newest('works') ?? newest('no_answer') ?? { state: 'unverified', at: null, detail: null }
}

/** A check without a value: the app's Worker puts its own binding where {value} is and reports the verdict. */
export interface TestRecipe {
  method: string
  url: string
  headers: Record<string, string>
  okStatus: number[]
  okJson: Record<string, unknown>
  body: string
}

export interface ApiApp {
  id: string
  name: string
  slug: string
  kind: AppKind
  /** The Worker's name; for a Pages app, the Pages project's name. */
  worker: string
  repo: string | null
  secrets: number
  /** Keys of this app, Cloudflare and file keys alike. */
  keys: number
  /** False for an app whose keys are files: it has no Worker or Pages project. */
  cloudflare: boolean
}

export interface ApiEnvState {
  env: TargetEnv
  state: SecretState
  pushedAt: string | null
  binding: string | null
  storeName: string | null
  /** The wrangler `secrets_store_secrets` entry to paste; null for a Pages app or a failed push. */
  paste: string | null
  test: ApiTest
}

export interface ApiSecret {
  id: string
  name: string
  appId: string
  appName: string
  appSlug: string
  kind: AppKind
  worker: string
  label: string | null
  provider: string | null
  providerRef: string | null
  clonedFrom: string | null
  details: string | null
  preview: string
  fingerprint: string
  length: number
  state: SecretState
  pushedAt: string | null
  replacedAt: string | null
  updatedAt: string
  envs: ApiEnvState[]
  test: ApiTest
  testRecipe: TestRecipe | null
}

export interface ApiActivity {
  id: number
  name: string
  appName: string
  /** Null for an app an agent registered: that line has no environment. */
  env: TargetEnv | null
  /** `ask` is a request that ended without a key; its state says how, its detail why it was asked or what failed. `check` is the daily look on
   *  Cloudflare that no longer found the key; its detail names the Worker or project. `push` is a key of a computer's own Keystore that was
   *  pushed; its detail names the Worker and the name there. */
  action: 'create' | 'replace' | 'delete' | 'test' | 'app' | 'ask' | 'check' | 'push'
  state: 'ok' | 'failed' | 'expired' | 'cancelled'
  detail: string | null
  actor: string
  at: string
}

export interface ApiToken {
  id: string
  name: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
  /** Null for an agent token; an app token is scoped to one app and may only read its recipes and report checks. */
  appId: string | null
  appName: string | null
}

export interface ApiBootstrap {
  me: { email: string }
  mock: boolean
  /** A live Keystore lacks one of its Cloudflare settings: every save, copy and delete there is refused. */
  unconnected: boolean
  environment: string
  apps: ApiApp[]
  secrets: ApiSecret[]
  activity: ApiActivity[]
  tokens: ApiToken[]
}

export interface ApiPushResult {
  env: TargetEnv
  ok: boolean
  detail: string | null
}

export interface ApiSecretResult {
  secret: ApiSecret
  results: ApiPushResult[]
}

export interface ApiTokenMinted {
  token: string
  record: ApiToken
}
