import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HistoryButtons } from './HistoryButtons'

function stubNavigation(state: { canGoBack: boolean; canGoForward: boolean }) {
  const navigation = Object.assign(new EventTarget(), { currentEntry: {}, ...state })
  vi.stubGlobal('navigation', navigation)
  return navigation
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('HistoryButtons', () => {
  it('enables only the directions this tab can go, and follows navigation', () => {
    const navigation = stubNavigation({ canGoBack: false, canGoForward: false })
    render(<HistoryButtons />)
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled()

    act(() => {
      navigation.canGoBack = true
      navigation.dispatchEvent(new Event('currententrychange'))
    })
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled()
  })

  it('moves through the history, even in a WebView without the Navigation API', () => {
    vi.stubGlobal('navigation', undefined)
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined)
    const forward = vi.spyOn(window.history, 'forward').mockImplementation(() => undefined)
    render(<HistoryButtons />)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(back).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Forward' }))
    expect(forward).toHaveBeenCalledOnce()
  })

  it('waits for the page to agree before leaving it', () => {
    stubNavigation({ canGoBack: true, canGoForward: false })
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => undefined)
    const beforeNavigate = vi.fn<(proceed: () => void) => void>()
    render(<HistoryButtons beforeNavigate={beforeNavigate} />)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(back).not.toHaveBeenCalled()
    beforeNavigate.mock.calls[0][0]()
    expect(back).toHaveBeenCalledOnce()
  })
})
