import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  authStorageKey,
  listAuthAccounts,
  loadStoredAuthIdentity,
  setAuthTokenStorage,
  type AuthTokens,
} from '../lib/auth'
import { signOutActiveAccount, switchToAccount } from '../lib/accountSwitching'
import { AddAccountDialog } from './AccountSwitcher'
import { AuthGate } from './AuthGate'

const signInWithCredentials = vi.fn<(username: string, password: string) => Promise<AuthTokens>>()

vi.mock('../lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/auth')>()
  return {
    ...actual,
    signInWithCredentials: (username: string, password: string) =>
      signInWithCredentials(username, password),
  }
})

function account(userId: string, overrides: Partial<AuthTokens> = {}): AuthTokens {
  return {
    accessToken: `${userId}-access`,
    refreshToken: `${userId}-refresh`,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    userId,
    email: `${userId}@example.test`,
    username: userId,
    ...overrides,
  }
}

function storeAccounts(activeUserId: string | null, accounts: AuthTokens[]) {
  localStorage.setItem(authStorageKey, JSON.stringify({ version: 1, activeUserId, accounts }))
  setAuthTokenStorage()
}

describe('account switching', () => {
  afterEach(() => {
    localStorage.clear()
    setAuthTokenStorage()
    signInWithCredentials.mockReset()
  })

  it('switches to another account and reloads', () => {
    storeAccounts('work', [account('work'), account('home')])
    const reload = vi.fn()

    switchToAccount('home', reload)

    expect(loadStoredAuthIdentity()?.userId).toBe('home')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('hands over to the next account on sign-out', () => {
    storeAccounts('work', [account('work'), account('home')])
    const reload = vi.fn()

    signOutActiveAccount(reload)

    expect(listAuthAccounts()).toEqual([
      { userId: 'home', email: 'home@example.test', username: 'home', active: true },
    ])
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('shows the sign-in screen after signing out of the last account', () => {
    storeAccounts('work', [account('work')])
    const reload = vi.fn()

    signOutActiveAccount(reload)

    expect(listAuthAccounts()).toEqual([])
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('adds an account through the shared sign-in form', async () => {
    storeAccounts('work', [account('work')])
    const home = account('home')
    signInWithCredentials.mockResolvedValue(home)
    const onSignedIn = vi.fn()

    render(<AddAccountDialog open onOpenChange={() => undefined} onSignedIn={onSignedIn} />)
    fireEvent.change(await screen.findByLabelText('Email or username'), { target: { value: 'home' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(home))
    expect(signInWithCredentials).toHaveBeenCalledWith('home', 'secret')
    // The dialog does not sign the current account out.
    expect(loadStoredAuthIdentity()?.userId).toBe('work')
  })

  it('offers the accounts still signed in when the active one is gone', async () => {
    storeAccounts(null, [account('home')])

    render(<AuthGate><div>Authenticated content</div></AuthGate>)

    expect(await screen.findByTestId('auth-saved-accounts')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'home@example.test' })).toBeTruthy()
  })
})
