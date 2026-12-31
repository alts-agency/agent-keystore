// The only code that talks to Cloudflare. Values live in Secrets Store, at the account level, so one can be copied
// to another app without anyone reading it: Cloudflare's duplicate endpoint keeps the value and takes a new name.
// A Worker gets a store secret through a binding, which is patched into its settings. No method here can read a
// value; the API cannot return one. `fetchImpl` is injectable so the checks run against a fake, not an account.

export interface Credentials {
  accountId: string
  token: string
  storeId: string
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export class CloudflareError extends Error {
  /** The value reached this store secret before the failure: the binding after it is what did not land. */
  stored?: Place

  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message)
    this.name = 'CloudflareError'
  }
}

interface Payload<T> {
  success?: boolean
  result?: T
  errors?: { code: number; message: string }[]
}

/** Where one app's value lives in the store. The console keeps this, and nothing else, about a value. */
export interface Place {
  secretId: string
  secretName: string
}

/** What `look` found: the name, a Worker or project without it, or no such Worker or project. */
export type Found = 'there' | 'no_name' | 'missing'

/**
 * Writing, copying, unbinding and listing — the four things the console needs, and no way to read. `script` is the
 * Worker's name for the store, and the Pages project's name for a Pages layer. A write answers where the value is
 * kept, or null when the destination keeps it by itself (a Pages secret has no store secret). With no place yet, a
 * store secret already holding `secretName` is updated instead of created, if `mayTakeOver` says it is this key's.
 */
export interface ValueLayer {
  write(
    script: string,
    binding: string,
    secretName: string,
    value: string,
    place?: Place,
    mayTakeOver?: () => Promise<boolean>,
  ): Promise<Place | null>
  duplicate(script: string, binding: string, from: Place, secretName: string): Promise<Place>
  remove(script: string, binding: string, place?: Place): Promise<void>
  listed(script: string, binding: string): Promise<boolean>
  /**
   * For the daily look, which asks another question than `listed`: is there any entry of this name, whatever its type?
   * It only reads, and throws whenever Cloudflare did not really answer that.
   */
  look(script: string, name: string, signal?: AbortSignal): Promise<Found>
}

/** Cloudflare's codes for an address it does not know, which says nothing of the Worker or project in it. */
const NO_ROUTE = [7000, 7003]

/** A 404 that carries a Cloudflare error code means that there is no such Worker or project; any other failure is no answer. */
async function orMissing(read: () => Promise<Found>): Promise<Found> {
  try {
    return await read()
  } catch (error) {
    const code = error instanceof CloudflareError && error.status === 404 ? error.code : undefined
    if (typeof code === 'number' && !NO_ROUTE.includes(code)) return 'missing'
    throw error
  }
}

interface Binding {
  type?: string
  name?: string
  secret_name?: string
  store_id?: string
}

/** Store secret names are cut here. Past it, a name no longer says which key and environment it is. */
export const STORE_NAME_MAX = 64

export function takenName(secretName: string): CloudflareError {
  return new CloudflareError(
    `Cloudflare's store already has an entry called ${secretName}, and Keystore cannot tell whether it is this key's. Check it in Cloudflare and remove it if nothing uses it.`,
    409,
  )
}

/** A store secret's name is account-unique; app, binding and environment make it so, and keep it readable. */
export function storeName(slug: string, name: string, env: string): string {
  return `${slug}__${name}__${env}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, STORE_NAME_MAX)
}

const base = 'https://api.cloudflare.com/client/v4'

/** One call to Cloudflare's API: JSON in, the `result` out, and every failure as a CloudflareError with its sentence. */
function sender(token: string, fetchImpl: FetchLike) {
  return async function send<T>(method: string, path: string, body?: unknown, form?: FormData, signal?: AbortSignal): Promise<T> {
    let response: Response
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: form
          ? { authorization: `Bearer ${token}` }
          : { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
        signal,
      })
    } catch (error) {
      throw new CloudflareError(`Cloudflare could not be reached: ${(error as Error).message}`, 0)
    }

    const payload = (await response.json().catch(() => null)) as Payload<T> | null
    if (!response.ok || !payload?.success) {
      const first = payload?.errors?.[0]
      throw new CloudflareError(
        first?.message ?? `Cloudflare answered ${response.status}`,
        response.status,
        first?.code,
      )
    }
    return payload.result as T
  }
}

export function secretsStore(credentials: Credentials, fetchImpl: FetchLike = fetch): ValueLayer {
  const send = sender(credentials.token, fetchImpl)
  const storePath = `/accounts/${credentials.accountId}/secrets_store/stores/${credentials.storeId}/secrets`
  const settingsPath = (script: string) =>
    `/accounts/${credentials.accountId}/workers/scripts/${encodeURIComponent(script)}/settings`

  /** Bind (or unbind) one name, keeping every other binding on the Worker: the patch replaces the whole list. */
  async function rebind(script: string, binding: string, secretName: string | null): Promise<void> {
    const current = await send<{ bindings?: Binding[] }>('GET', settingsPath(script))
    const bindings = (current?.bindings ?? []).filter((entry) => entry?.name !== binding)
    if (secretName) {
      bindings.push({
        type: 'secrets_store_secret',
        name: binding,
        secret_name: secretName,
        store_id: credentials.storeId,
      })
    }
    const form = new FormData()
    form.append('settings', JSON.stringify({ bindings }))
    await send('PATCH', settingsPath(script), undefined, form)
  }

  /** The secret with exactly this name. `search` only narrows the list, so every page is read until it turns up. */
  async function byName(secretName: string): Promise<Place | null> {
    for (let page = 1; ; page++) {
      const found = await send<{ id: string; name: string; status?: string }[]>(
        'GET',
        `${storePath}?search=${encodeURIComponent(secretName)}&per_page=100&page=${page}`,
      )
      // No list is no answer: it must not read as "no secret has this name".
      if (!Array.isArray(found)) throw new CloudflareError('Cloudflare did not return the list of secrets', 0)
      const one = found.find((entry) => entry.name === secretName && entry.status !== 'deleted')
      if (one) return { secretId: one.id, secretName: one.name }
      if (found.length < 100) return null
    }
  }

  /** Make the store secret holding the value; one left under this name by a push that failed is updated instead. */
  async function create(secretName: string, value: string, mayTakeOver?: () => Promise<boolean>): Promise<Place> {
    let created: { id: string; name: string }[] | { id: string; name: string }
    try {
      created = await send('POST', storePath, [{ name: secretName, value, scopes: ['workers'] }])
    } catch (error) {
      // Whatever the refusal says: if a secret has this name, that is what stands in the way.
      const left = await byName(secretName).catch(() => null)
      if (!left) throw error
      if (!(await mayTakeOver?.())) throw takenName(secretName)
      await send('PATCH', `${storePath}/${left.secretId}`, { value })
      return left
    }
    const one = Array.isArray(created) ? created[0] : created
    if (!one?.id) throw new CloudflareError('Cloudflare did not return the new secret', 0)
    return { secretId: one.id, secretName: one.name ?? secretName }
  }

  return {
    async write(script, binding, secretName, value, place, mayTakeOver) {
      let target = place
      // A value already has its place: update it there, so every binding keeps working in one step.
      if (target) await send('PATCH', `${storePath}/${target.secretId}`, { value })
      else target = await create(secretName, value, mayTakeOver)
      try {
        await rebind(script, binding, target.secretName)
      } catch (error) {
        if (error instanceof CloudflareError) error.stored = target
        throw error
      }
      return target
    },

    async duplicate(script, binding, from, secretName) {
      // "Creates a duplicate of the secret, keeping the value." The copy is independent from here on.
      const copy = await send<{ id: string; name: string }>('POST', `${storePath}/${from.secretId}/duplicate`, {
        name: secretName,
        scopes: ['workers'],
      })
      if (!copy?.id) throw new CloudflareError('Cloudflare did not return the copy', 0)
      const place = { secretId: copy.id, secretName: copy.name ?? secretName }
      await rebind(script, binding, place.secretName)
      return place
    },

    async remove(script, binding, place) {
      await rebind(script, binding, null)
      if (!place) return
      try {
        await send('DELETE', `${storePath}/${place.secretId}`)
      } catch (error) {
        // A repeated delete meets a secret already gone. Only the list saying so counts, not the refusal's wording,
        // and it is asked only when Cloudflare refused this request itself: an outage or a bad token proves nothing.
        const status = error instanceof CloudflareError ? error.status : 0
        if (status < 400 || status >= 500 || [401, 403, 429].includes(status)) throw error
        const left = place.secretName ? await byName(place.secretName).catch(() => undefined) : undefined
        if (left === undefined || left?.secretId === place.secretId) throw error
      }
    },

    async listed(script, binding) {
      const current = await send<{ bindings?: Binding[] }>('GET', settingsPath(script))
      return (current?.bindings ?? []).some(
        (entry) => entry?.name === binding && entry?.type === 'secrets_store_secret',
      )
    },

    look: (script, name, signal) =>
      orMissing(async () => {
        const current = await send<{ bindings?: Binding[] }>('GET', settingsPath(script), undefined, undefined, signal)
        if (!Array.isArray(current?.bindings)) throw new CloudflareError('Cloudflare did not return the list of names', 0)
        return current.bindings.some((entry) => entry?.name === name) ? 'there' : 'no_name'
      }),
  }
}

export interface PagesCredentials {
  accountId: string
  token: string
}

/**
 * A Pages project's own secret variables. Secrets Store cannot bind into Pages, so the value goes straight into the
 * project's settings as a `secret_text` variable; Cloudflare never returns it, and it takes effect at the project's
 * next deployment. One layer serves one environment of the project (`production` or `preview`), and its `script`
 * argument is the project's name. A patch sets only the variable it names; every other variable stays as it was.
 */
export function pagesProjects(
  credentials: PagesCredentials,
  pagesEnv: 'production' | 'preview',
  fetchImpl: FetchLike = fetch,
): ValueLayer {
  const send = sender(credentials.token, fetchImpl)
  const projectPath = (project: string) =>
    `/accounts/${credentials.accountId}/pages/projects/${encodeURIComponent(project)}`

  async function call<T>(method: string, project: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    try {
      return await send<T>(method, projectPath(project), body, undefined, signal)
    } catch (error) {
      if (error instanceof CloudflareError && error.status === 404) {
        throw new CloudflareError(`Cloudflare has no Pages project called ${project}`, 404, error.code)
      }
      throw error
    }
  }

  const setVariable = (project: string, name: string, variable: unknown) =>
    call('PATCH', project, { deployment_configs: { [pagesEnv]: { env_vars: { [name]: variable } } } })

  return {
    async write(project, binding, _secretName, value) {
      await setVariable(project, binding, { type: 'secret_text', value })
      return null
    },

    async duplicate() {
      throw new CloudflareError('Cloudflare cannot copy a value into or out of a Pages project', 0)
    },

    async remove(project, binding) {
      await setVariable(project, binding, null)
    },

    async listed(project, binding) {
      const current = await call<{
        deployment_configs?: Record<string, { env_vars?: Record<string, { type?: string } | null> } | undefined>
      }>('GET', project)
      return current?.deployment_configs?.[pagesEnv]?.env_vars?.[binding]?.type === 'secret_text'
    },

    look: (project, name, signal) =>
      orMissing(async () => {
        const current = await call<{
          deployment_configs?: Record<string, { env_vars?: Record<string, unknown> | null } | null> | null
        }>('GET', project, undefined, signal)
        const configs = current?.deployment_configs
        if (!configs || typeof configs !== 'object' || Array.isArray(configs)) throw new CloudflareError('Cloudflare did not return the list of names', 0)
        // An environment without variables is an answer: it does not have the name.
        const variables = configs[pagesEnv]?.env_vars ?? {}
        return Object.hasOwn(variables, name) && variables[name] ? 'there' : 'no_name'
      }),
  }
}
