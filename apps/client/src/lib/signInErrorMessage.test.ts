import { describe, expect, it } from 'vitest'
import { ServiceOutageError } from './auth'
import { signInErrorMessage } from './signInErrorMessage'

describe('signInErrorMessage', () => {
  it('words an outage for the reader', () => {
    expect(signInErrorMessage(new ServiceOutageError('database'), 'failed')).toContain(
      'database is temporarily unavailable',
    )
    expect(signInErrorMessage(new ServiceOutageError('server'), 'failed')).toContain(
      'server is temporarily unavailable',
    )
  })

  it('keeps any other message', () => {
    expect(signInErrorMessage(new Error('Incorrect password'), 'failed')).toBe('Incorrect password')
    expect(signInErrorMessage('nothing', 'failed')).toBe('failed')
  })
})
