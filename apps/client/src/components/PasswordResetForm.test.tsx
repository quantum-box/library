import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { confirmPasswordReset, requestPasswordReset } from '../lib/auth'
import { PasswordResetForm } from './PasswordResetForm'

vi.mock('../lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/auth')>()),
  requestPasswordReset: vi.fn(),
  confirmPasswordReset: vi.fn(),
}))

describe('PasswordResetForm', () => {
  afterEach(() => {
    cleanup()
    vi.mocked(requestPasswordReset).mockReset()
    vi.mocked(confirmPasswordReset).mockReset()
  })

  const reachCodeStep = async () => {
    const onDone = vi.fn()
    render(<PasswordResetForm initialUsername="person" idPrefix="t" onBack={vi.fn()} onDone={onDone} />)
    fireEvent.click(screen.getByRole('button', { name: 'Email me a code' }))
    fireEvent.change(await screen.findByLabelText('6-digit code from the email'), { target: { value: '123456' } })
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'secret1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))
    return onDone
  }

  it('emails a code and sets the new password with it', async () => {
    const onDone = await reachCodeStep()
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('person'))
    expect(requestPasswordReset).toHaveBeenCalledWith('person')
    expect(confirmPasswordReset).toHaveBeenCalledWith('person', '123456', 'secret1')
  })

  it('explains a wrong code in the reader’s words', async () => {
    const wrong = new Error('Invalid verification code provided')
    wrong.name = 'CodeMismatchException'
    vi.mocked(confirmPasswordReset).mockRejectedValue(wrong)
    const onDone = await reachCodeStep()
    expect((await screen.findByRole('alert')).textContent).toBe('That code is not correct.')
    expect(onDone).not.toHaveBeenCalled()
  })
})
