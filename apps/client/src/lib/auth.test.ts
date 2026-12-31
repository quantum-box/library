import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addAuthAccount,
  authStorageKey,
  clearAuthTokens,
  completeMfaSignIn,
  legacyAuthStorageKey,
  listAuthAccounts,
  reloadWhenActiveAccountChanges,
  switchAuthAccount,
  unexpiredAuthTokens,
  getValidAuthTokens,
  loadAuthTokens,
  loadStoredAuthIdentity,
  MfaRequiredError,
  refreshAccessToken,
  refreshStoredAuthTokens,
  setAuthTokenStorage,
  signInWithCredentials,
  storeAuthTokens,
  type AuthTokenStorage,
  type AuthTokens,
} from './auth'

const now = 1_750_000_000_000

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response
}

function requestBody(call: [RequestInfo | URL, RequestInit?]) {
  return JSON.parse(String(call[1]?.body)) as Record<string, unknown>
}

function configuredEnvironment() {
  vi.stubEnv('VITE_COGNITO_CLIENT_ID', 'cognito-client-id')
  vi.stubEnv('VITE_COGNITO_REGION', 'us-west-2')
  vi.stubEnv('VITE_LIBRARY_API_BASE_URL', 'https://library.example.test/')
  vi.stubEnv('VITE_LIBRARY_PLATFORM_ID', 'platform-1')
}

function storedTokens(overrides: Partial<AuthTokens> = {}): AuthTokens {
  return {
    accessToken: 'stored-access-token',
    refreshToken: 'stored-refresh-token',
    expiresAt: now / 1000 + 3600,
    userId: 'library-user-1',
    email: 'person@example.test',
    username: 'person',
    ...overrides,
  }
}

describe('Library authentication', () => {
  beforeEach(() => {
    setAuthTokenStorage()
    localStorage.clear()
    configuredEnvironment()
    vi.spyOn(Date, 'now').mockReturnValue(now)
  })

  afterEach(() => {
    clearAuthTokens()
    setAuthTokenStorage()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('requires an explicitly configured Cognito client id', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('VITE_COGNITO_CLIENT_ID', '   ')

    await expect(signInWithCredentials('person', 'secret')).rejects.toThrow(
      'Missing VITE_COGNITO_CLIENT_ID',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers the authenticator app challenge and finishes signing in', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          ChallengeName: 'SOFTWARE_TOKEN_MFA',
          Session: 'cognito-session',
          ChallengeParameters: { USER_ID_FOR_SRP: 'person' },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ AuthenticationResult: { AccessToken: 'cognito-access-token' } }),
      )
      .mockResolvedValueOnce(jsonResponse({ Username: 'person', UserAttributes: [] }))
      .mockResolvedValueOnce(jsonResponse({ data: { signIn: { id: 'library-user' } } }))
    vi.stubGlobal('fetch', fetchMock)

    const error = await signInWithCredentials('person@example.test', 'secret').catch(
      (reason: unknown) => reason,
    )
    expect(error).toBeInstanceOf(MfaRequiredError)

    await expect(
      completeMfaSignIn((error as MfaRequiredError).challenge, '123456'),
    ).resolves.toMatchObject({ accessToken: 'cognito-access-token', userId: 'library-user' })
    expect(requestBody(fetchMock.mock.calls[1]!)).toEqual({
      ChallengeName: 'SOFTWARE_TOKEN_MFA',
      ClientId: 'cognito-client-id',
      Session: 'cognito-session',
      ChallengeResponses: { USERNAME: 'person', SOFTWARE_TOKEN_MFA_CODE: '123456' },
    })
  })

  it('signs in through Cognito and then registers the session with Library', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          AuthenticationResult: {
            AccessToken: 'cognito-access-token',
            RefreshToken: 'cognito-refresh-token',
            ExpiresIn: 900,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          Username: 'person',
          UserAttributes: [
            { Name: 'sub', Value: 'cognito-user' },
            { Name: 'email', Value: 'person@example.test' },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            signIn: {
              id: 'library-user',
              email: 'library-person@example.test',
            },
          },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(signInWithCredentials('person', 'secret')).resolves.toEqual({
      accessToken: 'cognito-access-token',
      refreshToken: 'cognito-refresh-token',
      expiresAt: now / 1000 + 900,
      userId: 'library-user',
      email: 'person@example.test',
      username: 'person',
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://cognito-idp.us-west-2.amazonaws.com/',
    )
    expect(requestBody(fetchMock.mock.calls[0]!)).toEqual({
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: 'cognito-client-id',
      AuthParameters: {
        USERNAME: 'person',
        PASSWORD: 'secret',
      },
    })
    expect(requestBody(fetchMock.mock.calls[1]!)).toEqual({
      AccessToken: 'cognito-access-token',
    })

    const [libraryUrl, libraryRequest] = fetchMock.mock.calls[2]!
    expect(libraryUrl).toBe('https://library.example.test/v1/graphql')
    expect(libraryRequest?.headers).toMatchObject({
      Authorization: 'Bearer cognito-access-token',
      'x-platform-id': 'platform-1',
      'x-operator-id': 'platform-1',
    })
    const libraryBody = requestBody(fetchMock.mock.calls[2]!)
    expect(libraryBody.query).toContain('signInWithPlatform')
    expect(libraryBody.variables).toEqual({
      platformId: 'platform-1',
      accessToken: 'cognito-access-token',
      allowSignUp: true,
    })
  })

  it.each([
    ['DATABASE_UNAVAILABLE', 200, 'The database is temporarily unavailable'],
    ['SERVICE_UNAVAILABLE', 200, 'The server is temporarily unavailable'],
    [undefined, 503, 'The server is temporarily unavailable'],
  ])('names an outage during sign-in (%s, %s)', async (code, status, message) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          AuthenticationResult: {
            AccessToken: 'cognito-access-token',
            RefreshToken: 'cognito-refresh-token',
            ExpiresIn: 900,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ Username: 'person' }))
      .mockResolvedValueOnce(
        new Response(
          code
            ? JSON.stringify({ errors: [{ message: 'upstream', extensions: { code } }] })
            : 'no available server',
          { status },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(signInWithCredentials('person', 'secret')).rejects.toThrow(message)
  })

  it('keeps the account username when signing in with an email alias', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          AuthenticationResult: {
            AccessToken: 'cognito-access-token',
            RefreshToken: 'cognito-refresh-token',
            ExpiresIn: 900,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          Username: 'person',
          UserAttributes: [{ Name: 'email', Value: 'person@example.test' }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            signIn: {
              id: 'library-user',
              email: 'person@example.test',
            },
          },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const tokens = await signInWithCredentials('person@example.test', 'secret')

    expect(tokens.username).toBe('person')
    expect(requestBody(fetchMock.mock.calls[0]!)).toMatchObject({
      AuthParameters: {
        USERNAME: 'person@example.test',
        PASSWORD: 'secret',
      },
    })
  })

  it('refreshes Cognito and re-establishes the Library platform session', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          AuthenticationResult: {
            AccessToken: 'refreshed-access-token',
            ExpiresIn: 1800,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            signIn: {
              id: 'library-user-after-refresh',
              email: 'refreshed@example.test',
            },
          },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      refreshAccessToken('original-refresh-token', 'person'),
    ).resolves.toEqual({
      accessToken: 'refreshed-access-token',
      refreshToken: 'original-refresh-token',
      expiresAt: now / 1000 + 1800,
      userId: 'library-user-after-refresh',
      email: 'refreshed@example.test',
      username: 'person',
    })
    expect(requestBody(fetchMock.mock.calls[0]!)).toEqual({
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: 'cognito-client-id',
      AuthParameters: {
        REFRESH_TOKEN: 'original-refresh-token',
      },
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('refreshes an expired stored session and preserves its email fallback', async () => {
    localStorage.setItem(
      legacyAuthStorageKey,
      JSON.stringify(storedTokens({ expiresAt: now / 1000 - 1 })),
    )
    const authChange = vi.fn()
    window.addEventListener('library-auth-change', authChange)
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          AuthenticationResult: {
            AccessToken: 'refreshed-access-token',
            ExpiresIn: 3600,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: { signIn: { id: 'library-user-refreshed', email: null } },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    expect(loadAuthTokens()).toBeNull()
    await expect(refreshStoredAuthTokens()).resolves.toMatchObject({
      accessToken: 'refreshed-access-token',
      refreshToken: 'stored-refresh-token',
      userId: 'library-user-refreshed',
      email: 'person@example.test',
    })
    expect(loadAuthTokens()).toMatchObject({
      accessToken: 'refreshed-access-token',
      email: 'person@example.test',
    })
    expect(authChange).toHaveBeenCalledTimes(1)
    expect((authChange.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
      reason: 'refreshed',
    })
    window.removeEventListener('library-auth-change', authChange)
  })

  it('keeps the session when a refresh fails for a transient reason', async () => {
    vi.useFakeTimers()
    localStorage.setItem(
      legacyAuthStorageKey,
      JSON.stringify(storedTokens({ expiresAt: now / 1000 + 60 })),
    )
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(refreshStoredAuthTokens()).rejects.toThrow('Failed to fetch')

    // The refresh token is untouched, and the stale-but-unexpired access token
    // is still worth sending until the retry succeeds.
    expect(localStorage.getItem(authStorageKey)).not.toBeNull()
    await expect(getValidAuthTokens()).resolves.toMatchObject({
      accessToken: 'stored-access-token',
    })
  })

  it('keeps the session when the Library platform call fails during refresh', async () => {
    vi.useFakeTimers()
    localStorage.setItem(
      legacyAuthStorageKey,
      JSON.stringify(storedTokens({ expiresAt: now / 1000 - 1 })),
    )
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          AuthenticationResult: {
            AccessToken: 'refreshed-access-token',
            ExpiresIn: 3600,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ message: 'internal error' }, 500))
    vi.stubGlobal('fetch', fetchMock)

    await expect(refreshStoredAuthTokens()).rejects.toThrow()
    expect(localStorage.getItem(authStorageKey)).not.toBeNull()
  })

  it('clears the centralized session when refresh is rejected', async () => {
    localStorage.setItem(
      legacyAuthStorageKey,
      JSON.stringify(storedTokens({ expiresAt: now / 1000 - 1 })),
    )
    const authChange = vi.fn()
    window.addEventListener('library-auth-change', authChange)
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          { __type: 'NotAuthorizedException', message: 'Refresh Token has expired' },
          400,
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(refreshStoredAuthTokens()).rejects.toThrow(
      'Refresh Token has expired',
    )
    expect(localStorage.getItem(authStorageKey)).toBeNull()
    expect((authChange.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
      reason: 'expired',
    })
    window.removeEventListener('library-auth-change', authChange)
  })

  it('expires a stored access token centrally when no refresh token exists', async () => {
    vi.restoreAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const authChange = vi.fn()
    window.addEventListener('library-auth-change', authChange)

    storeAuthTokens(
      storedTokens({
        refreshToken: '',
        expiresAt: now / 1000 + 10,
      }),
    )
    await vi.advanceTimersByTimeAsync(10_000)

    expect(localStorage.getItem(authStorageKey)).toBeNull()
    expect(
      authChange.mock.calls.some(
        ([event]) => (event as CustomEvent).detail?.reason === 'expired',
      ),
    ).toBe(true)
    window.removeEventListener('library-auth-change', authChange)
  })

  it('keeps only the actor identity available while an expired token refreshes', () => {
    localStorage.setItem(
      legacyAuthStorageKey,
      JSON.stringify(storedTokens({ expiresAt: now / 1000 - 1 })),
    )

    expect(loadStoredAuthIdentity()).toEqual({
      userId: 'library-user-1',
      email: 'person@example.test',
      username: 'person',
    })
  })

  it('allows the localStorage adapter to be replaced without claiming native security', () => {
    const values = new Map<string, string>()
    const storage: AuthTokenStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    }
    setAuthTokenStorage(storage)

    const tokens = storedTokens()
    storeAuthTokens(tokens)

    expect(loadAuthTokens()).toEqual(tokens)
    expect(values.has(authStorageKey)).toBe(true)
    clearAuthTokens()
    expect(values.has(authStorageKey)).toBe(false)
  })
})

describe('Library authentication with several accounts', () => {
  const first = () => storedTokens()
  const second = () =>
    storedTokens({
      accessToken: 'second-access-token',
      refreshToken: 'second-refresh-token',
      userId: 'library-user-2',
      email: 'second@example.test',
      username: 'second',
    })

  const storedState = () =>
    JSON.parse(localStorage.getItem(authStorageKey) ?? 'null') as {
      activeUserId: string | null
      accounts: AuthTokens[]
    } | null

  beforeEach(() => {
    setAuthTokenStorage()
    localStorage.clear()
    configuredEnvironment()
    vi.spyOn(Date, 'now').mockReturnValue(now)
  })

  afterEach(() => {
    localStorage.clear()
    setAuthTokenStorage()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('moves the single legacy session into the account list on first read', () => {
    localStorage.setItem(legacyAuthStorageKey, JSON.stringify(first()))

    expect(loadAuthTokens()).toEqual(first())
    expect(localStorage.getItem(legacyAuthStorageKey)).toBeNull()
    expect(storedState()).toEqual({
      version: 1,
      activeUserId: 'library-user-1',
      accounts: [first()],
    })
  })

  it('drops a malformed legacy session instead of migrating it', () => {
    localStorage.setItem(legacyAuthStorageKey, '{"accessToken":')

    expect(loadStoredAuthIdentity()).toBeNull()
    expect(localStorage.getItem(legacyAuthStorageKey)).toBeNull()
    expect(localStorage.getItem(authStorageKey)).toBeNull()
  })

  it('adds an account next to the signed-in one and makes it active without an auth event', () => {
    storeAuthTokens(first())
    const authChange = vi.fn()
    window.addEventListener('library-auth-change', authChange)

    addAuthAccount(second())

    expect(authChange).not.toHaveBeenCalled()
    expect(unexpiredAuthTokens()?.accessToken).toBe('second-access-token')
    expect(listAuthAccounts()).toEqual([
      { userId: 'library-user-1', email: 'person@example.test', username: 'person', active: false },
      { userId: 'library-user-2', email: 'second@example.test', username: 'second', active: true },
    ])
    window.removeEventListener('library-auth-change', authChange)
  })

  it('signs in again to an account already on the list in place', () => {
    storeAuthTokens(first())
    addAuthAccount(second())

    addAuthAccount(storedTokens({ accessToken: 'renewed-access-token' }))

    expect(storedState()?.accounts.map((account) => account.accessToken)).toEqual([
      'renewed-access-token',
      'second-access-token',
    ])
    expect(storedState()?.activeUserId).toBe('library-user-1')
  })

  it('switches the account every token reader sees', async () => {
    storeAuthTokens(first())
    addAuthAccount(second())

    expect(switchAuthAccount('library-user-1')).toBe(true)

    expect(loadStoredAuthIdentity()?.userId).toBe('library-user-1')
    expect(unexpiredAuthTokens()?.accessToken).toBe('stored-access-token')
    await expect(getValidAuthTokens()).resolves.toMatchObject({
      accessToken: 'stored-access-token',
    })
    expect(switchAuthAccount('nobody')).toBe(false)
    expect(loadStoredAuthIdentity()?.userId).toBe('library-user-1')
  })

  it('signs out only the active account', () => {
    storeAuthTokens(first())
    addAuthAccount(second())

    clearAuthTokens()

    expect(loadStoredAuthIdentity()).toBeNull()
    expect(storedState()).toEqual({
      version: 1,
      activeUserId: null,
      accounts: [first()],
    })
    expect(switchAuthAccount('library-user-1')).toBe(true)
    expect(loadAuthTokens()).toEqual(first())
  })

  it('refreshes the active account and leaves the others alone', async () => {
    storeAuthTokens(second())
    addAuthAccount(storedTokens({ expiresAt: now / 1000 - 1 }))
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          AuthenticationResult: { AccessToken: 'refreshed-access-token', ExpiresIn: 3600 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ data: { signIn: { id: 'library-user-1', email: 'person@example.test' } } }),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(getValidAuthTokens()).resolves.toMatchObject({
      accessToken: 'refreshed-access-token',
    })

    expect(requestBody(fetchMock.mock.calls[0]!)).toMatchObject({
      AuthParameters: { REFRESH_TOKEN: 'stored-refresh-token' },
    })
    expect(storedState()?.activeUserId).toBe('library-user-1')
    expect(storedState()?.accounts.map((account) => account.accessToken)).toEqual([
      'second-access-token',
      'refreshed-access-token',
    ])
  })

  it('does not switch back when a refresh finishes after another tab switched accounts', async () => {
    storeAuthTokens(second())
    addAuthAccount(storedTokens({ expiresAt: now / 1000 - 1 }))
    let finishRefresh: (response: Response) => void = () => undefined
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(new Promise((resolve) => (finishRefresh = resolve)))
      .mockResolvedValueOnce(
        jsonResponse({ data: { signIn: { id: 'library-user-1', email: 'person@example.test' } } }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const refresh = refreshStoredAuthTokens()
    // Another tab makes the second account active; this tab only sees storage.
    localStorage.setItem(
      authStorageKey,
      JSON.stringify({ ...storedState(), activeUserId: 'library-user-2' }),
    )
    finishRefresh(
      jsonResponse({
        AuthenticationResult: { AccessToken: 'refreshed-access-token', ExpiresIn: 3600 },
      }),
    )
    await refresh

    expect(storedState()?.activeUserId).toBe('library-user-2')
    expect(
      storedState()?.accounts.find((account) => account.userId === 'library-user-1')?.accessToken,
    ).toBe('refreshed-access-token')
  })

  it('removes only the account whose refresh was rejected', async () => {
    storeAuthTokens(second())
    addAuthAccount(storedTokens({ expiresAt: now / 1000 - 1 }))
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValueOnce(
        jsonResponse({ __type: 'NotAuthorizedException', message: 'Refresh Token has expired' }, 400),
      ),
    )

    await expect(refreshStoredAuthTokens()).rejects.toThrow('Refresh Token has expired')

    expect(storedState()).toEqual({
      version: 1,
      activeUserId: null,
      accounts: [second()],
    })
  })

  it('reloads a page when another tab changes the active account', () => {
    storeAuthTokens(first())
    addAuthAccount(second())
    switchAuthAccount('library-user-1')
    const reload = vi.fn()
    const stop = reloadWhenActiveAccountChanges(reload)

    // A refresh of the same account in another tab is not a switch.
    window.dispatchEvent(new StorageEvent('storage', { key: authStorageKey }))
    expect(reload).not.toHaveBeenCalled()

    switchAuthAccount('library-user-2')
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }))
    expect(reload).not.toHaveBeenCalled()
    window.dispatchEvent(new StorageEvent('storage', { key: authStorageKey }))
    expect(reload).toHaveBeenCalledTimes(1)
    stop()
  })
})
