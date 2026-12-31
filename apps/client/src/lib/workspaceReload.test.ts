import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { staleWorkspaceAfterMs, subscribeWorkspaceReload } from './workspaceReload'

function authChange(reason: string) {
  window.dispatchEvent(new CustomEvent('library-auth-change', { detail: { reason } }))
}

describe('subscribeWorkspaceReload', () => {
  let unsubscribe: () => void = () => undefined
  let loadedAt: number | null = null
  const reload = vi.fn(() => { loadedAt = null })

  beforeEach(() => {
    vi.useFakeTimers()
    loadedAt = Date.now()
    reload.mockClear()
    unsubscribe = subscribeWorkspaceReload(reload, () => loadedAt)
  })

  afterEach(() => {
    unsubscribe()
    vi.useRealTimers()
  })

  it('reads nothing when the token is only renewed', () => {
    authChange('refreshed')
    expect(reload).not.toHaveBeenCalled()
  })

  it.each(['signed-in', 'signed-out', 'expired'])('reloads on %s', (reason) => {
    authChange(reason)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('retries on a renewal while no read has succeeded', () => {
    loadedAt = null
    authChange('refreshed')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads once on coming back to an old listing', () => {
    window.dispatchEvent(new Event('focus'))
    expect(reload).not.toHaveBeenCalled()

    vi.advanceTimersByTime(staleWorkspaceAfterMs)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('stops listening after unsubscribing', () => {
    unsubscribe()
    authChange('signed-in')
    expect(reload).not.toHaveBeenCalled()
  })
})
