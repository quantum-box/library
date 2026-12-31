/**
 * Google and passkey sign-in through the Cognito Hosted UI, using the
 * authorization code flow with PKCE. The web build returns to `/auth/callback`;
 * the native app opens the system browser (embedded webviews are refused by
 * Google and cannot use the device's passkeys) and returns by deep link.
 */
import { signInWithHostedTokens, addAuthAccount } from './auth'
import { openExternalUrl } from './desktop/openExternalUrl'
import { isTauriRuntime } from './desktop/windowTabs'
import { signInErrorMessage } from './signInErrorMessage'

export type HostedSignInKind = 'google' | 'passkey'

export const hostedSignInCallbackPath = '/auth/callback'
/** Registered in tauri.conf.json and in the Cognito app client. */
export const nativeRedirectUri = 'com.quantumbox.library://auth/callback'

const pendingStorageKey = 'library-hosted-sign-in'
const pendingLifetimeMs = 10 * 60 * 1000

interface PendingSignIn {
  state: string
  codeVerifier: string
  redirectUri: string
  startedAt: number
}

/** The buttons are offered only when a Hosted UI domain is configured. */
export function hostedUiDomain(): string {
  return (import.meta.env.VITE_COGNITO_HOSTED_UI_DOMAIN?.trim() ?? '')
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
}

function clientId(): string {
  return import.meta.env.VITE_COGNITO_CLIENT_ID?.trim() ?? ''
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function randomString(byteLength: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)))
}

export async function startHostedSignIn(
  kind: HostedSignInKind,
  navigate: (url: string) => void = (url) => window.location.assign(url),
): Promise<void> {
  const native = isTauriRuntime()
  const pending: PendingSignIn = {
    state: randomString(32),
    codeVerifier: randomString(64),
    redirectUri: native
      ? nativeRedirectUri
      : `${window.location.origin}${hostedSignInCallbackPath}`,
    startedAt: Date.now(),
  }
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(pending.codeVerifier),
  )
  // localStorage, not sessionStorage: a phone may end the app while the user
  // is in the browser.
  localStorage.setItem(pendingStorageKey, JSON.stringify(pending))

  const url = new URL('/oauth2/authorize', `https://${hostedUiDomain()}`)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId(),
    redirect_uri: pending.redirectUri,
    scope: 'openid email profile',
    state: pending.state,
    code_challenge: base64Url(new Uint8Array(digest)),
    code_challenge_method: 'S256',
    ...(kind === 'google' ? { identity_provider: 'Google' } : {}),
  }).toString()

  if (native) await openExternalUrl(url.toString())
  else navigate(url.toString())
}

function readPending(): PendingSignIn | null {
  try {
    const pending = JSON.parse(
      localStorage.getItem(pendingStorageKey) ?? 'null',
    ) as PendingSignIn | null
    return pending && Date.now() - pending.startedAt < pendingLifetimeMs
      ? pending
      : null
  } catch {
    return null
  }
}

/**
 * Finishes the sign-in that `callbackUrl` answers. Returns false, without an
 * error, for a URL that answers none: a deep link is delivered again after a
 * reload, and any app or page can open one.
 */
export async function completeHostedSignIn(callbackUrl: string): Promise<boolean> {
  const params = new URL(callbackUrl).searchParams
  const pending = readPending()
  if (!pending || params.get('state') !== pending.state) return false
  // Consumed before the first await, so one answer is exchanged once.
  localStorage.removeItem(pendingStorageKey)

  const code = params.get('code')
  if (!code) {
    throw new Error(
      params.get('error_description') ?? params.get('error') ?? 'Sign-in was cancelled',
    )
  }

  const domain = hostedUiDomain()
  const response = await fetch(`https://${domain}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId(),
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.codeVerifier,
    }).toString(),
  })
  const tokens = (await response.json().catch(() => null)) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    error?: string
  } | null
  if (!response.ok || !tokens?.access_token) {
    throw new Error(tokens?.error ?? 'Hosted UI token exchange failed')
  }

  // Also right when adding an account: it joins the others and becomes active.
  addAuthAccount(
    await signInWithHostedTokens(domain, {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? '',
      expiresIn: tokens.expires_in ?? 3600,
    }),
  )
  return true
}

let failure: string | null = null
const failureListeners = new Set<() => void>()

/** Why the last Google or passkey sign-in failed, for the form to show. */
export const hostedSignInFailure = {
  get: () => failure,
  set(message: string | null) {
    failure = message
    failureListeners.forEach((listener) => listener())
  },
  subscribe(listener: () => void) {
    failureListeners.add(listener)
    return () => {
      failureListeners.delete(listener)
    }
  },
}

async function handleCallback(url: string) {
  try {
    // appKitConfig scopes local databases at module initialization, so the new
    // account needs a fresh page.
    if (await completeHostedSignIn(url)) window.location.replace('/')
  } catch (error) {
    hostedSignInFailure.set(signInErrorMessage(error, String(error)))
  }
}

/** Receives the Hosted UI's answer. Called once, when the app starts. */
export async function listenForHostedSignIn(): Promise<void> {
  if (!hostedUiDomain()) return

  if (!isTauriRuntime()) {
    if (window.location.pathname === hostedSignInCallbackPath) {
      const url = window.location.href
      // The code is single use; keep it out of the history.
      window.history.replaceState(null, '', '/')
      await handleCallback(url)
    }
    return
  }

  const { getCurrent, onOpenUrl } = await import('@tauri-apps/plugin-deep-link')
  const receive = (urls: string[] | null) => {
    for (const url of urls ?? []) {
      if (url.startsWith(nativeRedirectUri)) void handleCallback(url)
    }
  }
  await onOpenUrl(receive)
  // The link that launched the app, when the system had ended it meanwhile.
  receive(await getCurrent())
}
