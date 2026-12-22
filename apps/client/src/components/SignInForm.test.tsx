import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { completeMfaSignIn, MfaRequiredError, signInWithCredentials, type AuthTokens } from '../lib/auth'
import { SignInForm } from './SignInForm'

vi.mock('../lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/auth')>()),
  signInWithCredentials: vi.fn(),
  completeMfaSignIn: vi.fn(),
}))

const challenge = { session: 'session', username: 'person' }

async function submitPassword() {
  fireEvent.change(await screen.findByLabelText('Email or username'), { target: { value: 'person' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  return screen.findByLabelText('Authentication code')
}

describe('SignInForm with an authenticator app', () => {
  beforeEach(() => {
    vi.mocked(signInWithCredentials).mockReset().mockRejectedValue(new MfaRequiredError(challenge))
    vi.mocked(completeMfaSignIn).mockReset()
  })
  afterEach(cleanup)

  it('asks for the code and signs in with it', async () => {
    const tokens = { userId: 'user' } as AuthTokens
    vi.mocked(completeMfaSignIn).mockResolvedValue(tokens)
    const onSignedIn = vi.fn()
    render(<SignInForm onSignedIn={onSignedIn} />)

    fireEvent.change(await submitPassword(), { target: { value: '123 456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(tokens))
    expect(completeMfaSignIn).toHaveBeenCalledWith(challenge, '123456')
  })

  it('returns to the password step when the Cognito session has expired', async () => {
    const expired = new Error('Invalid session for the user.')
    expired.name = 'NotAuthorizedException'
    vi.mocked(completeMfaSignIn).mockRejectedValue(expired)
    render(<SignInForm onSignedIn={vi.fn()} />)

    fireEvent.change(await submitPassword(), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByLabelText('Password')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Invalid session')
  })
})
