import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authStorageKey } from '../lib/auth'
import { AuthGate } from './AuthGate'

const getValidAuthTokens = vi.fn()

vi.mock('../lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/auth')>()
  return {
    ...actual,
    getValidAuthTokens: () => getValidAuthTokens(),
    signInWithCredentials: vi.fn(),
    storeAuthTokens: vi.fn(),
  }
})

describe('AuthGate', () => {
  beforeEach(() => {
    getValidAuthTokens.mockResolvedValue(null)
  })

  afterEach(() => {
    localStorage.clear()
  })

  const storeSession = (secondsUntilExpiry: number) => {
    localStorage.setItem(authStorageKey, JSON.stringify({
      version: 1,
      activeUserId: 'user_1',
      accounts: [{
        accessToken: 'stored-token',
        refreshToken: 'refresh-token',
        expiresAt: Math.floor(Date.now() / 1000) + secondsUntilExpiry,
        userId: 'user_1',
        email: 'reader@example.com',
        username: 'reader',
      }],
    }))
  }

  it('does not expose the authentication provider on the sign-in screen', async () => {
    render(
      <AuthGate>
        <div>Authenticated content</div>
      </AuthGate>,
    )

    await screen.findByLabelText('Email or username')
    expect(screen.queryByText(/Cognito/i)).toBeNull()
  })

  it('shows anonymous repository content when there is no session', async () => {
    render(<AuthGate anonymousContent={<div>Public repository</div>}>
      <div>Authenticated content</div>
    </AuthGate>)
    await screen.findByText('Public repository')
    expect(screen.queryByText('Authenticated content')).toBeNull()
    expect(screen.queryByLabelText('Email or username')).toBeNull()
  })

  it('keeps authenticated visitors in the workspace', async () => {
    getValidAuthTokens.mockResolvedValue({ accessToken: 'valid-token' })
    render(<AuthGate anonymousContent={<div>Public repository</div>}>
      <div>Authenticated content</div>
    </AuthGate>)
    await screen.findByText('Authenticated content')
    expect(screen.queryByText('Public repository')).toBeNull()
  })

  it('opens the workspace on the first render when the stored token is valid', () => {
    storeSession(3600)
    getValidAuthTokens.mockReturnValue(new Promise(() => {}))
    render(<AuthGate anonymousContent={<div>Public repository</div>}>
      <div>Authenticated content</div>
    </AuthGate>)
    expect(screen.getByText('Authenticated content')).toBeTruthy()
    expect(screen.queryByLabelText('Email or username')).toBeNull()
  })

  it('does not show the sign-in screen while an expired token refreshes', () => {
    storeSession(-60)
    getValidAuthTokens.mockReturnValue(new Promise(() => {}))
    render(<AuthGate anonymousContent={<div>Public repository</div>}>
      <div>Authenticated content</div>
    </AuthGate>)
    expect(screen.getByLabelText('Checking session')).toBeTruthy()
    expect(screen.queryByText('Sign in')).toBeNull()
    expect(screen.queryByText('Public repository')).toBeNull()
  })

  it('shows the sign-in form on the first render when nothing is stored', () => {
    getValidAuthTokens.mockReturnValue(new Promise(() => {}))
    render(<AuthGate>
      <div>Authenticated content</div>
    </AuthGate>)
    expect(screen.getByLabelText('Email or username')).toBeTruthy()
  })
})
