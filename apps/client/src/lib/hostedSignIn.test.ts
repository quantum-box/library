import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadStoredAuthIdentity } from './auth'
import { completeHostedSignIn, startHostedSignIn } from './hostedSignIn'

const response = (body: unknown, ok = true) =>
  ({ ok, status: ok ? 200 : 400, json: async () => body }) as Response

async function start(kind: 'google' | 'passkey') {
  let url = ''
  await startHostedSignIn(kind, (next) => {
    url = next
  })
  return new URL(url)
}

const callback = (params: string) => `${window.location.origin}/auth/callback?${params}`

describe('Hosted UI sign-in', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubEnv('VITE_COGNITO_HOSTED_UI_DOMAIN', 'https://auth.example.test/')
    vi.stubEnv('VITE_COGNITO_CLIENT_ID', 'client-id')
    vi.stubEnv('VITE_LIBRARY_API_BASE_URL', 'https://library.example.test')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('asks for Google by name and leaves the passkey choice to the Hosted UI', async () => {
    const google = await start('google')
    expect(google.origin + google.pathname).toBe('https://auth.example.test/oauth2/authorize')
    expect(google.searchParams.get('identity_provider')).toBe('Google')
    expect(google.searchParams.get('redirect_uri')).toBe(
      `${window.location.origin}/auth/callback`,
    )
    expect((await start('passkey')).searchParams.has('identity_provider')).toBe(false)
  })

  it('exchanges the code once and stores the account', async () => {
    const state = (await start('google')).searchParams.get('state')
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({ access_token: 'access', refresh_token: 'refresh', expires_in: 900 }),
      )
      .mockResolvedValueOnce(response({ username: 'Google_1', email: 'person@example.test' }))
      .mockResolvedValueOnce(response({ data: { signIn: { id: 'library-user' } } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(completeHostedSignIn(callback(`code=abc&state=${state}`))).resolves.toBe(true)
    expect(loadStoredAuthIdentity()).toMatchObject({ userId: 'library-user' })
    await expect(completeHostedSignIn(callback(`code=abc&state=${state}`))).resolves.toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('ignores an answer to a sign-in it did not start', async () => {
    await start('google')
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)

    await expect(completeHostedSignIn(callback('code=abc&state=other'))).resolves.toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports why the provider refused', async () => {
    const state = (await start('google')).searchParams.get('state')

    await expect(
      completeHostedSignIn(callback(`error=access_denied&state=${state}`)),
    ).rejects.toThrow('access_denied')
  })
})
