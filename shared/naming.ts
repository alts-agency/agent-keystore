import type { AppKind, TargetEnv } from './types'

/**
 * A wrangler environment is a Worker of its own: production keeps the plain name, and every other environment is the
 * name with its suffix, which is what `wrangler deploy --env uat` creates.
 */
export function scriptFor(worker: string, env: TargetEnv): string {
  return env === 'prod' ? worker : `${worker}-${env}`
}

/** A Pages project has two environments and no UAT: prod is its production, dev is its preview. */
export function envsFor(kind: AppKind): TargetEnv[] {
  return kind === 'pages' ? ['prod', 'dev'] : ['prod', 'uat', 'dev']
}

export function pagesEnvFor(env: TargetEnv): 'production' | 'preview' {
  return env === 'prod' ? 'production' : 'preview'
}

/** What the value layer is given: the Worker's script for the environment, or the Pages project (the layer knows the environment). */
export function layerTarget(kind: AppKind, target: string, env: TargetEnv): string {
  return kind === 'pages' ? target : scriptFor(target, env)
}

/** What a destination is called for a person: the Worker script, or the Pages project with its environment. */
export function destinationFor(kind: AppKind, target: string, env: TargetEnv): string {
  return kind === 'pages' ? `${target} (${pagesEnvFor(env)})` : scriptFor(target, env)
}

/**
 * The Worker or Pages project a Cloudflare place names, or null when it names neither. Agents write places by hand, so
 * `shop-site (Pages secret)` is the Pages project `shop-site` whatever kind it was given.
 */
export function cloudflareTarget(place: { kind: string; where_at: string }): { kind: AppKind; name: string } | null {
  const pages = place.kind === 'pages' || place.where_at.endsWith('(Pages secret)')
  if (!pages && place.kind !== 'worker') return null
  const name = place.where_at.split(' (')[0]!.trim()
  return name && !name.startsWith('(') ? { kind: pages ? 'pages' : 'worker', name } : null
}
