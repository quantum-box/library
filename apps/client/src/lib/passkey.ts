import { isTauriRuntime } from './desktop/windowTabs'

/**
 * In-app passkeys are offered on the web only, and only once the user pool has
 * them enabled for this origin. The native app goes through the Hosted UI.
 */
export function inAppPasskeyEnabled(): boolean {
  return (
    import.meta.env.VITE_COGNITO_PASSKEY_ENABLED === 'true' &&
    !isTauriRuntime() &&
    typeof globalThis.PublicKeyCredential?.parseRequestOptionsFromJSON === 'function'
  )
}

/** The browser reports a dismissed or timed-out prompt as `NotAllowedError`. */
export function isPasskeyPromptDismissed(error: unknown): boolean {
  return error instanceof Error && error.name === 'NotAllowedError'
}

const lastUsernameKey = 'library:last-sign-in-username'

/**
 * Cognito cannot start a passkey sign-in without a username, so the device
 * keeps the last one. It stays after sign-out.
 */
export function lastSignInUsername(): string {
  return globalThis.localStorage?.getItem(lastUsernameKey) ?? ''
}

export function rememberSignInUsername(username: string): void {
  try {
    globalThis.localStorage?.setItem(lastUsernameKey, username)
  } catch {
    // Full or blocked storage only means typing the username next time.
  }
}
