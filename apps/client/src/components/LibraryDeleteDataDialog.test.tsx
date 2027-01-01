import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LibraryDeleteDataDialog } from './LibraryDeleteDataDialog'

function DeleteDialogHarness() {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open delete dialog</button>
      <LibraryDeleteDataDialog
        open={open}
        dataName="Roadmap"
        onCancel={() => setOpen(false)}
        onConfirm={vi.fn()}
      />
    </>
  )
}

describe('LibraryDeleteDataDialog', () => {
  it('starts on the least destructive action and gives focus back on Escape', async () => {
    render(<DeleteDialogHarness />)
    const opener = screen.getByRole('button', { name: 'Open delete dialog' })
    opener.focus()
    fireEvent.click(opener)

    expect(screen.getByRole('dialog', { name: 'Delete data?' })).toBeInTheDocument()
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    await waitFor(() => expect(cancel).toHaveFocus())

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(opener).toHaveFocus()
  })

  it('announces delete failures and stays open while busy', () => {
    const onCancel = vi.fn()
    render(
      <LibraryDeleteDataDialog
        open
        dataName="Roadmap"
        busy
        error="Delete failed"
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />
    )

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('Delete failed')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()
  })
})
