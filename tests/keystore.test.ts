import { describe, expect, it } from 'vitest'
import { preview } from '../shared/preview'
import { scriptFor } from '../shared/naming'
import { fingerprint, cleanName, cleanValue, BadRequest } from '../worker/core'
import { CloudflareError, secretsStore, storeName } from '../worker/cloudflare'

describe('the short form', () => {
  it('keeps six characters at each end of a normal key', () => {
    expect(preview('sk-proj-abcdefghijklmnopXr7Q')).toBe('sk-pro••••••Xr7Q')
  })

  it('keeps the host of a URL, because the path is the secret', () => {
    expect(preview('https://discord.com/api/webhooks/123/abcdefLmTz')).toBe('discord.com/••••••LmTz')
  })

  it('never shows a short value', () => {
    expect(preview('abc123')).toBe('••••••c123')
    expect(preview('ab')).toBe('••••••')
  })

  it('trims what it is given', () => {
    expect(preview('  sk-proj-abcdefghijklmnopXr7Q\n')).toBe('sk-pro••••••Xr7Q')
  })
})

describe('the fingerprint', () => {
  it('is eight hex characters, stable for the same value', async () => {
    const first = await fingerprint('sk-proj-abcdefghijklmnopXr7Q')
    expect(first).toMatch(/^[0-9a-f]{8}$/)
    expect(await fingerprint('  sk-proj-abcdefghijklmnopXr7Q  ')).toBe(first)
  })

  it('differs for a changed value', async () => {
    expect(await fingerprint('one-value')).not.toBe(await fingerprint('two-value'))
  })
})

describe('naming', () => {
  it('gives production the plain script and every other environment a suffix', () => {
    expect(scriptFor('shop-api', 'prod')).toBe('shop-api')
    expect(scriptFor('shop-api', 'uat')).toBe('shop-api-uat')
    expect(scriptFor('shop-api', 'dev')).toBe('shop-api-dev')
  })

  it('accepts a binding name and refuses anything Cloudflare would', () => {
    expect(cleanName('OPENAI_API_KEY')).toBe('OPENAI_API_KEY')
    expect(() => cleanName('openai-key')).toThrow(BadRequest)
    expect(() => cleanName('1_KEY')).toThrow(BadRequest)
  })

  it('refuses a value that is empty, too short or has a control character', () => {
    expect(cleanValue('  secret-value  ')).toBe('secret-value')
    expect(() => cleanValue('abc')).toThrow(BadRequest)
    expect(() => cleanValue('value\u0001')).toThrow(BadRequest)
  })

  it('names a store secret after the app, the binding and the environment', () => {
    expect(storeName('shop-api', 'OPENAI_API_KEY', 'prod')).toBe('SHOP_API__OPENAI_API_KEY__PROD')
    expect(storeName('a.b', 'K', 'uat')).toBe('A_B__K__UAT')
  })
})

describe('the Secrets Store client', () => {
  function fake(handler: (url: string, init?: RequestInit) => { status?: number; body: unknown }) {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      const { status = 200, body } = handler(url, init)
      return new Response(JSON.stringify(body), { status })
    }
    return { calls, fetchImpl }
  }

  const credentials = { accountId: 'acct_1', token: 'token-1', storeId: 'store_1' }

  function settings(init?: RequestInit): { bindings: { name?: string; type?: string; secret_name?: string }[] } {
    const form = init?.body as FormData
    return JSON.parse(String(form.get('settings')))
  }

  const bindingPath =
    'https://api.cloudflare.com/client/v4/accounts/acct_1/workers/scripts/shop-api/settings'
  const secretsPath =
    'https://api.cloudflare.com/client/v4/accounts/acct_1/secrets_store/stores/store_1/secrets'

  it('creates a store secret with the value and binds it, keeping other bindings', async () => {
    const { fetchImpl, calls } = fake((url, init) => {
      if (url === secretsPath) return { body: { success: true, result: [{ id: 's1', name: 'SHOP__KEY__PROD' }] } }
      if (url === bindingPath && init?.method === 'GET') {
        return { body: { success: true, result: { bindings: [{ name: 'DB', type: 'd1' }] } } }
      }
      return { body: { success: true, result: {} } }
    })
    const store = secretsStore(credentials, fetchImpl)
    const place = await store.write('shop-api', 'OPENAI_API_KEY', 'SHOP__KEY__PROD', 'sk-value')

    expect(place).toEqual({ secretId: 's1', secretName: 'SHOP__KEY__PROD' })
    expect(calls[0].url).toBe(secretsPath)
    expect(JSON.parse(String(calls[0].init?.body))).toEqual([
      { name: 'SHOP__KEY__PROD', value: 'sk-value', scopes: ['workers'] },
    ])
    expect(calls[2].init?.method).toBe('PATCH')
    expect(settings(calls[2].init).bindings).toEqual([
      { name: 'DB', type: 'd1' },
      { type: 'secrets_store_secret', name: 'OPENAI_API_KEY', secret_name: 'SHOP__KEY__PROD', store_id: 'store_1' },
    ])
  })

  it('updates a value in its existing place instead of creating another', async () => {
    const { fetchImpl, calls } = fake(() => ({ body: { success: true, result: {} } }))
    const store = secretsStore(credentials, fetchImpl)
    const place = await store.write(
      'shop-api',
      'OPENAI_API_KEY',
      'SHOP__KEY__PROD',
      'sk-new',
      { secretId: 's1', secretName: 'SHOP__KEY__PROD' },
    )
    expect(place.secretId).toBe('s1')
    expect(calls[0].url).toBe(`${secretsPath}/s1`)
    expect(calls[0].init?.method).toBe('PATCH')
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ value: 'sk-new' })
    expect(calls.some((call) => call.url === secretsPath && call.init?.method === 'POST')).toBe(false)
  })

  it('duplicates by id, keeping the value, under a new name', async () => {
    const { fetchImpl, calls } = fake((url) =>
      url.includes('/duplicate')
        ? { body: { success: true, result: { id: 'copy-1', name: 'WEB__KEY__PROD' } } }
        : { body: { success: true, result: { bindings: [] } } },
    )
    const store = secretsStore(credentials, fetchImpl)
    const place = await store.duplicate(
      'shop-api',
      'OPENAI_API_KEY',
      { secretId: 's1', secretName: 'API__KEY__PROD' },
      'WEB__KEY__PROD',
    )
    expect(place).toEqual({ secretId: 'copy-1', secretName: 'WEB__KEY__PROD' })
    expect(calls[0].url).toBe(`${secretsPath}/s1/duplicate`)
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ name: 'WEB__KEY__PROD', scopes: ['workers'] })
    expect(calls[1].init?.method).toBe('GET')
    expect(calls[2].init?.method).toBe('PATCH')
    expect(settings(calls[2].init).bindings).toEqual([
      { type: 'secrets_store_secret', name: 'OPENAI_API_KEY', secret_name: 'WEB__KEY__PROD', store_id: 'store_1' },
    ])
  })

  it('unbinds and deletes the store secret by its id', async () => {
    const { fetchImpl, calls } = fake(() => ({ body: { success: true, result: { bindings: [] } } }))
    const store = secretsStore(credentials, fetchImpl)
    await store.remove('shop-api', 'OPENAI_API_KEY', { secretId: 's1', secretName: 'SHOP__KEY__PROD' })

    expect(calls[0].init?.method).toBe('GET')
    expect(settings(calls[1].init).bindings).toEqual([])
    expect(calls[2].url).toBe(`${secretsPath}/s1`)
    expect(calls[2].init?.method).toBe('DELETE')
  })

  it('answers listed() from the binding, never from a value', async () => {
    const { fetchImpl } = fake(() => ({
      body: { success: true, result: { bindings: [{ name: 'OPENAI_API_KEY', type: 'secrets_store_secret' }] } },
    }))
    const store = secretsStore(credentials, fetchImpl)
    expect(await store.listed('shop-api', 'OPENAI_API_KEY')).toBe(true)
    expect(await store.listed('shop-api', 'RESEND_API_KEY')).toBe(false)
  })

  it('turns a refusal into one readable error', async () => {
    const { fetchImpl } = fake(() => ({
      status: 403,
      body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] },
    }))
    const store = secretsStore(credentials, fetchImpl)
    await expect(
      store.write('shop-api', 'X_KEY', 'SHOP__X_KEY__PROD', 'sk-value'),
    ).rejects.toThrow(CloudflareError)
    await expect(store.write('shop-api', 'X_KEY', 'SHOP__X_KEY__PROD', 'sk-value')).rejects.toThrow(
      'Authentication error',
    )
  })
})
