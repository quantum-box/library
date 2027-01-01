import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CreateRecordModal } from './CreateRecordModal'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const repositories = [{
  id: 'quantum-box/library',
  label: 'quantum-box / library',
  orgUsername: 'quantum-box',
  repoUsername: 'library',
  operatorId: 'op_library',
}]

function CreateRecordModalHarness() {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open create dialog</button>
      <CreateRecordModal open={open} repositories={repositories} onClose={() => setOpen(false)} onCreate={vi.fn()} />
    </>
  )
}

describe('CreateRecordModal', () => {
  it('does not render when closed', () => {
    render(
      <CreateRecordModal
        open={false}
        onClose={vi.fn()}
        onCreate={vi.fn()}
      />
    )

    expect(screen.queryByTestId('create-record-modal')).not.toBeInTheDocument()
  })

  it('says there is nowhere to create data without a repository', () => {
    render(<CreateRecordModal open onClose={vi.fn()} onCreate={vi.fn()} />)

    expect(screen.queryByTestId('create-record-repository')).not.toBeInTheDocument()
    expect(screen.getByTestId('create-record-submit')).toBeDisabled()
  })

  it('takes focus, names its close button, and gives focus back on Escape', async () => {
    render(<CreateRecordModalHarness />)
    const opener = screen.getByRole('button', { name: 'Open create dialog' })
    opener.focus()
    fireEvent.click(opener)

    expect(screen.getByRole('dialog', { name: 'New data' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('create-record-title')).toHaveFocus())
    expect(screen.getByRole('button', { name: 'Close new record modal' })).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(opener).toHaveFocus()
  })

  it('submits a trimmed name and closes the modal', async () => {
    const onClose = vi.fn()
    const onCreate = vi.fn()
    render(<CreateRecordModal open repositories={repositories} onClose={onClose} onCreate={onCreate} />)

    fireEvent.change(screen.getByTestId('create-record-title'), {
      target: { value: '  New client shell  ' },
    })
    fireEvent.click(screen.getByTestId('create-record-submit'))

    expect(onCreate).toHaveBeenCalledWith({
      title: 'New client shell',
      project: 'quantum-box / library',
      orgUsername: 'quantum-box',
      repoUsername: 'library',
      operatorId: 'op_library',
    })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('closes from Escape, its close button and Cancel', () => {
    const onClose = vi.fn()
    render(<CreateRecordModal open repositories={repositories} onClose={onClose} onCreate={vi.fn()} />)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close new record modal' }))
    expect(onClose).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('announces create failures', async () => {
    render(
      <CreateRecordModal
        open
        repositories={repositories}
        onClose={vi.fn()}
        onCreate={vi.fn().mockRejectedValue(new Error('Unable to create data'))}
      />
    )

    fireEvent.change(screen.getByTestId('create-record-title'), {
      target: { value: 'Blocked data' },
    })
    fireEvent.click(screen.getByTestId('create-record-submit'))

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to create data')
  })

  it('locks duplicate submissions and blocks dismissal while creation is pending', async () => {
    const create = deferred<void>()
    const onCreate = vi.fn().mockReturnValue(create.promise)
    const onClose = vi.fn()
    render(<CreateRecordModal open repositories={repositories} onClose={onClose} onCreate={onCreate} />)

    const title = screen.getByTestId('create-record-title')
    fireEvent.change(title, { target: { value: 'Pending data' } })
    fireEvent.submit(title)
    fireEvent.submit(title)

    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('create-record-submit')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Close new record modal' })).toBeDisabled()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      create.resolve()
      await create.promise
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ignores completion from a submission whose modal session was replaced', async () => {
    const create = deferred<void>()
    const onCreate = vi.fn().mockReturnValue(create.promise)
    const onClose = vi.fn()
    const { rerender } = render(
      <CreateRecordModal open repositories={repositories} onClose={onClose} onCreate={onCreate} />
    )

    fireEvent.change(screen.getByTestId('create-record-title'), {
      target: { value: 'Old session data' },
    })
    fireEvent.click(screen.getByTestId('create-record-submit'))
    expect(onCreate).toHaveBeenCalledTimes(1)

    rerender(<CreateRecordModal open={false} repositories={repositories} onClose={onClose} onCreate={onCreate} />)
    rerender(<CreateRecordModal open repositories={repositories} onClose={onClose} onCreate={onCreate} />)
    fireEvent.change(screen.getByTestId('create-record-title'), {
      target: { value: 'New session draft' },
    })

    await act(async () => {
      create.resolve()
      await create.promise
    })

    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('create-record-title')).toHaveValue('New session draft')
    expect(screen.getByTestId('create-record-submit')).toBeEnabled()
  })

  it('requires and includes a repository when creating workspace data', async () => {
    const onCreate = vi.fn()
    render(
      <CreateRecordModal
        open
        onClose={vi.fn()}
        onCreate={onCreate}
        repositories={[
          {
            id: 'quantum-box/library',
            label: 'quantum-box / library',
            orgUsername: 'quantum-box',
            repoUsername: 'library',
            operatorId: 'op_library',
          },
          { id: 'quantum-box/docs', label: 'quantum-box / docs' },
        ]}
      />
    )

    fireEvent.change(screen.getByTestId('create-record-title'), {
      target: { value: 'Repository data' },
    })
    expect(screen.getByTestId('create-record-submit')).toBeDisabled()

    fireEvent.change(screen.getByTestId('create-record-repository'), {
      target: { value: 'quantum-box/library' },
    })
    fireEvent.click(screen.getByTestId('create-record-submit'))

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Repository data',
      project: 'quantum-box / library',
      orgUsername: 'quantum-box',
      repoUsername: 'library',
      operatorId: 'op_library',
    })))
  })

  it('creates repository data without a name, leaving it to the editor', async () => {
    const onCreate = vi.fn()
    render(
      <CreateRecordModal
        open
        onClose={vi.fn()}
        onCreate={onCreate}
        repositories={[
          {
            id: 'quantum-box/library',
            label: 'quantum-box / library',
            orgUsername: 'quantum-box',
            repoUsername: 'library',
          },
        ]}
      />
    )

    // The only repository is chosen already, so the form is ready as it opens.
    expect(screen.getByTestId('create-record-title')).not.toBeRequired()
    expect(screen.getByTestId('create-record-submit')).toBeEnabled()
    fireEvent.submit(screen.getByTestId('create-record-title'))

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      title: '',
      orgUsername: 'quantum-box',
      repoUsername: 'library',
    })))
  })

  it('does not submit on the Enter that confirms an IME conversion', () => {
    render(<CreateRecordModal open repositories={repositories} onClose={vi.fn()} onCreate={vi.fn()} />)

    // The browser submits the form unless this key's default is prevented.
    const title = screen.getByTestId('create-record-title')
    expect(fireEvent.keyDown(title, { key: 'Enter', isComposing: true })).toBe(false)
    expect(fireEvent.keyDown(title, { key: 'Enter' })).toBe(true)
  })
})
