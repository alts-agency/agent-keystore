import { destinationFor } from '../../shared/naming'
import { providerName } from '../../shared/providers'
import { ENVS, type ApiSecret, type TargetEnv } from '../../shared/types'
import type { ConsoleKey } from './console-types'
import { inKeysFolder } from './keypage'
import { ownTests, projectName } from './keys'
import type { DeskRequest } from './request-types'
import { requests } from './requests'
import { state as store } from './store'

// A key its provider refused, without a browser: where it was refused, what Home's card shows of it, and the asks that
// stand in for that card. The card says only what is always true: nothing records who ran the last test.

export interface Refusal {
  /** Where the last test was refused. */
  envs: TargetEnv[]
  /** Those of them a save from here reaches. */
  fixable: TargetEnv[]
}

/** The environments a replace opens a row for. */
export function heldEnvs(key: ConsoleKey, secret: ApiSecret | null): TargetEnv[] {
  if (secret) return ENVS.filter((env) => secret.envs.some((e) => e.env === env && e.state !== 'deleted'))
  return ENVS.filter((env) => key.places.some((p) => p.env.toLowerCase() === env && inKeysFolder(key, p)))
}

/** Null when no place was refused: the same rule as a red square. */
export function refusalOf(key: ConsoleKey, secret: ApiSecret | null): Refusal | null {
  const refused = ownTests(key, secret).filter((one) => one.test?.state === 'refused').map((one) => one.env)
  if (!refused.length) return null
  const inReach = secret
    ? secret.envs.filter((e) => e.state !== 'deleted' && e.test.state === 'refused').map((e) => e.env as string)
    : key.places.filter((p) => p.test?.state === 'refused' && inKeysFolder(key, p)).map((p) => p.env.toLowerCase())
  return { envs: ENVS.filter((env) => refused.includes(env)), fixable: ENVS.filter((env) => inReach.includes(env)) }
}

/** What the places a save to `env` reaches hold now; null for one whose value is not known. */
export function printsIn(key: ConsoleKey, secret: ApiSecret | null, env: TargetEnv): (string | null)[] {
  if (!secret) return key.places.filter((p) => p.env.toLowerCase() === env && inKeysFolder(key, p)).map((p) => p.fingerprint)
  const cloud = key.places.filter((p) => p.machine === 'cloudflare')
  // A uat place recorded before uat had its own name says dev, so then the script tells.
  const at = cloud.filter((p) => p.where_at === destinationFor(secret.kind, secret.worker, env))
  return (at.length ? at : cloud.filter((p) => p.env.toLowerCase() === env)).map((p) => p.fingerprint)
}

/** A key in the shape of a request, which is what the card draws. Nobody asked, so no agent and no time, and a reason only while it is refused. */
export function cardRow(id: string, key: ConsoleKey, refusal: Refusal | null): DeskRequest {
  return {
    id,
    key: key.key,
    project: key.appName ?? projectName(store.apps, key.app),
    why: refusal ? `${providerName(key.provider) ?? 'The provider'} did not accept this key.` : '',
    kind: 'replace',
    group_id: null,
    ticked: true,
    superseded: false,
    env: 'PROD',
    provider: key.provider ?? '',
    provider_page: null,
    steps: [],
    where: 'file',
    paid: key.paid,
    cost: null,
    asked_by: { machine: '', agent: '', session: '' },
    asked_at: 0,
    expires_at: 0,
    fields: [],
    state: 'waiting',
    progress: null,
    result: null,
    error: null,
  }
}

/** An agent's asks for this key, a new one or a replace, for any environment. A row names its key by its project's name. */
export function asksFor(key: ConsoleKey, rows = requests.visible.value): DeskRequest[] {
  const project = key.appName ?? projectName(store.apps, key.app)
  return rows.filter((r) => {
    // The owner's own replace was asked by nobody.
    if (r.why === null) return false
    const group = r.group_id && requests.groups.value.find((g) => g.id === r.group_id)
    return group ? group.secret_id === key.id : r.key === key.key && r.project === project
  })
}

/** It can still be answered, or is being saved. */
export const isOpen = (r: DeskRequest): boolean => r.state === 'saving' || ((r.state === 'waiting' || r.state === 'failed') && !r.superseded)

/** By key, environment and refused fingerprint: what the place held before that save. It is an old key still, and nobody else keeps it. */
const before = new Map<string, Set<string>>()
export function keepBefore(keyId: string, r: DeskRequest, held: (string | null)[]): void {
  const print = r.result?.fingerprint
  if (!print) return
  const at = `${keyId} ${r.env.toLowerCase()} ${print}`
  const known = before.get(at) ?? new Set()
  for (const one of held) if (one && one !== print) known.add(one)
  before.set(at, known)
}
/** What a place held before the refused key it holds now. */
export const heldBefore = (keyId: string, env: TargetEnv, now: (string | null)[]): string[] =>
  now.flatMap((print) => [...(before.get(`${keyId} ${env} ${print}`) ?? [])])
