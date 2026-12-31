export interface AuthTokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
  userId: string
  email: string
  username: string
}

export type AuthIdentity = Pick<AuthTokens, 'userId' | 'email' | 'username'>

export interface AuthTokenStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

type AuthChangeReason = 'expired' | 'refreshed' | 'signed-in' | 'signed-out'

interface CognitoAuthenticationResult {
  AccessToken?: string
  RefreshToken?: string
  ExpiresIn?: number
}

interface CognitoUser {
  Username?: string
  UserAttributes?: Array<{ Name?: string; Value?: string }>
}

interface LibraryUser {
  id: string
  email?: string | null
}

/**
 * Every signed-in account and which one is active, in one localStorage entry
 * so a switch is a single write; other tabs see it change.
 */
export const authStorageKey = 'library_auth_accounts'
/** The single-account entry older versions wrote; read once and migrated. */
export const legacyAuthStorageKey = 'library_auth'

interface StoredAuthAccounts {
  version: 1
  activeUserId: string | null
  accounts: AuthTokens[]
}

const authChangeEvent = 'library-auth-change'
const refreshEarlySeconds = 5 * 60
const maximumTimerDelay = 2_147_483_647
const transientRetryBaseDelay = 30_000
const transientRetryCeiling = 5 * 60 * 1000

/**
 * Cognito errors that mean the refresh token itself is finished. Everything
 * else - a dropped connection, throttling, a Library API hiccup - leaves the
 * session in place so a blip cannot sign the user out.
 */
const unrecoverableAuthErrors = new Set([
  'NotAuthorizedException',
  'UserNotFoundException',
  'UserNotConfirmedException',
  'PasswordResetRequiredException',
  'ResourceNotFoundException',
  'InvalidParameterException',
])

let storageOverride: AuthTokenStorage | undefined
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let refreshPromise: Promise<AuthTokens | null> | null = null
let sessionRevision = 0
let transientFailureCount = 0

const signInWithPlatformMutation = `
  mutation LibraryClientSignInWithPlatform(
    $platformId: String!
    $accessToken: String!
    $allowSignUp: Boolean!
  ) {
    signIn: signInWithPlatform(
      platformId: $platformId
      accessToken: $accessToken
      allowSignUp: $allowSignUp
    ) {
      id
      email
    }
  }
`

function requireEnvironmentValue(name: string, value: string | undefined): string {
  const configuredValue = value?.trim()
  if (!configuredValue) {
    throw new Error(
      `Missing ${name}: configure it explicitly before using Library authentication`,
    )
  }
  return configuredValue
}

function configuredCognitoClientId(): string {
  return requireEnvironmentValue(
    'VITE_COGNITO_CLIENT_ID',
    import.meta.env.VITE_COGNITO_CLIENT_ID,
  )
}

function configuredCognitoRegion(): string {
  return import.meta.env.VITE_COGNITO_REGION?.trim() || 'ap-northeast-1'
}

function configuredLibraryApiBaseUrl(): string {
  return (
    import.meta.env.VITE_LIBRARY_API_BASE_URL?.trim() ||
    import.meta.env.VITE_BACKEND_API_URL?.trim() ||
    'http://localhost:50053'
  ).replace(/\/+$/, '')
}

function configuredPlatformId(): string {
  return (
    import.meta.env.VITE_LIBRARY_PLATFORM_ID?.trim() ||
    import.meta.env.VITE_PLATFORM_ID?.trim() ||
    'tn_01j702qf86pc2j35s0kv0gv3gy'
  )
}

function tokenStorage(): AuthTokenStorage | null {
  if (storageOverride) return storageOverride
  if (typeof globalThis.localStorage === 'undefined') return null
  return globalThis.localStorage
}

function emitAuthChange(reason: AuthChangeReason) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent(authChangeEvent, {
      detail: { reason },
    }),
  )
}

function cancelExpiryTimer() {
  if (expiryTimer !== undefined) {
    clearTimeout(expiryTimer)
    expiryTimer = undefined
  }
}

function isUnrecoverableAuthError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: unknown }).name
  return typeof name === 'string' && unrecoverableAuthErrors.has(name)
}

/**
 * Retries a refresh that failed for a reason the session can outlive, so the
 * user is back in a working session as soon as the network is.
 */
function scheduleTransientRefreshRetry() {
  cancelExpiryTimer()

  const delay = Math.min(
    transientRetryBaseDelay * 2 ** Math.max(transientFailureCount - 1, 0),
    transientRetryCeiling,
  )

  expiryTimer = setTimeout(() => {
    expiryTimer = undefined
    void refreshStoredAuthTokens().catch(() => undefined)
  }, delay)
}

function isAuthTokens(value: unknown): value is AuthTokens {
  if (!value || typeof value !== 'object') return false
  const tokens = value as Partial<AuthTokens>
  return (
    typeof tokens.accessToken === 'string' &&
    tokens.accessToken.length > 0 &&
    typeof tokens.refreshToken === 'string' &&
    typeof tokens.expiresAt === 'number' &&
    Number.isFinite(tokens.expiresAt) &&
    typeof tokens.userId === 'string' &&
    typeof tokens.email === 'string' &&
    typeof tokens.username === 'string'
  )
}

const emptyAccounts = (): StoredAuthAccounts => ({
  version: 1,
  activeUserId: null,
  accounts: [],
})

function removeStorageItem(storage: AuthTokenStorage, key: string) {
  try {
    storage.removeItem(key)
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
}

function parseStoredAccounts(value: unknown): StoredAuthAccounts | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<StoredAuthAccounts>
  if (candidate.version !== 1 || !Array.isArray(candidate.accounts)) return null

  // One malformed account must not cost the user every other session.
  const accounts: AuthTokens[] = []
  for (const account of candidate.accounts) {
    if (isAuthTokens(account) && !accounts.some((kept) => kept.userId === account.userId)) {
      accounts.push(account)
    }
  }
  const activeUserId =
    typeof candidate.activeUserId === 'string' &&
    accounts.some((account) => account.userId === candidate.activeUserId)
      ? candidate.activeUserId
      : null
  return { version: 1, activeUserId, accounts }
}

/**
 * Turns the single session older versions stored under `library_auth` into
 * the first account. Runs on the first read, so nobody is signed out by the
 * upgrade.
 */
function migrateLegacyAuthTokens(storage: AuthTokenStorage): StoredAuthAccounts | null {
  let legacy: string | null
  try {
    legacy = storage.getItem(legacyAuthStorageKey)
  } catch {
    return null
  }
  if (!legacy) return null

  let parsed: unknown = null
  try {
    parsed = JSON.parse(legacy)
  } catch {
    // An unreadable legacy session is dropped like any other malformed one.
  }
  removeStorageItem(storage, legacyAuthStorageKey)
  if (!isAuthTokens(parsed)) return null

  const migrated: StoredAuthAccounts = {
    version: 1,
    activeUserId: parsed.userId,
    accounts: [parsed],
  }
  storage.setItem(authStorageKey, JSON.stringify(migrated))
  return migrated
}

function readStoredAccounts(): StoredAuthAccounts {
  const storage = tokenStorage()
  if (!storage) return emptyAccounts()

  try {
    const stored = storage.getItem(authStorageKey)
    if (!stored) return migrateLegacyAuthTokens(storage) ?? emptyAccounts()
    const parsed = parseStoredAccounts(JSON.parse(stored))
    if (parsed) return parsed
    removeStorageItem(storage, authStorageKey)
  } catch {
    removeStorageItem(storage, authStorageKey)
  }

  return emptyAccounts()
}

function writeStoredAccounts(state: StoredAuthAccounts) {
  const storage = tokenStorage()
  if (!storage) {
    throw new Error(
      'Authentication token storage is unavailable; configure an AuthTokenStorage adapter',
    )
  }
  if (state.accounts.length === 0) {
    storage.removeItem(authStorageKey)
    return
  }
  storage.setItem(authStorageKey, JSON.stringify(state))
}

function activeAccount(state: StoredAuthAccounts): AuthTokens | null {
  if (!state.activeUserId) return null
  return state.accounts.find((account) => account.userId === state.activeUserId) ?? null
}

function readStoredAuthTokens(): AuthTokens | null {
  return activeAccount(readStoredAccounts())
}

/** The active account's user id, or null when nobody is signed in. */
function readActiveUserId(): string | null {
  return readStoredAccounts().activeUserId
}

/**
 * Removes one account - the active one unless another is named, as when a
 * refresh started for an account that is no longer active fails for good.
 */
function clearStoredAuthTokens(reason: AuthChangeReason, userId?: string) {
  const state = readStoredAccounts()
  const targetUserId = userId ?? state.activeUserId
  const removesActive = targetUserId !== null && targetUserId === state.activeUserId

  if (removesActive || userId === undefined) {
    cancelExpiryTimer()
    sessionRevision += 1
    transientFailureCount = 0
  }
  try {
    if (targetUserId) {
      writeStoredAccounts({
        version: 1,
        activeUserId: removesActive ? null : state.activeUserId,
        accounts: state.accounts.filter((account) => account.userId !== targetUserId),
      })
    }
  } finally {
    if (removesActive || userId === undefined) emitAuthChange(reason)
  }
}

function handleScheduledSession(expectedAccessToken: string) {
  const stored = readStoredAuthTokens()
  if (stored?.accessToken !== expectedAccessToken) return

  const secondsUntilExpiry = stored.expiresAt - Date.now() / 1000
  if (stored.refreshToken) {
    if (secondsUntilExpiry > refreshEarlySeconds) {
      scheduleSessionExpiry(stored)
    } else {
      void refreshStoredAuthTokens().catch(() => undefined)
    }
    return
  }

  if (secondsUntilExpiry <= 0) {
    clearStoredAuthTokens('expired')
  } else {
    scheduleSessionExpiry(stored)
  }
}

function scheduleSessionExpiry(tokens: AuthTokens) {
  cancelExpiryTimer()

  const secondsUntilExpiry = tokens.expiresAt - Date.now() / 1000
  if (secondsUntilExpiry <= 0) {
    queueMicrotask(() => handleScheduledSession(tokens.accessToken))
    return
  }

  const secondsUntilAction = tokens.refreshToken
    ? secondsUntilExpiry > refreshEarlySeconds
      ? secondsUntilExpiry - refreshEarlySeconds
      : Math.max(secondsUntilExpiry * 0.8, 1)
    : secondsUntilExpiry

  expiryTimer = setTimeout(
    () => {
      expiryTimer = undefined
      handleScheduledSession(tokens.accessToken)
    },
    Math.min(secondsUntilAction * 1000, maximumTimerDelay),
  )
}

/**
 * Puts `tokens` in place of the account `replaceUserId` names (its own user
 * id by default), or adds it. Only a refresh passes `activate: false`: it
 * keeps whichever account is active, so a refresh that finishes after a
 * switch cannot switch back.
 */
function upsertStoredAccount(
  tokens: AuthTokens,
  { activate, replaceUserId = tokens.userId }: { activate: boolean; replaceUserId?: string },
): boolean {
  if (!isAuthTokens(tokens)) {
    throw new Error('Cannot store an invalid Library authentication session')
  }

  const state = readStoredAccounts()
  // Keep the account where it was in the list, so the menu does not reshuffle.
  const accounts: AuthTokens[] = []
  let placed = false
  for (const account of state.accounts) {
    if (account.userId !== replaceUserId && account.userId !== tokens.userId) {
      accounts.push(account)
    } else if (!placed) {
      accounts.push(tokens)
      placed = true
    }
  }
  if (!placed) accounts.push(tokens)

  const wasActive =
    state.activeUserId === replaceUserId || state.activeUserId === tokens.userId
  const isActive = activate || wasActive
  writeStoredAccounts({
    version: 1,
    activeUserId: isActive ? tokens.userId : state.activeUserId,
    accounts,
  })
  return isActive
}

function persistAuthTokens(
  tokens: AuthTokens,
  reason: AuthChangeReason,
  replaceUserId?: string,
) {
  const isActive = upsertStoredAccount(tokens, {
    activate: reason !== 'refreshed',
    replaceUserId,
  })
  if (!isActive) return

  sessionRevision += 1
  transientFailureCount = 0
  scheduleSessionExpiry(tokens)
  emitAuthChange(reason)
}

function errorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const candidate = payload as {
    message?: unknown
    Message?: unknown
    __type?: unknown
  }
  if (typeof candidate.message === 'string' && candidate.message) {
    return candidate.message
  }
  if (typeof candidate.Message === 'string' && candidate.Message) {
    return candidate.Message
  }
  if (typeof candidate.__type === 'string' && candidate.__type) {
    return candidate.__type.split('#').at(-1)
  }
  return undefined
}

async function requestCognito<T>(
  target: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(
    `https://cognito-idp.${configuredCognitoRegion()}.amazonaws.com/`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': `AWSCognitoIdentityProviderService.${target}`,
      },
      body: JSON.stringify(body),
    },
  )
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok) {
    const failure = new Error(
      errorMessage(payload) ?? `Cognito ${target} failed (${response.status})`,
    )
    const type = (payload as { __type?: unknown } | null)?.__type
    if (typeof type === 'string' && type) {
      failure.name = type.split('#').at(-1) ?? failure.name
    }
    throw failure
  }
  return payload as T
}

/**
 * Sign-in could not finish because part of the service is down. The wording is
 * chosen where it is shown: this module loads before the message catalogs can.
 */
export class ServiceOutageError extends Error {
  readonly part: 'database' | 'server'

  constructor(part: 'database' | 'server') {
    super(`Library sign-in unavailable: ${part}`)
    this.name = 'ServiceOutageError'
    this.part = part
  }
}

async function signInToLibrary(accessToken: string): Promise<LibraryUser> {
  const platformId = configuredPlatformId()
  const response = await fetch(`${configuredLibraryApiBaseUrl()}/v1/graphql`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'x-platform-id': platformId,
      'x-operator-id': platformId,
    },
    body: JSON.stringify({
      query: signInWithPlatformMutation,
      variables: {
        platformId,
        accessToken,
        allowSignUp: true,
      },
    }),
  })

  const payload = (await response.json().catch(() => null)) as {
    data?: { signIn?: LibraryUser | null }
    errors?: Array<{ message?: string; extensions?: { code?: string } }>
  } | null
  const failed = payload?.errors?.find((error) => error.message)
  const graphqlError = failed?.message

  // An outage is not something wrong with the sign-in itself, so say which
  // part is down instead of passing on the server's wording.
  if (failed?.extensions?.code === 'DATABASE_UNAVAILABLE') {
    throw new ServiceOutageError('database')
  }
  if (
    failed?.extensions?.code === 'SERVICE_UNAVAILABLE' ||
    [502, 503, 504].includes(response.status)
  ) {
    throw new ServiceOutageError('server')
  }

  if (!response.ok || graphqlError) {
    throw new Error(
      graphqlError ?? `Library signInWithPlatform failed (${response.status})`,
    )
  }

  const user = payload?.data?.signIn
  if (!user?.id) {
    throw new Error('Library signInWithPlatform returned no user')
  }
  return user
}

/**
 * Replaces the default localStorage adapter. This is an integration seam for a
 * future native credential store; localStorage is not secure native storage.
 */
export function setAuthTokenStorage(storage?: AuthTokenStorage) {
  cancelExpiryTimer()
  storageOverride = storage
  sessionRevision += 1
  const tokens = readStoredAuthTokens()
  if (tokens && tokens.expiresAt > Date.now() / 1000) {
    scheduleSessionExpiry(tokens)
  }
}

export function loadAuthTokens(): AuthTokens | null {
  const tokens = readStoredAuthTokens()
  if (!tokens) return null

  if (tokens.expiresAt <= Date.now() / 1000) {
    if (tokens.refreshToken) {
      void refreshStoredAuthTokens().catch(() => undefined)
    } else {
      clearStoredAuthTokens('expired')
    }
    return null
  }

  scheduleSessionExpiry(tokens)
  return tokens
}

/**
 * Returns only the persisted actor identity, including while an access token
 * is waiting to refresh. This is safe for cache namespacing, never for API
 * authorization.
 */
export function loadStoredAuthIdentity(): AuthIdentity | null {
  const tokens = readStoredAuthTokens()
  if (!tokens) return null
  return {
    userId: tokens.userId,
    email: tokens.email,
    username: tokens.username,
  }
}

/**
 * The stored tokens while the access token has not expired, without
 * refreshing them. For a request that has to start before the page goes
 * away: a refresh is a network round trip the page may not outlive.
 */
export function unexpiredAuthTokens(): AuthTokens | null {
  const tokens = readStoredAuthTokens()
  if (!tokens || tokens.expiresAt - Date.now() / 1000 <= 0) return null
  return tokens
}

export async function getValidAuthTokens(): Promise<AuthTokens | null> {
  const tokens = readStoredAuthTokens()
  if (!tokens) return null

  const secondsUntilExpiry = tokens.expiresAt - Date.now() / 1000
  if (tokens.refreshToken && secondsUntilExpiry <= refreshEarlySeconds) {
    try {
      return await refreshStoredAuthTokens()
    } catch {
      // The refresh may have ended the session or just failed transiently;
      // only in the latter case is the stale token still usable.
      const remaining = readStoredAuthTokens()
      if (!remaining) return null
      return remaining.expiresAt - Date.now() / 1000 > 0 ? remaining : null
    }
  }

  if (secondsUntilExpiry <= 0) {
    clearStoredAuthTokens('expired')
    return null
  }

  scheduleSessionExpiry(tokens)
  return tokens
}

export function storeAuthTokens(tokens: AuthTokens) {
  persistAuthTokens(tokens, 'signed-in')
}

/** Signs the active account out; the other accounts stay signed in. */
export function clearAuthTokens() {
  clearStoredAuthTokens('signed-out')
}

/** One signed-in account, as the account menu lists it. */
export interface AuthAccount extends AuthIdentity {
  active: boolean
}

/** Every account signed in on this device, in the order they were added. */
export function listAuthAccounts(): AuthAccount[] {
  const state = readStoredAccounts()
  return state.accounts.map((account) => ({
    userId: account.userId,
    email: account.email,
    username: account.username,
    active: account.userId === state.activeUserId,
  }))
}

/**
 * Makes another signed-in account the active one. The caller reloads the page:
 * appKitConfig picks each account's local databases when the module loads, so
 * nothing on this page may run as the new account. That is also why no
 * `library-auth-change` fires - a listener would fetch the new account's data
 * into the old account's caches before the reload.
 */
export function switchAuthAccount(userId: string): boolean {
  const state = readStoredAccounts()
  if (!state.accounts.some((account) => account.userId === userId)) return false

  cancelExpiryTimer()
  sessionRevision += 1
  transientFailureCount = 0
  writeStoredAccounts({ ...state, activeUserId: userId })
  return true
}

/**
 * Stores another account's session next to the ones already signed in and
 * makes it active. Like {@link switchAuthAccount}, the caller reloads the page.
 */
export function addAuthAccount(tokens: AuthTokens) {
  cancelExpiryTimer()
  sessionRevision += 1
  transientFailureCount = 0
  upsertStoredAccount(tokens, { activate: true })
}

/**
 * Reloads this page when another tab changes which account is active. This
 * page's local databases belong to the account it loaded with, so it must not
 * carry on as another one. A refresh of the same account leaves it alone.
 */
export function reloadWhenActiveAccountChanges(
  reload: () => void = () => window.location.reload(),
): () => void {
  if (typeof window === 'undefined') return () => undefined
  const loadedUserId = readActiveUserId()

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== authStorageKey && event.key !== null) return
    if (readActiveUserId() !== loadedUserId) reload()
  }
  window.addEventListener('storage', handleStorage)
  return () => window.removeEventListener('storage', handleStorage)
}

/**
 * The password was accepted and Cognito now asks for the authenticator app's
 * code. Pass `challenge` to {@link completeMfaSignIn} with that code.
 */
export class MfaRequiredError extends Error {
  readonly challenge: MfaChallenge

  constructor(challenge: MfaChallenge) {
    super('Cognito sign-in requires a verification code')
    this.name = 'MfaRequiredError'
    this.challenge = challenge
  }
}

/** This account has no passkey that can sign it in. */
export class PasskeyUnavailableError extends Error {
  constructor() {
    super('No passkey is available for this account')
    this.name = 'PasskeyUnavailableError'
  }
}

export interface MfaChallenge {
  session: string
  /** The name Cognito expects the answer under; an email alias is not always it. */
  username: string
}

interface CognitoAuthResponse {
  AuthenticationResult?: CognitoAuthenticationResult
  ChallengeName?: string
  ChallengeParameters?: {
    USER_ID_FOR_SRP?: string
    USERNAME?: string
    CREDENTIAL_REQUEST_OPTIONS?: string
  }
  Session?: string
}

export async function signInWithCredentials(
  username: string,
  password: string,
): Promise<AuthTokens> {
  const clientId = configuredCognitoClientId()
  const auth = await requestCognito<CognitoAuthResponse>('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH',
    ClientId: clientId,
    AuthParameters: {
      USERNAME: username,
      PASSWORD: password,
    },
  })

  if (auth.ChallengeName === 'SOFTWARE_TOKEN_MFA' && auth.Session) {
    throw new MfaRequiredError({
      session: auth.Session,
      username: auth.ChallengeParameters?.USER_ID_FOR_SRP ?? username,
    })
  }

  return finishSignIn(auth, username)
}

export async function completeMfaSignIn(
  challenge: MfaChallenge,
  code: string,
): Promise<AuthTokens> {
  const auth = await requestCognito<CognitoAuthResponse>('RespondToAuthChallenge', {
    ChallengeName: 'SOFTWARE_TOKEN_MFA',
    ClientId: configuredCognitoClientId(),
    Session: challenge.session,
    ChallengeResponses: {
      USERNAME: challenge.username,
      SOFTWARE_TOKEN_MFA_CODE: code,
    },
  })

  return finishSignIn(auth, challenge.username)
}

async function finishSignIn(
  auth: CognitoAuthResponse,
  username: string,
): Promise<AuthTokens> {
  const accessToken = auth.AuthenticationResult?.AccessToken
  if (!accessToken) {
    if (auth.ChallengeName) {
      throw new Error(`Cognito sign-in requires unsupported challenge: ${auth.ChallengeName}`)
    }
    throw new Error('No access token returned from Cognito')
  }

  const cognitoUser = await requestCognito<CognitoUser>('GetUser', {
    AccessToken: accessToken,
  })
  const cognitoEmail =
    cognitoUser.UserAttributes?.find((attribute) => attribute.Name === 'email')
      ?.Value ?? ''
  const libraryUser = await signInToLibrary(accessToken)

  return {
    accessToken,
    refreshToken: auth.AuthenticationResult?.RefreshToken ?? '',
    expiresAt: Math.floor(
      Date.now() / 1000 + (auth.AuthenticationResult?.ExpiresIn ?? 3600),
    ),
    userId: libraryUser.id,
    email: cognitoEmail || libraryUser.email || '',
    // Sign-in accepts an email alias, so trust Cognito for the account's username.
    username: cognitoUser.Username ?? username,
  }
}

/**
 * Signs in with a passkey through the browser's own WebAuthn prompt. Cognito
 * has no username-less passkey sign-in, so the account has to be named first.
 */
export async function signInWithPasskey(username: string): Promise<AuthTokens> {
  const clientId = configuredCognitoClientId()
  const start = await requestCognito<CognitoAuthResponse>('InitiateAuth', {
    AuthFlow: 'USER_AUTH',
    ClientId: clientId,
    AuthParameters: { USERNAME: username, PREFERRED_CHALLENGE: 'WEB_AUTHN' },
  })
  const options = start.ChallengeParameters?.CREDENTIAL_REQUEST_OPTIONS
  // Cognito offers another challenge when this account has no passkey to use.
  if (start.ChallengeName !== 'WEB_AUTHN' || !start.Session || !options) {
    throw new PasskeyUnavailableError()
  }

  const credential = (await navigator.credentials.get({
    publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(JSON.parse(options)),
  })) as PublicKeyCredential
  const name = start.ChallengeParameters?.USERNAME ?? username
  const auth = await requestCognito<CognitoAuthResponse>('RespondToAuthChallenge', {
    ChallengeName: 'WEB_AUTHN',
    ClientId: clientId,
    Session: start.Session,
    ChallengeResponses: {
      USERNAME: name,
      CREDENTIAL: JSON.stringify(credential.toJSON()),
    },
  })

  return finishSignIn(auth, name)
}

/** Enrolls a passkey for the signed-in account. */
export async function registerPasskey(): Promise<void> {
  const tokens = await getValidAuthTokens()
  if (!tokens) throw new Error('Sign in again to add a passkey')

  const { CredentialCreationOptions } = await requestCognito<{
    CredentialCreationOptions: PublicKeyCredentialCreationOptionsJSON
  }>('StartWebAuthnRegistration', { AccessToken: tokens.accessToken })
  const credential = (await navigator.credentials.create({
    publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(CredentialCreationOptions),
  })) as PublicKeyCredential
  await requestCognito('CompleteWebAuthnRegistration', {
    AccessToken: tokens.accessToken,
    Credential: credential.toJSON(),
  })
}

/**
 * The session for tokens the Cognito Hosted UI issued. Their scopes do not
 * reach `GetUser`, so the profile comes from the Hosted UI's own endpoint.
 */
export async function signInWithHostedTokens(
  domain: string,
  tokens: { accessToken: string; refreshToken: string; expiresIn: number },
): Promise<AuthTokens> {
  const response = await fetch(`https://${domain}/oauth2/userInfo`, {
    headers: { Authorization: `Bearer ${tokens.accessToken}` },
  })
  const profile = (await response.json().catch(() => null)) as {
    sub?: string
    username?: string
    email?: string
  } | null
  if (!response.ok || !profile) {
    throw new Error('Hosted UI user info request failed')
  }

  const libraryUser = await signInToLibrary(tokens.accessToken)
  const email = profile.email || libraryUser.email || ''
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: Math.floor(Date.now() / 1000 + tokens.expiresIn),
    userId: libraryUser.id,
    email,
    username: profile.username || email || profile.sub || '',
  }
}

export async function refreshAccessToken(
  refreshToken: string,
  username: string,
): Promise<AuthTokens> {
  if (!refreshToken.trim()) {
    throw new Error('Cannot refresh Library authentication without a refresh token')
  }

  const auth = await requestCognito<{
    AuthenticationResult?: CognitoAuthenticationResult
  }>('InitiateAuth', {
    AuthFlow: 'REFRESH_TOKEN_AUTH',
    ClientId: configuredCognitoClientId(),
    AuthParameters: {
      REFRESH_TOKEN: refreshToken,
    },
  })
  const accessToken = auth.AuthenticationResult?.AccessToken
  if (!accessToken) {
    throw new Error('No access token returned from Cognito refresh')
  }

  const libraryUser = await signInToLibrary(accessToken)
  return {
    accessToken,
    refreshToken: auth.AuthenticationResult?.RefreshToken ?? refreshToken,
    expiresAt: Math.floor(
      Date.now() / 1000 + (auth.AuthenticationResult?.ExpiresIn ?? 3600),
    ),
    userId: libraryUser.id,
    email: libraryUser.email ?? '',
    username,
  }
}

export function refreshStoredAuthTokens(): Promise<AuthTokens | null> {
  if (refreshPromise) return refreshPromise

  const storedTokens = readStoredAuthTokens()
  if (!storedTokens?.refreshToken) {
    if (storedTokens) clearStoredAuthTokens('expired')
    return Promise.resolve(null)
  }

  const revisionAtStart = sessionRevision
  refreshPromise = (async () => {
    try {
      const refreshedTokens = await refreshAccessToken(
        storedTokens.refreshToken,
        storedTokens.username,
      )
      if (sessionRevision !== revisionAtStart) return null

      const nextTokens = {
        ...refreshedTokens,
        email: refreshedTokens.email || storedTokens.email,
      }
      persistAuthTokens(nextTokens, 'refreshed', storedTokens.userId)
      return nextTokens
    } catch (error) {
      if (sessionRevision === revisionAtStart) {
        if (isUnrecoverableAuthError(error)) {
          clearStoredAuthTokens('expired', storedTokens.userId)
        } else {
          // The refresh token is still good, the network is not: keep the
          // session and try again instead of signing the user out.
          transientFailureCount += 1
          scheduleTransientRefreshRetry()
        }
      }
      throw error
    } finally {
      refreshPromise = null
    }
  })()

  return refreshPromise
}

/**
 * Emails a code that {@link confirmPasswordReset} accepts. An unknown account
 * resolves like a known one, so the form does not tell who has an account.
 */
export async function requestPasswordReset(username: string): Promise<void> {
  try {
    await requestCognito('ForgotPassword', {
      ClientId: configuredCognitoClientId(),
      Username: username,
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'UserNotFoundException') return
    throw error
  }
}

export async function confirmPasswordReset(
  username: string,
  code: string,
  password: string,
): Promise<void> {
  await requestCognito('ConfirmForgotPassword', {
    ClientId: configuredCognitoClientId(),
    Username: username,
    ConfirmationCode: code,
    Password: password,
  })
}
