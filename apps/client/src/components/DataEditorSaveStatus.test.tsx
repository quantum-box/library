import { act, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DataEditorSaveStatus,
  LIVE_OFFLINE_HIDE_DELAY_MS,
  LIVE_OFFLINE_SHOW_DELAY_MS,
} from './DataEditorSaveStatus'

const clean = { saveState: 'idle', bodyPending: false, liveBody: 'idle', clean: true } as const

function renderIndicator(offline: boolean) {
  return render(
    <TooltipProvider>
      <DataEditorSaveStatus {...clean} offline={offline} />
    </TooltipProvider>,
  )
}

describe('DataEditorSaveStatus', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a compact label only after the disconnect holds, with the full message as its name', () => {
    const view = renderIndicator(false)
    view.rerender(
      <TooltipProvider>
        <DataEditorSaveStatus {...clean} offline />
      </TooltipProvider>,
    )

    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Saved')
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_SHOW_DELAY_MS - 1)
    })
    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Saved')

    act(() => {
      vi.advanceTimersByTime(1)
    })
    const indicator = screen.getByTestId('data-editor-save-status')
    expect(indicator).toHaveTextContent('Offline')
    expect(indicator).toHaveAttribute(
      'aria-label',
      'Offline — your edits sync when the connection returns',
    )
  })

  it('ignores a disconnect that ends before the delay', () => {
    const view = renderIndicator(false)
    view.rerender(
      <TooltipProvider>
        <DataEditorSaveStatus {...clean} offline />
      </TooltipProvider>,
    )
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_SHOW_DELAY_MS - 1)
    })
    view.rerender(
      <TooltipProvider>
        <DataEditorSaveStatus {...clean} offline={false} />
      </TooltipProvider>,
    )
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_SHOW_DELAY_MS + LIVE_OFFLINE_HIDE_DELAY_MS)
    })
    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Saved')
  })

  it('stays up through a brief return online', () => {
    const view = renderIndicator(true)
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_SHOW_DELAY_MS)
    })
    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Offline')

    view.rerender(
      <TooltipProvider>
        <DataEditorSaveStatus {...clean} offline={false} />
      </TooltipProvider>,
    )
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_HIDE_DELAY_MS - 1)
    })
    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Offline')

    view.rerender(
      <TooltipProvider>
        <DataEditorSaveStatus {...clean} offline />
      </TooltipProvider>,
    )
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_HIDE_DELAY_MS)
    })
    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Offline')
  })

  it('leaves once the connection has been back for the hide delay', () => {
    const view = renderIndicator(true)
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_SHOW_DELAY_MS)
    })
    view.rerender(
      <TooltipProvider>
        <DataEditorSaveStatus {...clean} offline={false} />
      </TooltipProvider>,
    )
    act(() => {
      vi.advanceTimersByTime(LIVE_OFFLINE_HIDE_DELAY_MS - 1)
    })
    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Offline')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.getByTestId('data-editor-save-status')).toHaveTextContent('Saved')
  })

  it('names the state for a screen reader where only its icon is visible', () => {
    const view = renderIndicator(false)
    const show = (input: Partial<Parameters<typeof DataEditorSaveStatus>[0]>) => {
      view.rerender(
        <TooltipProvider>
          <DataEditorSaveStatus {...clean} offline={false} {...input} />
        </TooltipProvider>,
      )
      return screen.getByRole('status')
    }
    expect(show({})).toHaveAccessibleName('Saved')
    expect(show({ bodyPending: true })).toHaveAccessibleName('Saving')
    expect(show({ liveBody: 'unsaved' })).toHaveAccessibleName('Unsaved')
    expect(show({ saveState: 'failed', error: 'Rejected' })).toHaveAccessibleName('Save failed')
    expect(show({ clean: false })).toBeEmptyDOMElement()
  })
})
