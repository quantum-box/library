import { act, fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DataEditorPage } from './DataEditorPage'
import { RowEdits } from '../lib/libraryTable/rowEdits'
import type { CachedDataDetail, rememberDataDetail } from '../lib/libraryReadCache'
import { RecordApiError, type LibraryDataItem, type LibraryProperty } from '../lib/recordsApi'

const mocks = vi.hoisted(() => ({
  fetchLibraryDataDetail: vi.fn(),
  fetchLibraryRepoTableData: vi.fn(),
  canDeleteLibraryData: vi.fn(() => Promise.resolve(true)),
  updateLibraryData: vi.fn(),
  deleteLibraryData: vi.fn(),
  fetchLibraryRepoProperties: vi.fn(),
}))

vi.mock('../lib/recordsApi', () => ({
  RecordApiError: class RecordApiError extends Error {
    status: number
    constructor(message: string, status: number) {
      super(message)
      this.status = status
    }
  },
  fetchLibraryDataDetail: mocks.fetchLibraryDataDetail,
  fetchLibraryDataRelations: vi.fn(async () => null),
  fetchLibraryRepoProperties: mocks.fetchLibraryRepoProperties,
  fetchLibraryRepoTableData: mocks.fetchLibraryRepoTableData,
  canDeleteLibraryData: mocks.canDeleteLibraryData,
  libraryDataToRecord: () => ({ identifier: '' }),
}))

vi.mock('../lib/libraryTable/libraryDataCrud', () => ({
  updateLibraryData: mocks.updateLibraryData,
  deleteLibraryData: mocks.deleteLibraryData,
}))

/** Nothing remembered unless a test says so. */
const cache = vi.hoisted(() => ({
  peekDataDetail: vi.fn<(target: unknown, dataId: string) => CachedDataDetail | null>(() => null),
  readDataDetail: vi.fn<(target: unknown, dataId: string) => Promise<CachedDataDetail | null>>(
    async () => null
  ),
  rememberDataDetail: vi.fn<typeof rememberDataDetail>(async () => undefined),
  forgetData: vi.fn<(target: unknown, dataId: string) => Promise<void>>(async () => undefined),
  forgetDataPages: vi.fn(async () => undefined),
  subscribeToDataName: vi.fn(() => () => undefined),
  subscribeToProperty: vi.fn<(target: unknown, listener: (property: LibraryProperty) => void) => () => void>(() => () => undefined),
  rememberProperty: vi.fn(),
}))

vi.mock('../lib/libraryReadCache', () => cache)

vi.mock('../lib/attachments/useWorkspaceAttachments', () => ({
  useWorkspaceAttachments: () => ({
    createAttachment: vi.fn(),
    attachmentsForSurface: () => [],
  }),
}))

vi.mock('../lib/libraryTable/relationRecords', () => ({
  createLibraryRelationRecordLoader: () => ({}),
}))

// The cell and the body editor are exercised by their own tests; here they
// only report what the page handed them.
vi.mock('../lib/libraryTable/libraryPropertyEditableCell', () => ({
  LibraryPropertyEditableCell: ({
    item,
    property,
    disabled,
    onCommit,
    onSaveOption,
  }: {
    item: LibraryDataItem
    property: LibraryProperty
    disabled?: boolean
    onCommit: (item: LibraryDataItem) => Promise<boolean>
    onSaveOption?: unknown
  }) => property.typ === 'Parent' ? (
    <button type="button" disabled={disabled} onClick={() => void onCommit({
      ...item,
      propertyData: [...item.propertyData, { propertyId: property.id, value: { dataIds: ['new-parent'] } }],
    })}>
      Choose parent
    </button>
  ) : (
    <span data-testid={`cell-${property.id}`} data-disabled={String(Boolean(disabled))}
      data-options-editable={String(Boolean(onSaveOption))}
      data-options={property.meta?.options?.map((option) => option.name).join()} />
  ),
}))

vi.mock('./RecordBodyEditor', () => ({
  RecordBodyEditor: ({ value, editable, onCommit, onOpenLink, onPendingChange }: {
    value: string
    editable?: boolean
    onPendingChange?: (pending: boolean) => void
    onCommit: (value: string, options?: { keepalive?: boolean }) => Promise<boolean>
    onOpenLink?: (href: string) => boolean
  }) => (
    <>
      <div data-testid="body-editor" data-editable={String(editable ?? true)}>
        {/* Markdown links come out as anchors, as the real editor draws them. */}
        {value.split(/(\[[^\]]*\]\([^)]*\))/).map((part, index) => {
          const link = part.match(/^\[([^\]]*)\]\(([^)]*)\)$/)
          return link ? <a key={index} href={link[2]}>{link[1]}</a> : part
        })}
      </div>
      <button type="button" onClick={() => void onCommit('updated body', { keepalive: true })}>
        Save body urgently
      </button>
      <button type="button" onClick={() => onPendingChange?.(true)}>Type in body</button>
      <button type="button" onClick={() => {
        onPendingChange?.(false)
        void onCommit('typed body')
      }}>
        Commit typed body
      </button>
      {/* The real editor opens links in an editable body on mouseup. */}
      <div contentEditable="true" suppressContentEditableWarning>
        <a href="/other-org/kb/data/data-5" data-inline-content-type="link">editing</a>
        <a href="/acme/docs/data/data-6">child page</a>
      </div>
      <button type="button" onClick={(event) => {
        event.currentTarget.dataset.opened = String(onOpenLink?.('/other-org/kb/data/data-5') ?? false)
      }}>
        Open link from editor
      </button>
      <button type="button" onClick={(event) => {
        event.currentTarget.dataset.opened = String(onOpenLink?.('https://example.com/page') ?? false)
      }}>
        Open outside link from editor
      </button>
    </>
  ),
}))

const desktop = vi.hoisted(() => ({ openExternalUrl: vi.fn<(url: string | null | undefined) => boolean>(() => true) }))
vi.mock('../lib/desktop/openExternalUrl', () => desktop)

vi.mock('./ShareLinkDialog', () => ({ ShareLinkDialog: () => null }))
vi.mock('./files/FilePreviewModal', () => ({ FilePreviewModal: () => null }))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))

const properties: LibraryProperty[] = [
  { id: 'prop-status', name: 'Status', typ: 'String' },
  { id: 'prop-body', name: 'Body', typ: 'Markdown' },
]

function record(name: string, body: string): LibraryDataItem {
  return {
    id: 'data-1',
    name,
    propertyData: [
      { propertyId: 'prop-status', value: { string: 'todo' } },
      { propertyId: 'prop-body', value: { markdown: body } },
    ],
  }
}

function deferredDetail() {
  let resolve!: (value: unknown) => void
  let reject!: (error: unknown) => void
  mocks.fetchLibraryDataDetail.mockReturnValue(
    new Promise((resolveDetail, rejectDetail) => {
      resolve = resolveDetail
      reject = rejectDetail
    })
  )
  return { resolve: (value: unknown) => resolve(value), reject: (error: unknown) => reject(error) }
}

/** The app mounts one provider around every route. */
function render(ui: ReactElement) {
  return renderBare(ui, { wrapper: TooltipProvider })
}

function renderPage() {
  return render(
    <DataEditorPage dataId="data-1" org="acme" repo="docs" onBack={() => undefined} />
  )
}

/** Open the record's "more" menu and return one of its items. */
async function menuItem(name: string) {
  fireEvent.keyDown(await screen.findByTestId('data-editor-menu'), { key: 'Enter' })
  return screen.findByRole('menuitem', { name })
}

describe('DataEditorPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cache.peekDataDetail.mockReturnValue(null)
    cache.readDataDetail.mockResolvedValue(null)
  })

  it('shows the opening state for a record this device has never seen', async () => {
    const detail = deferredDetail()
    renderPage()

    expect(screen.getByText('Opening data')).toBeInTheDocument()

    detail.resolve({ item: record('Fresh title', 'fresh body'), properties })
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Fresh title' })).toBeInTheDocument()
    })
    expect(cache.rememberDataDetail).toHaveBeenCalledWith(
      { org: 'acme', repo: 'docs' },
      'data-1',
      { item: record('Fresh title', 'fresh body'), properties }
    )
  })

  it('opens a fresh server page while the local store is still starting', async () => {
    cache.readDataDetail.mockReturnValueOnce(new Promise(() => {}))
    cache.rememberDataDetail.mockReturnValueOnce(new Promise(() => {}))
    mocks.fetchLibraryDataDetail.mockResolvedValueOnce({ item: record('Online', 'full body'), properties })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Online' })).toBeInTheDocument()
    expect(screen.getByTestId('body-editor')).toHaveTextContent('full body')
    expect(screen.getByTestId('body-editor')).toHaveAttribute('data-editable', 'true')
    expect(cache.rememberDataDetail).toHaveBeenCalledOnce()
  })

  it('unlocks a remembered page after the server confirms it even if the cache stalls', async () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Cached', 'old body'), properties, complete: true,
    })
    cache.rememberDataDetail.mockReturnValueOnce(new Promise(() => {}))
    const detail = deferredDetail()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      renderPage()
      await act(async () => detail.resolve({ item: record('Current', 'new body'), properties }))
      expect(screen.getByTestId('data-editor-share')).toBeDisabled()
      await act(async () => vi.advanceTimersByTimeAsync(8_000))
      expect(screen.getByRole('heading', { name: 'Current' })).toBeInTheDocument()
      expect(screen.getByTestId('body-editor')).toHaveTextContent('new body')
      expect(screen.getByTestId('data-editor-share')).toBeEnabled()
      expect(warn).toHaveBeenCalledWith('Could not update the cached page', expect.any(Error))
    } finally {
      vi.useRealTimers()
      warn.mockRestore()
    }
  })

  it('does not let an older startup request overwrite the confirmed page', async () => {
    const older = deferredDetail()
    const { rerender } = renderPage()
    const newer = deferredDetail()
    rerender(<DataEditorPage dataId="data-1" org="acme" repo="docs" repoLabel="Docs" onBack={() => undefined} />)
    await act(async () => newer.resolve({ item: record('Current', 'current body'), properties }))
    expect(screen.getByRole('heading', { name: 'Current' })).toBeInTheDocument()
    await act(async () => older.resolve({ item: record('Old', 'old body'), properties }))
    expect(screen.getByRole('heading', { name: 'Current' })).toBeInTheDocument()
    expect(cache.rememberDataDetail).toHaveBeenCalledOnce()
  })

  /**
   * The point of the cache: opening a record again draws it in the first
   * frame. What it draws is read-only until the request confirms it, because
   * a save sends the whole record and would put back stale values.
   */
  it('opens a remembered record at once, read-only until it is confirmed', async () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    const detail = deferredDetail()
    renderPage()

    expect(screen.queryByText('Opening data')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Remembered title' })).toBeInTheDocument()
    expect(screen.getByTestId('body-editor')).toHaveTextContent('remembered body')
    expect(screen.getByTestId('body-editor')).toHaveAttribute('data-editable', 'false')
    expect(screen.getByTestId('cell-prop-status')).toHaveAttribute('data-disabled', 'true')
    fireEvent.click(screen.getByTestId('data-editor-title'))
    expect(screen.queryByTestId('data-editor-title-input')).not.toBeInTheDocument()

    detail.resolve({ item: record('Fresh title', 'fresh body'), properties })

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Fresh title' })).toBeInTheDocument()
    })
    expect(screen.getByTestId('body-editor')).toHaveTextContent('fresh body')
    expect(screen.getByTestId('body-editor')).toHaveAttribute('data-editable', 'true')
    expect(screen.getByTestId('cell-prop-status')).toHaveAttribute('data-disabled', 'false')
  })

  it('keeps every action that writes locked until the record is confirmed', async () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    const detail = deferredDetail()
    renderPage()

    for (const name of ['Branches', 'Related records', 'Version history', 'Delete data']) {
      const item = await menuItem(name)
      expect(item).toHaveAttribute('aria-disabled', 'true')
      fireEvent.keyDown(item, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    }
    expect(screen.getByTestId('data-editor-share')).toBeDisabled()
    expect(screen.getByTestId('record-attach-file')).toBeDisabled()

    detail.resolve({ item: record('Fresh title', 'fresh body'), properties })
    await waitFor(() => {
      expect(screen.getByTestId('data-editor-share')).not.toBeDisabled()
    })
    expect(screen.getByTestId('record-attach-file')).not.toBeDisabled()
    expect(await menuItem('Delete data')).not.toHaveAttribute('aria-disabled')
  })

  it('keeps deletion last in the menu, and hides it from readers who may not delete', async () => {
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: record('Title', 'body'), properties })
    const page = renderPage()
    await menuItem('Delete data')
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Branches', 'Related records', 'Version history', 'Delete data',
    ])
    page.unmount()

    mocks.canDeleteLibraryData.mockResolvedValueOnce(false)
    renderPage()
    await screen.findByTestId('body-editor')
    await menuItem('Version history')
    expect(screen.queryByRole('menuitem', { name: 'Delete data' })).not.toBeInTheDocument()
  })

  it('gives focus back to the menu button when a dialog opened from it closes', async () => {
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: record('Title', 'body'), properties })
    renderPage()
    await screen.findByTestId('body-editor')
    fireEvent.click(await menuItem('Delete data'))
    const dialog = await screen.findByTestId('library-delete-dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByTestId('data-editor-menu')).toHaveFocus())
  })

  it('counts the properties a compact page is not showing', async () => {
    window.localStorage.clear()
    const full = [...properties, { id: 'owner', name: 'Assignee', typ: 'String' }, { id: 'date', name: 'Due', typ: 'Date' }]
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: record('A', 'body'), properties: full })
    renderPage()
    const toggle = await screen.findByTestId('data-page-toggle-properties')
    expect(toggle).toHaveAccessibleName('Properties 1 hidden property')
    fireEvent.click(toggle)
    expect(screen.queryByTestId('data-page-hidden-properties')).not.toBeInTheDocument()
    window.localStorage.clear()
  })

  it('offers option editing once the record is confirmed, and shows an option saved elsewhere', async () => {
    const select = (options: Array<{ id: string; key: string; name: string }>): LibraryProperty =>
      ({ id: 'prop-status', name: 'Status', typ: 'Select', meta: { options } })
    cache.peekDataDetail.mockReturnValue({ item: record('Title', 'body'), properties: [select([])], complete: true })
    const detail = deferredDetail()
    renderPage()
    expect(await screen.findByTestId('cell-prop-status')).toHaveAttribute('data-options-editable', 'false')

    detail.resolve({ item: record('Title', 'body'), properties: [select([])] })
    await waitFor(() => {
      expect(screen.getByTestId('cell-prop-status')).toHaveAttribute('data-options-editable', 'true')
    })
    const publish = cache.subscribeToProperty.mock.calls.at(-1)![1]
    act(() => publish(select([{ id: 'op-1', key: 'done', name: 'Done' }])))
    expect(screen.getByTestId('cell-prop-status')).toHaveAttribute('data-options', 'Done')
  })

  it('draws a listing row without the body preview it carries', async () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Row title', 'a preview, not the body'),
      properties,
      complete: false,
    })
    const detail = deferredDetail()
    renderPage()

    expect(screen.getByRole('heading', { name: 'Row title' })).toBeInTheDocument()
    expect(screen.getByTestId('data-editor-body-pending')).toBeInTheDocument()
    expect(screen.queryByText('a preview, not the body')).not.toBeInTheDocument()

    detail.resolve({ item: record('Row title', 'the whole body'), properties })

    await waitFor(() => {
      expect(screen.getByTestId('body-editor')).toHaveTextContent('the whole body')
    })
    expect(screen.queryByTestId('data-editor-body-pending')).not.toBeInTheDocument()
  })

  it('keeps a remembered record up, read-only, when the request fails', async () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    const detail = deferredDetail()
    renderPage()

    detail.reject(new Error('network down'))

    await waitFor(() => {
      expect(screen.getByTestId('data-editor-stale-notice')).toHaveTextContent('network down')
    })
    expect(screen.getByTestId('data-editor-stale-notice')).toHaveTextContent(
      'Showing the copy saved on this device.'
    )
    expect(screen.getByRole('heading', { name: 'Remembered title' })).toBeInTheDocument()
    expect(screen.getByTestId('body-editor')).toHaveAttribute('data-editable', 'false')
  })

  /**
   * The not-found page offers the way back, and the table it goes back to
   * draws from the cache in its first frame -- so the record is forgotten
   * before that page is shown.
   */
  it('forgets a remembered record the Library API no longer has, before showing it gone', async () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    let forgotten!: () => void
    cache.forgetData.mockReturnValue(new Promise<void>((resolve) => {
      forgotten = resolve
    }))
    const detail = deferredDetail()
    renderPage()

    detail.resolve({ item: null, properties })
    await waitFor(() => {
      expect(cache.forgetData).toHaveBeenCalledWith({ org: 'acme', repo: 'docs' }, 'data-1')
    })
    expect(screen.getByRole('heading', { name: 'Remembered title' })).toBeInTheDocument()

    forgotten()
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Remembered title' })).not.toBeInTheDocument()
    })
  })

  /**
   * The table a deletion goes back to draws from the cache in its first frame,
   * so the record has to be gone from the cache before the page leaves.
   */
  it('forgets a deleted record before leaving the page', async () => {
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: record('Title', 'body'), properties })
    mocks.deleteLibraryData.mockResolvedValue(undefined)
    let forgotten!: () => void
    cache.forgetData.mockReturnValue(new Promise<void>((resolve) => {
      forgotten = resolve
    }))
    const onBack = vi.fn()
    render(<DataEditorPage dataId="data-1" org="acme" repo="docs" onBack={onBack} />)
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Title' })).toBeInTheDocument()
    })

    fireEvent.click(await menuItem('Delete data'))
    fireEvent.click(await screen.findByTestId('library-delete-dialog-confirm'))
    await waitFor(() => {
      expect(cache.forgetData).toHaveBeenCalledWith({ org: 'acme', repo: 'docs' }, 'data-1')
    })
    expect(onBack).not.toHaveBeenCalled()

    forgotten()
    await waitFor(() => {
      expect(onBack).toHaveBeenCalled()
    })
  })

  /**
   * A detail request already in flight when the record is deleted answers
   * about a record that is gone, and must not put it back in the cache.
   */
  it('does not remember a record a late answer describes after it was deleted', async () => {
    mocks.fetchLibraryDataDetail.mockResolvedValueOnce({ item: record('Title', 'body'), properties })
    mocks.deleteLibraryData.mockResolvedValue(undefined)
    const onBack = vi.fn()
    const { rerender } = render(
      <DataEditorPage dataId="data-1" org="acme" repo="docs" onBack={onBack} />
    )
    await waitFor(() => {
      expect(screen.getByTestId('data-editor-share')).not.toBeDisabled()
    })
    expect(cache.rememberDataDetail).toHaveBeenCalledTimes(1)

    // A second detail request, still out when the record is deleted.
    const late = deferredDetail()
    rerender(<DataEditorPage dataId="data-1" org="acme" repo="docs" repoLabel="Docs" onBack={onBack} />)
    await waitFor(() => {
      expect(mocks.fetchLibraryDataDetail).toHaveBeenCalledTimes(2)
    })
    fireEvent.click(await menuItem('Delete data'))
    fireEvent.click(await screen.findByTestId('library-delete-dialog-confirm'))
    await waitFor(() => {
      expect(onBack).toHaveBeenCalled()
    })

    late.resolve({ item: record('Title', 'body'), properties })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(cache.rememberDataDetail).toHaveBeenCalledTimes(1)
  })

  /**
   * Saved means the cached table row has the edit too: going back straight
   * after must not draw the edit undone.
   */
  it('reports a save done only once the cache has the edit', async () => {
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: record('Title', 'body'), properties })
    mocks.updateLibraryData.mockImplementation(async (_target: unknown, _properties: unknown, item: LibraryDataItem) => item)
    renderPage()
    await waitFor(() => {
      expect(cache.rememberDataDetail).toHaveBeenCalledTimes(1)
    })
    let remembered!: () => void
    cache.rememberDataDetail.mockReturnValue(new Promise<void>((resolve) => {
      remembered = resolve
    }))

    fireEvent.click(screen.getByTestId('data-editor-title'))
    fireEvent.change(screen.getByTestId('data-editor-title-input'), { target: { value: 'Renamed' } })
    fireEvent.keyDown(screen.getByTestId('data-editor-title-input'), { key: 'Enter' })
    expect(within(screen.getByRole('banner')).getByText('Renamed')).toBeInTheDocument()

    await waitFor(() => {
      expect(cache.rememberDataDetail).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByText('Saving')).toBeInTheDocument()

    remembered()
    await waitFor(() => {
      expect(screen.queryByText('Saving')).not.toBeInTheDocument()
    })
  })

  it('does not call the page saved while the body has an edit that is not sent yet', async () => {
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: record('Title', 'body'), properties })
    let finish!: (item: LibraryDataItem) => void
    mocks.updateLibraryData.mockReturnValue(new Promise<LibraryDataItem>((resolve) => { finish = resolve }))
    renderPage()
    await screen.findByRole('heading', { name: 'Title' })
    const header = screen.getByRole('banner')
    expect(await within(header).findByText('Saved')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Type in body' }))
    expect(within(header).queryByText('Saved')).not.toBeInTheDocument()
    expect(within(header).getByText('Saving')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Commit typed body' }))
    expect(within(header).getByText('Saving')).toBeInTheDocument()
    finish(record('Title', 'typed body'))
    expect(await within(header).findByText('Saved')).toBeInTheDocument()
  })

  it('keeps the last confirmed title when two quick renames end in a rejection', async () => {
    const initial = record('Initial', 'whole body')
    const edits = new RowEdits()
    const published = vi.fn()
    edits.onCommit(published)
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: initial, properties })
    let confirm!: (item: LibraryDataItem) => void
    mocks.updateLibraryData
      .mockReturnValueOnce(new Promise<LibraryDataItem>((resolve) => { confirm = resolve }))
      .mockRejectedValueOnce(new Error('Second rename failed'))
    render(<DataEditorPage dataId={initial.id} org="acme" repo="docs" edits={edits} onBack={() => undefined} />)

    await screen.findByRole('heading', { name: initial.name })
    function rename(name: string) {
      fireEvent.click(screen.getByTestId('data-editor-title'))
      const input = screen.getByTestId('data-editor-title-input')
      fireEvent.change(input, { target: { value: name } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    rename('Accepted')
    await waitFor(() => expect(mocks.updateLibraryData).toHaveBeenCalledTimes(1))
    rename('Rejected')
    expect(edits.snapshot().get(initial.id)?.draft.name).toBe('Rejected')
    expect(mocks.updateLibraryData).toHaveBeenCalledTimes(1)
    confirm({ id: initial.id, name: 'Accepted', propertyData: [], recordVersion: '2' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Second rename failed')

    const accepted = { ...initial, name: 'Accepted', recordVersion: '2' }
    expect(screen.getByTestId('data-editor-title')).toHaveTextContent('Rejected')
    expect(screen.getByTestId('body-editor')).toHaveTextContent('whole body')
    expect(published).toHaveBeenCalledWith(accepted, initial)
    expect(cache.rememberDataDetail).toHaveBeenLastCalledWith(
      { org: 'acme', repo: 'docs' }, initial.id, { item: accepted, properties }, { waitForStorage: true },
    )
    expect(edits.snapshot().get(initial.id)?.confirmed).toEqual(accepted)
    expect(edits.snapshot().get(initial.id)?.draft.name).toBe('Rejected')
    expect(mocks.updateLibraryData).toHaveBeenCalledTimes(2)
  })

  it('keeps a conflicting draft across navigation without retrying it over the newer version', async () => {
    const edits = new RowEdits()
    const initial = { ...record('Before', ''), recordVersion: '9007199254740993' }
    const current = { ...initial, name: 'From another editor', recordVersion: '9007199254740994' }
    const fields = properties.filter((p) => p.typ !== 'Markdown')
    mocks.fetchLibraryDataDetail
      .mockResolvedValueOnce({ item: initial, properties: fields })
      .mockResolvedValue({ item: current, properties: fields })
    mocks.updateLibraryData.mockRejectedValueOnce(new RecordApiError('Conflict', 409))
    const open = () => render(<DataEditorPage dataId={initial.id} org="acme" repo="docs" edits={edits} onBack={() => undefined} />)
    const page = open()
    fireEvent.click(await screen.findByTestId('data-editor-title'))
    const input = screen.getByTestId('data-editor-title-input')
    fireEvent.change(input, { target: { value: 'My draft' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('A newer version exists')
    expect(mocks.updateLibraryData.mock.calls[0][3].expectedRecordVersion).toBe(initial.recordVersion)
    expect(edits.snapshot().get(initial.id)?.conflicted).toBe(true)
    expect(screen.queryByTestId('data-editor-retry-save')).toBeNull()
    page.unmount()
    open()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('A newer version exists')
    expect(screen.getByTestId('data-editor-title')).toHaveTextContent('My draft')
    fireEvent.click(within(alert).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByRole('heading', { name: current.name })).toBeVisible()
    expect(edits.snapshot().size).toBe(0)
    expect(mocks.updateLibraryData).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed property through a successful title save and retries just that property', async () => {
    const initial = record('Before', 'original body')
    mocks.fetchLibraryDataDetail.mockResolvedValue({
      item: initial,
      properties: [...properties, { id: 'prop-parent', name: 'Parent', typ: 'Parent' }],
    })
    mocks.updateLibraryData
      .mockRejectedValueOnce(new Error('Parent write rejected'))
      .mockResolvedValueOnce({ ...initial, name: 'Renamed' })
      .mockImplementation(async (_target: unknown, _properties: unknown, item: LibraryDataItem) => item)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Choose parent' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Parent write rejected')
    fireEvent.click(screen.getByTestId('data-editor-title'))
    fireEvent.change(screen.getByTestId('data-editor-title-input'), { target: { value: 'Renamed' } })
    fireEvent.keyDown(screen.getByTestId('data-editor-title-input'), { key: 'Enter' })
    await waitFor(() => expect(mocks.updateLibraryData).toHaveBeenCalledTimes(2))
    expect(mocks.updateLibraryData.mock.calls[1][2].propertyData).toEqual([])
    const retry = await screen.findByTestId('data-editor-retry-save')
    expect(screen.getByRole('alert')).toHaveTextContent('Parent write rejected')
    fireEvent.click(retry)
    await waitFor(() => expect(mocks.updateLibraryData).toHaveBeenCalledTimes(3))
    expect(mocks.updateLibraryData.mock.calls[2][2]).toMatchObject({
      name: 'Renamed', propertyData: [{ propertyId: 'prop-parent', value: { dataIds: ['new-parent'] } }],
    })
    expect(screen.getByTestId('body-editor')).toHaveTextContent('original body')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps editable metadata close to a page and remembers its details per repository', async () => {
    window.localStorage.clear()
    const full = [...properties, { id: 'owner', name: 'Assignee', typ: 'String' }, { id: 'date', name: 'Due', typ: 'Date' }]
    mocks.fetchLibraryDataDetail.mockResolvedValue({ item: record('A', 'Full body'), properties: full })
    const first = renderPage()
    const toggle = await screen.findByTestId('data-page-toggle-properties')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('cell-prop-status')).toBeVisible()
    expect(screen.getByTestId('cell-owner')).toBeVisible()
    expect(screen.getByTestId('cell-date')).not.toBeVisible()
    fireEvent.click(toggle)
    expect(screen.getByTestId('cell-date')).toBeVisible()
    first.unmount()
    const next = renderPage()
    expect(await screen.findByTestId('data-page-toggle-properties')).toHaveAttribute('aria-expanded', 'true')
    next.unmount()
    render(<DataEditorPage dataId="data-1" org="acme" repo="other" onBack={() => undefined} />)
    expect(await screen.findByTestId('data-page-toggle-properties')).toHaveAttribute('aria-expanded', 'false')
    window.localStorage.clear()
  })

  it('sends a queued Parent edit even when an urgent body save overtakes it', async () => {
    const initial = record('Title', 'body')
    mocks.fetchLibraryDataDetail.mockResolvedValue({
      item: initial,
      properties: [...properties, { id: 'prop-parent', name: 'Parent', typ: 'Parent' }],
    })
    let finishFirstSave!: (item: LibraryDataItem) => void
    const firstSave = new Promise<LibraryDataItem>((resolve) => {
      finishFirstSave = resolve
    })
    mocks.updateLibraryData
      .mockReturnValueOnce(firstSave)
      .mockImplementation(async (_target: unknown, _properties: unknown, item: LibraryDataItem) => item)
    renderPage()

    const chooseParent = await screen.findByRole('button', { name: 'Choose parent' })
    await waitFor(() => expect(chooseParent).toBeEnabled())
    fireEvent.click(screen.getByTestId('data-editor-title'))
    fireEvent.change(screen.getByTestId('data-editor-title-input'), { target: { value: 'Renamed' } })
    fireEvent.keyDown(screen.getByTestId('data-editor-title-input'), { key: 'Enter' })
    await waitFor(() => expect(mocks.updateLibraryData).toHaveBeenCalledTimes(1))

    fireEvent.click(chooseParent)
    fireEvent.click(screen.getByRole('button', { name: 'Save body urgently' }))
    const selectedParent = { propertyId: 'prop-parent', value: { dataIds: ['new-parent'] } }
    expect(mocks.updateLibraryData).toHaveBeenCalledTimes(2)
    expect(mocks.updateLibraryData.mock.calls[1][2].propertyData).not.toContainEqual(selectedParent)

    finishFirstSave({ ...initial, name: 'Renamed' })
    await waitFor(() => expect(mocks.updateLibraryData).toHaveBeenCalledTimes(4))
    expect(mocks.updateLibraryData.mock.calls[2][2].propertyData).toContainEqual(selectedParent)
    expect(mocks.updateLibraryData.mock.calls[3][2].propertyData).toContainEqual({
      propertyId: 'prop-body',
      value: { markdown: 'updated body' },
    })
  })

  /**
   * The table this page goes back to draws from the cache in its first frame,
   * so the confirmed record is cached before the page shows it as confirmed.
   */
  it('caches a confirmed record before showing it as confirmed', async () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    let remembered!: () => void
    cache.rememberDataDetail.mockReturnValue(new Promise<void>((resolve) => {
      remembered = resolve
    }))
    const detail = deferredDetail()
    renderPage()

    detail.resolve({ item: record('Fresh title', 'fresh body'), properties })
    await waitFor(() => {
      expect(cache.rememberDataDetail).toHaveBeenCalled()
    })
    expect(screen.getByRole('heading', { name: 'Remembered title' })).toBeInTheDocument()
    expect(screen.getByTestId('body-editor')).toHaveAttribute('data-editable', 'false')

    remembered()
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Fresh title' })).toBeInTheDocument()
    })
    expect(screen.getByTestId('body-editor')).toHaveAttribute('data-editable', 'true')
  })

  it('reads the store when the record could not be had at once', async () => {
    cache.readDataDetail.mockResolvedValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    deferredDetail()
    renderPage()

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Remembered title' })).toBeInTheDocument()
    })
    expect(cache.readDataDetail).toHaveBeenCalledWith({ org: 'acme', repo: 'docs' }, 'data-1')
  })

  it('draws the remembered record over the row it opened on, body and all', async () => {
    // The record pages were not loaded yet when the page mounted, so the peek
    // found only the table row; the store has the record itself.
    cache.peekDataDetail.mockReturnValue({
      item: record('Row title', 'a preview, not the body'),
      properties,
      complete: false,
    })
    cache.readDataDetail.mockResolvedValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    deferredDetail()
    renderPage()

    expect(screen.getByTestId('data-editor-body-pending')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByTestId('body-editor')).toHaveTextContent('remembered body')
    })
    expect(screen.getByRole('heading', { name: 'Remembered title' })).toBeInTheDocument()
    // Still a memory: read-only until the request confirms it.
    expect(screen.getByTestId('body-editor')).toHaveAttribute('data-editable', 'false')
  })

  it('does not trade the row it opened on for the same row', async () => {
    const row = { item: record('Row title', 'a preview, not the body'), properties, complete: false }
    cache.peekDataDetail.mockReturnValue(row)
    cache.readDataDetail.mockResolvedValue(row)
    deferredDetail()
    renderPage()

    await waitFor(() => {
      expect(cache.readDataDetail).toHaveBeenCalled()
    })
    await Promise.resolve()
    expect(screen.getByTestId('data-editor-body-pending')).toBeInTheDocument()
    expect(screen.queryByText('a preview, not the body')).not.toBeInTheDocument()
  })

  it('does not read the store again for a record it already drew whole', () => {
    cache.peekDataDetail.mockReturnValue({
      item: record('Remembered title', 'remembered body'),
      properties,
      complete: true,
    })
    deferredDetail()
    renderPage()

    expect(cache.readDataDetail).not.toHaveBeenCalled()
  })

  describe('links in the body', () => {
    function renderWithLinks() {
      cache.peekDataDetail.mockReturnValue({
        item: record('Hub', [
          '[same](/acme/docs/data/data-2)',
          '[other](/other-org/kb/data/data-3)',
          '[other web](https://planetlibrary.txcloud.app/other-org/kb/data/data-4)',
          '[outside](https://example.com/page)',
        ].join(' ')),
        properties,
        complete: true,
      })
      deferredDetail()
      const onOpenData = vi.fn()
      const onOpenLibraryPage = vi.fn()
      render(
        <DataEditorPage
          dataId="data-1"
          org="acme"
          repo="docs"
          onBack={() => undefined}
          onOpenData={onOpenData}
          onOpenLibraryPage={onOpenLibraryPage}
        />
      )
      return { onOpenData, onOpenLibraryPage }
    }

    it('opens a record of this repository in place', () => {
      const { onOpenData, onOpenLibraryPage } = renderWithLinks()
      fireEvent.click(screen.getByRole('link', { name: 'same' }))
      expect(onOpenData).toHaveBeenCalledWith('data-2')
      expect(onOpenLibraryPage).not.toHaveBeenCalled()
      expect(desktop.openExternalUrl).not.toHaveBeenCalled()
    })

    it('opens a record of another repository in the app, by path or by its web address', () => {
      const { onOpenData, onOpenLibraryPage } = renderWithLinks()
      fireEvent.click(screen.getByRole('link', { name: 'other' }))
      fireEvent.click(screen.getByRole('link', { name: 'other web' }))
      expect(onOpenLibraryPage).toHaveBeenNthCalledWith(1, { org: 'other-org', repo: 'kb', dataId: 'data-3' })
      expect(onOpenLibraryPage).toHaveBeenNthCalledWith(2, { org: 'other-org', repo: 'kb', dataId: 'data-4' })
      expect(onOpenData).not.toHaveBeenCalled()
      expect(desktop.openExternalUrl).not.toHaveBeenCalled()
    })

    it('opens a Library page the editable editor hands it, and leaves other links to the editor', () => {
      const { onOpenLibraryPage } = renderWithLinks()
      const library = screen.getByRole('button', { name: 'Open link from editor' })
      const outside = screen.getByRole('button', { name: 'Open outside link from editor' })
      fireEvent.click(library)
      fireEvent.click(outside)
      expect(library.dataset.opened).toBe('true')
      expect(outside.dataset.opened).toBe('false')
      expect(onOpenLibraryPage).toHaveBeenCalledExactlyOnceWith({ org: 'other-org', repo: 'kb', dataId: 'data-5' })
    })

    it('does not open a link clicked inside the editable body a second time', () => {
      const { onOpenData, onOpenLibraryPage } = renderWithLinks()
      fireEvent.click(screen.getByRole('link', { name: 'editing' }))
      expect(onOpenLibraryPage).not.toHaveBeenCalled()
      expect(onOpenData).not.toHaveBeenCalled()
      expect(desktop.openExternalUrl).not.toHaveBeenCalled()
    })

    it('opens a child page link in the editable body, which the editor does not open', () => {
      const { onOpenData } = renderWithLinks()
      fireEvent.click(screen.getByRole('link', { name: 'child page' }))
      expect(onOpenData).toHaveBeenCalledExactlyOnceWith('data-6')
    })

    it('hands any other web link to the desktop bridge', () => {
      const { onOpenData, onOpenLibraryPage } = renderWithLinks()
      fireEvent.click(screen.getByRole('link', { name: 'outside' }))
      expect(desktop.openExternalUrl).toHaveBeenCalledWith('https://example.com/page')
      expect(onOpenData).not.toHaveBeenCalled()
      expect(onOpenLibraryPage).not.toHaveBeenCalled()
    })
  })
})
