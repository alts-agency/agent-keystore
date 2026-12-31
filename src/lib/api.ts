import type { ApiBootstrap, ApiPushResult, ApiSecret, ApiTokenMinted } from '../../shared/types'
import type { ConsoleApp, ConsoleKey } from './console-types'
import type { CloudflareNames, DeskRequest, Pushed, PushTarget, ReplaceGroup } from './request-types'
import { saves } from './saving'

export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ApiFailure'
  }
}

/** Whatever writes counts as a save under way; the sign-in at Cloudflare writes nothing here, and can wait for minutes. */
const call = <T>(path: string, init?: RequestInit, heard?: (status: number) => void): Promise<T> =>
  init?.method ? saves.during(() => send<T>(path, init, heard)) : send<T>(path)

async function send<T>(path: string, init?: RequestInit, heard?: (status: number) => void): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new ApiFailure('Keystore could not be reached', 0)
  }
  const payload = (await response.json().catch(() => null)) as { error?: string; detail?: string } | null
  if (!response.ok) {
    throw new ApiFailure(payload?.error ?? `Keystore answered with error ${response.status}`, response.status)
  }
  if (payload === null) throw new ApiFailure('Keystore sent an answer that cannot be read', 0)
  heard?.(response.status)
  return payload as T
}

export const api = {
  bootstrap: () => call<ApiBootstrap>('/api/bootstrap'),
  requests: () => call<{ now: number; requests: DeskRequest[]; groups: ReplaceGroup[] }>('/api/requests'),
  saveRequest: (id: string, values: Record<string, string>) =>
    call<{ ok: boolean; error?: string; kept?: boolean }>(`/api/requests/${id}/save`, { method: 'POST', body: JSON.stringify({ values }) }),
  cancelRequest: (id: string) => call<unknown>(`/api/requests/${id}/cancel`, { method: 'POST', body: '{}' }),
  dismissRequest: (id: string) => call<unknown>(`/api/requests/${id}/dismiss`, { method: 'POST', body: '{}' }),
  startReplace: (keyId: string) => call<{ id: string }>(`/api/keys/${keyId}/replace`, { method: 'POST', body: '{}' }),
  chooseGroup: (id: string, envs: string[]) => call<unknown>(`/api/requests/groups/${id}/choose`, { method: 'POST', body: JSON.stringify({ envs }) }),
  cancelGroup: (id: string) => call<unknown>(`/api/requests/groups/${id}/cancel`, { method: 'POST', body: '{}' }),
  dismissGroup: (id: string) => call<unknown>(`/api/requests/groups/${id}/dismiss`, { method: 'POST', body: '{}' }),
  keys: () => call<{ keys: ConsoleKey[] }>('/api/keys'),
  apps: () => call<{ apps: ConsoleApp[] }>('/api/apps'),
  /** On a computer's own Keystore: the accounts of its sign-in at Cloudflare, and the Workers of one of them. */
  cloudflare: (account?: string | null) => call<CloudflareNames>(`/api/cloudflare${account ? `?account=${encodeURIComponent(account)}` : ''}`),
  /** Answers when the sign-in has ended; `signal` closes the connection, which ends it. */
  signIn: (signal: AbortSignal) => send<{ ok: boolean; error?: string }>('/api/cloudflare/sign-in', { method: 'POST', body: '{}', signal }),
  signInAddress: () => call<{ address?: string }>('/api/cloudflare/sign-in'),
  push: (keyId: string, target: PushTarget) => call<Pushed>(`/api/keys/${keyId}/push`, { method: 'POST', body: JSON.stringify(target) }),
  remove: (id: string, confirm: string) =>
    call<{ deleted: boolean; results: ApiPushResult[] }>(`/api/secrets/${id}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm }),
    }),
  /** The order to delete a file key, for the laptop to carry out. `made`: it is new, not the one that was open already. */
  async orderDelete(id: string): Promise<{ id: string; made: boolean }> {
    let made = false
    const order = await call<{ id: string }>(`/api/keys/${id}/delete`, { method: 'POST', body: '{}' }, (status) => (made = status === 201))
    return { id: order.id, made }
  },
  clone: (id: string, body: { appId: string; name?: string; label?: string; envs?: string[] }) =>
    call<{ secret: ApiSecret; results: ApiPushResult[] }>(`/api/secrets/${id}/clone`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  rename: (id: string, body: { label?: string | null; providerRef?: string | null }) =>
    call<{ secret: ApiSecret }>(`/api/secrets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  mintToken: (name: string, appId: string | null = null) =>
    call<ApiTokenMinted>('/api/tokens', { method: 'POST', body: JSON.stringify({ name, appId }) }),
  revokeToken: (id: string) => call<{ revoked: boolean }>(`/api/tokens/${id}`, { method: 'DELETE' }),
}
