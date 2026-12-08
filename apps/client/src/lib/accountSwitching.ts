import { clearAuthTokens, listAuthAccounts, switchAuthAccount, type AuthAccount } from './auth'

export function reloadPage() {
  window.location.reload()
}

/**
 * Switches to another signed-in account. The page reloads because
 * appKitConfig picks the account's local databases when the module loads;
 * that reload is what keeps each account's workspace data apart.
 */
export function switchToAccount(userId: string, reload: () => void = reloadPage) {
  if (switchAuthAccount(userId)) reload()
}

/**
 * Signs the active account out. Another account that is still signed in
 * takes over; with none left the sign-in screen appears.
 */
export function signOutActiveAccount(reload: () => void = reloadPage) {
  clearAuthTokens()
  const next = listAuthAccounts()[0]
  if (next) switchAuthAccount(next.userId)
  reload()
}

export function accountDisplayName(account: Pick<AuthAccount, 'email' | 'username'>) {
  return account.email || account.username
}
