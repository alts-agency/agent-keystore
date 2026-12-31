import { THIS_COMPUTER } from '../shared/own'
import { KEY_GONE, type TestState } from '../shared/types'
import { BadRequest } from './core'
import type { Env } from './index'
import { inKeysFolder, json, keyTest, placeTest, type Db, type EnvName, type EnvTest, type KeysFolder, type PlaceRow } from './requests'

// ---- keys ----

interface KeyRow {
  id: string
  name: string
  provider: string | null
  details: string | null
  paid: number
  where_kind: string
  env: EnvName | null
  state: string
  test_state: TestState | null
  test_at: string | null
  test_detail: string | null
  created_at: string
  updated_at: string
  app_name: string
  app_slug: string
  app_worker: string
}

export async function loadKeys(db: Db, folder: KeysFolder, only?: string) {
  const sql =
    `SELECT s.id, s.name, s.provider, s.details, s.paid, s.where_kind, s.env, s.state, s.test_state, s.test_at, s.test_detail,
            s.created_at, s.updated_at, a.name AS app_name, a.slug AS app_slug, a.worker AS app_worker
       FROM secrets s JOIN apps a ON a.id = s.app_id
      WHERE s.deleted_at IS NULL` +
    (only ? ' AND s.id = ?' : '') +
    ' ORDER BY a.name, s.name'
  const rows = await db.prepare(sql).bind(...(only ? [only] : [])).all<KeyRow>()
  const envRows = await db.prepare('SELECT secret_id, env, state, test_state, test_at, test_detail FROM secret_envs WHERE state <> ?').bind('deleted').all<EnvTest & { state: string }>()
  const placeRows = await db.prepare('SELECT * FROM places ORDER BY kind, where_at').all<PlaceRow>()
  const order = ['prod', 'dev']
  return rows.results.map((row) => {
    const envs = new Set<string>(row.env ? [row.env] : [])
    const own = envRows.results.filter((entry) => entry.secret_id === row.id)
    for (const entry of own) envs.add(entry.env === 'prod' ? 'prod' : 'dev')
    const places = placeRows.results
      .filter((place) => place.secret_id === row.id)
      .map(({ test_state, test_at, on_cloudflare, on_cloudflare_at, cloudflare_asked_at, cloudflare_name, cloudflare_delete_at, cloudflare_account, ...place }) => ({
        ...place,
        ...(place.machine === 'cloudflare' ? { on_cloudflare } : {}),
        // Which secret a push wrote: only a computer's own Keystore pushes a file's key.
        ...(folder.machine === THIS_COMPUTER && place.machine === 'cloudflare' ? { cloudflare_name, cloudflare_account } : {}),
        // Only the Worker is told the folder, so the console goes by this mark.
        ...(folder.machine === THIS_COMPUTER && place.machine === THIS_COMPUTER && !inKeysFolder(place, row.name, folder) ? { elsewhere: true } : {}),
        test: placeTest({ ...place, test_state, test_at }, own, row.app_worker),
      }))
    for (const place of places) if (place.env) envs.add(place.env === 'prod' ? 'prod' : 'dev')
    // Dev and prod may hold different values: only two values within one env are a difference.
    const printed = places.filter((place) => place.fingerprint)
    const perEnv = new Set(printed.map((place) => `${place.env} ${place.fingerprint}`))
    return {
      id: row.id,
      key: row.name,
      app: row.app_slug,
      appName: row.app_name,
      where: row.where_kind === 'file' ? 'file' : 'cloudflare',
      provider: row.provider,
      details: row.details ?? null,
      paid: row.paid === 1,
      envs: [...envs].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
      places,
      // Read from the environments, not the key's own state: any one of them that missed counts.
      pushFailed: own.some((entry) => entry.state === 'push_failed'),
      test: keyTest(row, places),
      created_at: row.created_at,
      updated_at: row.updated_at,
      differs: perEnv.size > new Set(printed.map((place) => place.env)).size,
    }
  })
}

export async function listKeys(env: Env, folder: KeysFolder): Promise<Response> {
  return json({ keys: await loadKeys(env.DB, folder) })
}

/**
 * The agent door's search: what a key is called, whose it is and where its copies are. It selects only these columns,
 * so no value, short form, length, fingerprint or recipe can be in the reply. Every word of `q` must be found.
 */
export async function searchKeys(q: string, env: Env): Promise<Response> {
  const [keys, places, envs] = await env.DB.batch<Record<string, string | null>>([
    env.DB.prepare(
      `SELECT s.id, s.name, s.env, s.provider, s.details, a.slug AS app FROM secrets s JOIN apps a ON a.id = s.app_id
        WHERE s.deleted_at IS NULL ORDER BY s.name, a.slug`,
    ),
    env.DB.prepare('SELECT secret_id, kind, machine, where_at, env, on_cloudflare FROM places ORDER BY kind, machine, where_at'),
    env.DB.prepare("SELECT secret_id, env FROM secret_envs WHERE state <> 'deleted'"),
  ])
  // Either slash finds a path.
  const slashed = (text: string) => text.toLowerCase().replaceAll('\\', '/')
  const words = slashed(q).split(/\s+/).filter(Boolean)
  const found = keys.results.map((row) => {
    const held = places.results.filter((place) => place.secret_id === row.id)
    const all = [row.env, ...envs.results.filter((one) => one.secret_id === row.id).map((one) => one.env), ...held.map((place) => place.env)]
    const dev = all.some((one) => one && one !== 'prod')
    return {
      name: row.name,
      app: row.app,
      provider: row.provider,
      envs: [...(all.includes('prod') ? ['prod'] : []), ...(dev ? ['dev'] : [])],
      what: row.details,
      places: held.map(({ kind, machine, where_at, env: placeEnv, on_cloudflare }) => ({
        kind, machine, where_at, env: placeEnv, ...(machine === 'cloudflare' ? { on_cloudflare } : {}),
      })),
    }
  })
  const text = (key: (typeof found)[number]) =>
    slashed([key.name, key.app, key.what, ...key.places.flatMap((place) => [place.machine, place.where_at])].join(' '))
  return json({ keys: found.filter((key) => words.every((word) => text(key).includes(word))) })
}

export async function oneKey(id: string, env: Env, folder: KeysFolder): Promise<Response> {
  const [key] = await loadKeys(env.DB, folder, id)
  if (!key) throw new BadRequest(KEY_GONE)
  return json({ key })
}
