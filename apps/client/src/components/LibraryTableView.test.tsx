import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LibraryTableView } from './LibraryTableView'
import { QuickRow } from './libraryTable/QuickRow'
import { createNewDatabaseView } from '../lib/databaseViews/databaseViews'
import { RepositorySession } from '../lib/libraryTable/repositorySession'
import { RecordApiError } from '../lib/recordsApi'
import type { CachedRepoTable } from '../lib/libraryReadCache'

const mocks = vi.hoisted(() => ({
  fetchOrganizationMembers: vi.fn(),
  fetchLibraryRepositories: vi.fn(),
  fetchLibraryRepoTableData: vi.fn(),
  fetchLibraryRepoTreeData: vi.fn(),
  canDeleteLibraryData: vi.fn(() => Promise.resolve(true)),
  // One row per page, so a test can express "there is another page" without
  // building a hundred rows to fill one.
  libraryPageSize: vi.fn(() => 1),
  createRepositoryProperty: vi.fn(),
  updateRepositoryProperty: vi.fn(),
  deleteRepositoryProperty: vi.fn(),
  addLibraryData: vi.fn(),
  deleteLibraryData: vi.fn(),
  updateLibraryData: vi.fn(),
}))

vi.mock('../lib/libraryTable/libraryDataCrud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/libraryTable/libraryDataCrud')>()),
  addLibraryData: mocks.addLibraryData,
  deleteLibraryData: mocks.deleteLibraryData,
  updateLibraryData: mocks.updateLibraryData,
}))

vi.mock('../lib/repositorySettingsApi', () => ({
  createRepositoryProperty: mocks.createRepositoryProperty,
  updateRepositoryProperty: mocks.updateRepositoryProperty,
  deleteRepositoryProperty: mocks.deleteRepositoryProperty,
  isRepositoryPermissionError: (error: unknown) =>
    error instanceof Error && error.message === 'permission',
}))

/**
 * What this device remembers of the table. Empty unless a test says
 * otherwise, so every other test here is the first visit it always was.
 */
const cache = vi.hoisted(() => ({
  peekRepoTable: vi.fn<(target: unknown) => CachedRepoTable | null>(() => null),
  readRepoTable: vi.fn<(target: unknown) => Promise<CachedRepoTable | null>>(async () => null),
  rememberRepoTable: vi.fn(),
  peekRepoTreeBranch: vi.fn(() => null),
  readRepoTreeBranch: vi.fn(async () => null),
  rememberRepoTreeBranch: vi.fn(),
  forgetData: vi.fn<(target: unknown, dataId: string) => Promise<void>>(async () => undefined),
  forgetDataPages: vi.fn<(target: unknown, dataId: string) => Promise<void>>(async () => undefined),
  warmDataDetails: vi.fn(),
  subscribeToProperty: vi.fn<(target: unknown, listener: (property: import('../lib/recordsApi').LibraryProperty) => void) => () => void>(() => () => undefined),
  rememberProperty: vi.fn(),
}))

vi.mock('../lib/libraryReadCache', () => cache)

vi.mock('../lib/recordsApi', async (importOriginal) => ({
  RecordApiError: (await importOriginal<typeof import('../lib/recordsApi')>()).RecordApiError,
  fetchOrganizationMembers: mocks.fetchOrganizationMembers,
  fetchLibraryRepositories: mocks.fetchLibraryRepositories,
  fetchLibraryRepoTableData: mocks.fetchLibraryRepoTableData,
  fetchLibraryRepoTreeData: mocks.fetchLibraryRepoTreeData,
  fetchLibraryRepoProperties: vi.fn(),
  canDeleteLibraryData: mocks.canDeleteLibraryData,
  libraryPageSize: mocks.libraryPageSize,
  // The table reads Property types back from the create-Property response and
  // writes them back on rename, so both directions have to exist here.
  normalizeLibraryPropertyType: (typ: string) => typ,
  libraryPropertyTypeWireValue: (typ: string) => typ.toUpperCase(),
}))

describe('LibraryTableView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    // A test that switches to the mobile viewport replaces this; restoring it
    // here keeps that from leaking into the tests that follow.
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    })
    mocks.libraryPageSize.mockReturnValue(1)
    cache.peekRepoTable.mockReturnValue(null)
    cache.readRepoTable.mockResolvedValue(null)
    mocks.fetchLibraryRepoTableData.mockResolvedValue({
      items: [
        {
          id: 'data-1',
          name: 'First item',
          recordVersion: '9007199254740993',
          updatedAt: '2026-06-01T00:00:00.000Z',
          propertyData: [
            { propertyId: 'prop-title', value: { string: 'Alpha' } },
          ],
        },
      ],
      properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
      repoName: 'docs',
    })
  })

  it('loads a member directory once per view and commits only the chosen user ID', async ({ onTestFinished }) => {
    const scroll = HTMLElement.prototype.scrollIntoView
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    HTMLElement.prototype.scrollIntoView = vi.fn()
    onTestFinished(() => {
      HTMLElement.prototype.scrollIntoView = scroll
      vi.unstubAllGlobals()
    })
    const properties = [{ id: 'person', name: 'reviewer', typ: 'Member' }]
    const item = {
      id: 'data-1', name: 'First item', propertyData: [{ propertyId: 'person', value: { member: 'us_ada' } }],
    }
    mocks.fetchOrganizationMembers.mockResolvedValue([
      { id: 'us_ada', name: 'Ada', email: 'ada@example.test' },
      { id: 'us_sam', name: 'Sam', email: 'sam@example.test' },
    ])
    mocks.fetchLibraryRepoTableData.mockResolvedValue({ items: [item], properties, repoName: 'docs' })
    mocks.updateLibraryData.mockImplementationOnce(async (_target, _props, row) => row)
    render(<LibraryTableView org="acme" operatorId="tn_acme" repo="docs" onSelectData={() => undefined} />)
    const label = await screen.findByText('Ada', {}, { timeout: 8000 })
    expect(mocks.fetchOrganizationMembers).toHaveBeenCalledWith('acme', 'tn_acme')
    expect(mocks.fetchOrganizationMembers).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(cache.rememberRepoTable.mock.calls)).not.toContain('sam@example.test')
    fireEvent.click(label)
    const search = await screen.findByTestId('library-editable-input-person')
    fireEvent.change(search, { target: { value: 'sam@' } })
    fireEvent.click(await screen.findByText('Sam'))
    await waitFor(() => expect(mocks.updateLibraryData).toHaveBeenCalledTimes(1))
    expect(mocks.updateLibraryData.mock.calls[0][2].propertyData).toEqual([
      { propertyId: 'person', value: { member: 'us_sam' } },
    ])
    expect(mocks.updateRepositoryProperty).not.toHaveBeenCalled()
  })

  it('pages only through the active filter and keeps filtered rows out of the repository cache', async () => {
    const base = createNewDatabaseView('db', 'table', 0, 'People')
    const filtered = {
      ...base, filters: { ...base.filters, options: { person: 'us_ada', archived: 'false' } },
    }
    const props = { org: 'acme', repo: 'docs', onSelectData: () => undefined }
    const page = (name: string, more = false) => ({
      items: [{
        id: name, name, propertyData: [{ propertyId: 'person', value: { member: 'us_ada' } }],
      }],
      properties: [{ id: 'person', name: 'Owner', typ: 'Member' }, { id: 'archived', name: 'Archived', typ: 'Boolean' }],
      repoName: 'docs', totalItems: 2, nextPage: more ? 2 : undefined,
    })
    mocks.fetchOrganizationMembers.mockResolvedValue([{ id: 'us_ada', name: 'Ada' }])
    mocks.fetchLibraryRepoTableData.mockResolvedValueOnce(page('Beyond 100', true))
      .mockResolvedValueOnce(page('Beyond 200')).mockResolvedValueOnce(page('All rows'))
    const { rerender } = render(<LibraryTableView {...props} view={filtered} />)
    expect(await screen.findByText('Beyond 100')).toBeInTheDocument()
    const options = { filters: [
      { propertyId: 'archived', value: 'false' }, { propertyId: 'person', value: 'us_ada' },
    ] }
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenLastCalledWith(expect.anything(), 1, options)
    rerender(<LibraryTableView {...props} view={{ ...filtered, filters: {
      ...filtered.filters, options: { archived: 'false', person: 'us_ada' },
    } }} />)
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId('library-table-load-more'))
    expect(await screen.findByText('Beyond 200')).toBeInTheDocument()
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenLastCalledWith(expect.anything(), 2, options)
    expect(cache.rememberRepoTable).not.toHaveBeenCalled()
    rerender(<LibraryTableView {...props} view={base} />)
    expect(await screen.findByText('All rows')).toBeInTheDocument()
    expect(screen.queryByText('Beyond 200')).not.toBeInTheDocument()
    expect(cache.rememberRepoTable).toHaveBeenCalled()
    expect(JSON.stringify(cache.rememberRepoTable.mock.calls)).not.toContain('Beyond')
  })

  it('discards a late page when a list switches to unassigned members', async () => {
    const view = createNewDatabaseView('db', 'list', 0, 'People')
    const list = (person: string) => <LibraryTableView org="acme" repo="docs" onSelectData={() => undefined}
      view={{ ...view, filters: { ...view.filters, options: { person } } }} />
    const properties = [{ id: 'person', name: 'Owner', typ: 'Member' }]
    let finish!: (value: unknown) => void
    const late = new Promise((resolve) => { finish = resolve })
    mocks.fetchOrganizationMembers.mockResolvedValue([{ id: 'us_ada', name: 'Ada' }])
    mocks.fetchLibraryRepoTableData.mockResolvedValueOnce({
      items: [{ id: 'a', name: 'Assigned', propertyData: [{ propertyId: 'person', value: { member: 'us_ada' } }] }],
      properties, repoName: 'docs', totalItems: 2, nextPage: 2,
    }).mockReturnValueOnce(late).mockResolvedValueOnce({
      items: [{ id: 'b', name: 'Waiting', propertyData: [] }], properties, repoName: 'docs', totalItems: 1,
    })
    const { rerender } = render(list('us_ada'))
    fireEvent.click(await screen.findByTestId('library-table-load-more'))
    rerender(list('unassigned'))
    expect(await screen.findByText('Waiting')).toBeInTheDocument()
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenLastCalledWith(expect.anything(), 1, {
      filters: [{ propertyId: 'person', value: 'unassigned' }],
    })
    await act(async () => {
      finish({ items: [{ id: 'c', name: 'Outdated', propertyData: [] }], properties, nextPage: 3 })
      await late
    })
    expect(screen.queryByText('Outdated')).not.toBeInTheDocument()
    expect(screen.queryByTestId('library-table-load-more')).not.toBeInTheDocument()
    expect(cache.rememberRepoTable).not.toHaveBeenCalled()
  })

  it('loads data-list rows and renders dynamic property columns', async () => {
    render(
      <LibraryTableView
        org="quantum-box"
        repo="docs"
        onSelectData={() => undefined}
      />
    )

    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })

    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledWith({
      org: 'quantum-box',
      repo: 'docs',
      operatorId: undefined,
      repoName: undefined,
    })
    expect(screen.getByText('Title')).toBeInTheDocument()
    expect(screen.getByText('Alpha')).toBeInTheDocument()
  })

  it('keeps the identifier visible in search results on wide tables', async () => {
    const identifier = { id: 'ref', name: 'Identifier', typ: 'Id' }
    const other = ['Status', 'Priority', 'Assignee', 'Start', 'End'].map((name) => ({
      id: name, name, typ: 'String',
    }))
    const result = { id: 'data-1', name: 'First item', propertyData: [{ propertyId: 'ref', value: { id: 'DATA-103' } }] }
    mocks.fetchLibraryRepoTableData.mockResolvedValueOnce({
      properties: [identifier, ...other], items: [result], repoName: 'docs',
    })
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    expect(await screen.findByText('First item')).toBeVisible()
    expect(screen.queryByText('Identifier')).toBeNull()
    fireEvent.change(screen.getByTestId('library-table-global-filter'), { target: { value: 'DATA-103' } })
    expect(screen.getByText('DATA-103')).toBeVisible()
    expect(screen.getByText('First item')).toBeVisible()
  })

  it('retries and paginates the opened branch without reopening the whole tree', async () => {
    const properties = [{ id: 'parent', name: 'Parent', typ: 'Parent' }]
    const parent = { id: 'root', name: 'Parent page', propertyData: [] }
    const child = { id: 'child', name: 'First child', propertyData: [] }
    const secondChild = { id: 'second', name: 'Second child', propertyData: [] }
    mocks.fetchLibraryRepoTableData.mockResolvedValueOnce({ items: [parent, child], properties, repoName: 'docs' })
    mocks.fetchLibraryRepoTreeData
      .mockResolvedValueOnce({ items: [{ item: parent, hasChildren: true }], properties })
      .mockRejectedValueOnce(new Error('Cannot load children'))
      .mockResolvedValueOnce({ items: [{ item: child, hasChildren: false }], nextPage: 2 })
      .mockResolvedValueOnce({ items: [{ item: secondChild, hasChildren: false }] })
    const onSelectData = vi.fn()
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={onSelectData} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Hierarchy' }))
    await waitFor(() => expect(mocks.fetchLibraryRepoTreeData).toHaveBeenCalledTimes(1))
    await act(async () => {
      await mocks.fetchLibraryRepoTreeData.mock.results[0]?.value
    })
    fireEvent.click(screen.getByRole('button', { name: 'Pages in Parent page' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Pages in Parent page' })).toHaveAttribute('aria-expanded', 'true')
    })
    await waitFor(() => expect(mocks.fetchLibraryRepoTreeData).toHaveBeenCalledTimes(2))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry loading children of Parent page' }))
    expect(await screen.findByText('First child')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Load more children of Parent page' }))
    expect(await screen.findByText('Second child')).toBeVisible()
    expect(mocks.fetchLibraryRepoTreeData.mock.calls.map(([, parentId, page]) => [parentId, page])).toEqual([
      [null, 1], ['root', 1], ['root', 1], ['root', 2],
    ])
    expect(onSelectData).not.toHaveBeenCalled()
  })

  it('creates an untitled record and hands it over to be opened', async () => {
    const created = { id: 'data-new', name: 'Untitled', propertyData: [] }
    mocks.addLibraryData.mockResolvedValue(created)
    const onDataCreated = vi.fn()
    render(
      <LibraryTableView
        org="quantum-box"
        repo="docs"
        onSelectData={() => undefined}
        onDataCreated={onDataCreated}
      />
    )
    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-add-row'))

    await waitFor(() => {
      expect(onDataCreated).toHaveBeenCalledWith(created)
    })
    expect(mocks.addLibraryData).toHaveBeenCalledTimes(1)
    expect(mocks.addLibraryData.mock.calls[0][2]).toEqual({
      name: 'Untitled',
      propertyData: [],
    })
    // Nothing asks for a name first; the editor does that.
    expect(screen.queryByTestId('library-table-new-row-name')).not.toBeInTheDocument()
  })

  it.each([true, false])('focuses the enabled quick row after a delayed busy update (created %s)', async (created) => {
    const session = new RepositorySession()
    let resolve!: (ok: boolean) => void
    const onCreate = vi.fn(() => new Promise<boolean>((finish) => { resolve = finish }))
    const row = (busy: boolean) => <QuickRow view="table" session={session} busy={busy} onCreate={onCreate} />
    const { rerender } = render(row(false))
    fireEvent.click(screen.getByTestId('quick-add-row'))
    const title = screen.getByTestId('quick-row-name')
    fireEvent.change(title, { target: { value: 'Follow up' } })
    fireEvent.submit(title.closest('form')!)
    // Browsers blur when disabling the input. JSDOM ignores blur once disabled.
    title.blur()
    rerender(row(true))
    await act(async () => { resolve(created) })
    const next = screen.getByTestId(created ? 'quick-add-row' : 'quick-row-name')
    expect(next).toBeDisabled()
    expect(next).not.toHaveFocus()
    rerender(row(false))
    expect(next).toHaveFocus()
    if (!created) expect(next).toHaveValue('Follow up')
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('keeps the inline draft on a rejected create and adds exactly one confirmed row in place', async () => {
    const created = { id: 'quick', name: 'Release plan', propertyData: [] }
    mocks.addLibraryData.mockRejectedValueOnce(new Error('Create rejected')).mockResolvedValueOnce(created)
    const onDataCreated = vi.fn()
    render(<LibraryTableView org="test" repo="docs" onSelectData={() => undefined} onDataCreated={onDataCreated} />)
    fireEvent.click(await screen.findByTestId('quick-add-row'))
    const title = screen.getByTestId('quick-row-name')
    fireEvent.change(title, { target: { value: 'Release plan' } })
    fireEvent.keyDown(title, { key: 'Enter', isComposing: true })
    expect(mocks.addLibraryData).not.toHaveBeenCalled()
    fireEvent.submit(title.closest('form')!)
    await waitFor(() => expect(mocks.addLibraryData).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(title).toBeEnabled())
    expect(title).toHaveValue('Release plan')
    expect(screen.queryByText('Release plan')).not.toBeInTheDocument()
    fireEvent.submit(title.closest('form')!)
    expect(await screen.findByTestId('library-table-row-quick')).toBeVisible()
    expect(screen.getAllByText('Release plan')).toHaveLength(1)
    expect(mocks.addLibraryData.mock.calls[1][2]).toEqual({ name: 'Release plan', propertyData: [] })
    expect(onDataCreated).not.toHaveBeenCalled()
  })

  it('opens a pending row immediately and does not navigate again on acknowledgement', async () => {
    let finish!: (item: unknown) => void
    mocks.updateLibraryData.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const onSelectData = vi.fn()
    render(<LibraryTableView org="test" repo="docs" onSelectData={onSelectData} />)
    fireEvent.click(await screen.findByTestId('library-table-rename-data-1'))
    const input = screen.getByDisplayValue('First item')
    fireEvent.change(input, { target: { value: 'New title' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(screen.getByTestId('library-table-open-data-1'))
    expect(onSelectData).toHaveBeenCalledWith(expect.objectContaining({ name: 'New title' }))
    await act(async () => finish({ id: 'data-1', name: 'New title', propertyData: [] }))
    expect(onSelectData).toHaveBeenCalledTimes(1)
  })

  it('creates a record when one is requested from outside', async () => {
    const created = { id: 'data-new', name: 'Untitled', propertyData: [] }
    mocks.addLibraryData.mockResolvedValue(created)
    const onDataCreated = vi.fn()
    const onCreateRequestHandled = vi.fn()
    const { rerender } = render(
      <LibraryTableView
        org="quantum-box"
        repo="docs"
        onSelectData={() => undefined}
        onDataCreated={onDataCreated}
      />
    )
    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })
    expect(mocks.addLibraryData).not.toHaveBeenCalled()

    rerender(
      <LibraryTableView
        org="quantum-box"
        repo="docs"
        onSelectData={() => undefined}
        onDataCreated={onDataCreated}
        createRequested
        onCreateRequestHandled={onCreateRequestHandled}
      />
    )

    await waitFor(() => {
      expect(onDataCreated).toHaveBeenCalledWith(created)
    })
    expect(mocks.addLibraryData).toHaveBeenCalledTimes(1)
    expect(onCreateRequestHandled).toHaveBeenCalled()
  })

  it('offers no next page when the first one was the last', async () => {
    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )

    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('library-table-load-more')).not.toBeInTheDocument()
  })

  /**
   * The load-more control sits outside the viewport branches. It used to be
   * rendered only inside the desktop table, which left a phone with no way
   * to reach anything after the first page.
   */
  it('offers the next page on a mobile viewport too', async () => {
    // The hook reads `matchMedia`, so this is what actually selects the card
    // list; setting `innerWidth` would leave the desktop branch rendering and
    // the test would pass without ever exercising mobile.
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    })
    mocks.fetchLibraryRepoTableData.mockResolvedValue({
      items: [
        {
          id: 'data-1',
          name: 'First item',
          updatedAt: '2026-06-01T00:00:00.000Z',
          propertyData: [{ propertyId: 'prop-title', value: { string: 'Alpha' } }],
        },
      ],
      properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
      repoName: 'docs',
      hasMore: true,
      nextPage: 2,
      totalItems: 2,
    })

    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )

    // The control only renders once a page has loaded and reports another,
    // so finding it is proof both that the listing arrived and that it is
    // reachable here. (The card list itself is virtualized, and jsdom gives
    // it no height, so its rows are not in the DOM to assert on.)
    await waitFor(() => {
      expect(screen.getByTestId('library-table-load-more')).toBeInTheDocument()
    })
    // Proof the card list, not the desktop table, is what rendered.
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  /**
   * A later page that fails must not take the table with it: `error` blanks
   * the listing, so a page-2 timeout used to remove the page-1 rows the
   * reader was reading.
   */
  it('keeps the loaded rows when a later page fails', async () => {
    mocks.fetchLibraryRepoTableData.mockReset()
    mocks.fetchLibraryRepoTableData.mockImplementation(async (
      _target: unknown,
      page = 1
    ) => {
      if (page !== 1) throw new Error('network down')
      return {
        items: [
          {
            id: 'data-1',
            name: 'First item',
            updatedAt: '2026-06-01T00:00:00.000Z',
            propertyData: [{ propertyId: 'prop-title', value: { string: 'Alpha' } }],
          },
        ],
        properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
        repoName: 'docs',
        hasMore: true,
        nextPage: 2,
        totalItems: 2,
      }
    })

    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )

    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-load-more'))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })
    expect(screen.getByText('First item')).toBeInTheDocument()
    expect(screen.getByTestId('library-table-load-more')).toBeInTheDocument()
  })

  /**
   * Opening a table used to download every page before drawing a row. Now
   * it draws the first page and the reader asks for the rest.
   */
  it('appends the next page when the reader asks for it', async () => {
    mocks.fetchLibraryRepoTableData.mockReset()
    mocks.fetchLibraryRepoTableData.mockImplementation(async (
      _target: unknown,
      page = 1
    ) => ({
      items: [
        {
          id: `data-${page}`,
          name: `Item ${page}`,
          updatedAt: '2026-06-01T00:00:00.000Z',
          propertyData: [{ propertyId: 'prop-title', value: { string: `Value ${page}` } }],
        },
      ],
      properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
      repoName: 'docs',
      hasMore: page < 2,
      ...(page < 2 ? { nextPage: page + 1 } : {}),
      totalItems: 2,
    }))

    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )

    await waitFor(() => {
      expect(screen.getByText('Item 1')).toBeInTheDocument()
    })
    expect(screen.queryByText('Item 2')).not.toBeInTheDocument()
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('library-table-load-more'))

    await waitFor(() => {
      expect(screen.getByText('Item 2')).toBeInTheDocument()
    })
    expect(screen.getByText('Item 1')).toBeInTheDocument()
    expect(screen.queryByTestId('library-table-load-more')).not.toBeInTheDocument()
  })

  /** jsdom lays nothing out, so the test says where the reader is. */
  const scrollTo = (element: HTMLElement, scrollTop: number, scrollHeight = 4000) => {
    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: scrollHeight })
    Object.defineProperty(element, 'clientHeight', { configurable: true, value: 500 })
    element.scrollTop = scrollTop
    fireEvent.scroll(element)
  }
  const pageOf = (page: number, last: number) => ({
    items: [{ id: `data-${page}`, name: `Item ${page}`, propertyData: [] }],
    properties: [], repoName: 'docs', totalItems: last,
    ...(page < last ? { nextPage: page + 1 } : {}),
  })
  const tableScroller = () => screen.getByRole('table').parentElement!

  it('loads one page for each scroll near the end', async () => {
    mocks.fetchLibraryRepoTableData.mockImplementation(async (_target: unknown, page = 1) => pageOf(page, 3))
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    await screen.findByText('Item 1')

    scrollTo(tableScroller(), 100)
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledTimes(1)

    scrollTo(tableScroller(), 3400)
    fireEvent.scroll(tableScroller())
    await screen.findByText('Item 2')
    // The end is still in sight and one scroll arrived during the request.
    await screen.findByText('Item 3')
    expect(mocks.fetchLibraryRepoTableData.mock.calls.map((call) => call[1])).toEqual([undefined, 2, 3])
  })

  it('does not walk the repository while the end stays in sight', async () => {
    mocks.fetchLibraryRepoTableData.mockImplementation(async (_target: unknown, page = 1) => pageOf(page, 9))
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    await screen.findByText('Item 1')
    scrollTo(tableScroller(), 0, 400)
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledTimes(1)
    scrollTo(tableScroller(), 3400)
    await screen.findByText('Item 2')
    await waitFor(() => expect(screen.getByTestId('library-table-load-more')).toBeEnabled())
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledTimes(2)
  })

  it('leaves a failed page to the button', async () => {
    mocks.fetchLibraryRepoTableData.mockResolvedValueOnce(pageOf(1, 2))
      .mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce(pageOf(2, 2))
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    await screen.findByText('Item 1')
    scrollTo(tableScroller(), 3400)
    await screen.findByRole('alert')
    scrollTo(tableScroller(), 3450)
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByTestId('library-table-load-more'))
    await screen.findByText('Item 2')
  })

  it('loads the next root page as the list scrolls', async () => {
    const tree = (page: number) => ({
      items: [{ item: { id: `data-${page}`, name: `Item ${page}`, propertyData: [] }, hasChildren: false }],
      properties: [], nextPage: page < 2 ? page + 1 : undefined,
    })
    mocks.fetchLibraryRepoTreeData.mockImplementation(async (_target: unknown, _parent: unknown, page = 1) => tree(page))
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined}
      view={createNewDatabaseView('db', 'list', 0, 'Pages')} />)
    await screen.findByText('Item 1')
    scrollTo(screen.getByTestId('repository-contents'), 3400)
    await screen.findByText('Item 2')
  })

  it('advances when an insertion at the top makes pages overlap', async () => {
    mocks.libraryPageSize.mockReturnValue(2)
    const pages = [[1, 2], [2, 3], [4]]
    mocks.fetchLibraryRepoTableData.mockImplementation(async (_target: unknown, page = 1) => ({
      items: pages[page - 1].map((id) => ({
        id: `data-${id}`,
        name: `Item ${id}`,
        propertyData: [],
      })),
      properties: [],
      repoName: 'docs',
      nextPage: page < pages.length ? page + 1 : undefined,
    }))

    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)

    fireEvent.click(await screen.findByTestId('library-table-load-more'))
    await screen.findByText('Item 3')
    fireEvent.click(screen.getByTestId('library-table-load-more'))
    await screen.findByText('Item 4')

    expect(screen.getAllByText('Item 2')).toHaveLength(1)
    expect(screen.queryByTestId('library-table-load-more')).not.toBeInTheDocument()
  })

  it('loads the first unseen row when a deletion shifts it into the preceding page', async () => {
    mocks.deleteLibraryData.mockResolvedValue(undefined)
    const row = (id: number) => ({ id: `data-${id}`, name: `Item ${id}`, propertyData: [] })
    mocks.fetchLibraryRepoTableData
      .mockResolvedValueOnce({ items: [row(1)], properties: [], nextPage: 2 })
      .mockResolvedValueOnce({ items: [row(2)], properties: [] })

    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)

    fireEvent.click(await screen.findByTestId('library-table-delete-data-1'))
    fireEvent.click(screen.getByTestId('library-delete-dialog-confirm'))
    await waitFor(() => expect(screen.queryByText('Item 1')).not.toBeInTheDocument())
    fireEvent.click(screen.getByTestId('library-table-load-more'))
    await screen.findByText('Item 2')

    expect(mocks.fetchLibraryRepoTableData).toHaveBeenLastCalledWith(expect.any(Object), 1)
  })

  it('adds a column from the header and shows it straight away', async () => {
    mocks.createRepositoryProperty.mockResolvedValue({
      id: 'prop-owner',
      name: 'Owner',
      displayName: 'Owner',
      typ: 'STRING',
      meta: null,
    })

    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )
    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-add-column'))
    fireEvent.change(screen.getByTestId('library-table-add-column-name'), {
      target: { value: 'Owner' },
    })
    fireEvent.change(screen.getByTestId('library-table-add-column-display-name'), {
      target: { value: 'Owner' },
    })
    fireEvent.click(screen.getByTestId('library-table-add-column-submit'))

    await waitFor(() => {
      expect(screen.getByText('Owner')).toBeInTheDocument()
    })
    expect(mocks.createRepositoryProperty).toHaveBeenCalledWith(
      { orgUsername: 'quantum-box', repoUsername: 'docs' },
      { name: 'Owner', displayName: 'Owner', type: 'STRING' },
    )
  })

  it('keeps a cell editor open when the add-column panel hands back focus late', async () => {
    mocks.createRepositoryProperty.mockResolvedValue({
      id: 'prop-owner', name: 'owner', displayName: 'Owner', typ: 'String', meta: null,
    })
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    await screen.findByText('First item')
    fireEvent.click(screen.getByTestId('library-table-add-column'))
    fireEvent.change(screen.getByTestId('library-table-add-column-name'), { target: { value: 'owner' } })
    fireEvent.change(screen.getByTestId('library-table-add-column-display-name'), { target: { value: 'Owner' } })

    // Radix returns focus in a timer after the panel leaves the DOM. Click in
    // that gap, when the panel no longer sees the click as an outside one.
    const panel = screen.getByTestId('library-table-add-column-panel')
    const opened = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (panel.isConnected) return
        observer.disconnect()
        fireEvent.click(screen.getAllByRole('button', { name: 'Edit Owner' })[0])
        resolve()
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    fireEvent.click(screen.getByTestId('library-table-add-column-submit'))
    await opened
    const input = screen.getByTestId('library-editable-input-prop-owner')
    expect(input).toHaveFocus()
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(input).toBeInTheDocument()
    expect(input).toHaveFocus()
  })

  it('creates a Relation from the table with a same-organization Database target', async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn()
    mocks.fetchLibraryRepositories.mockResolvedValue([
      { id: 'rp_1', orgUsername: 'quantum-box', username: 'people', name: 'People', databases: ['db_people'] },
      { id: 'rp_2', orgUsername: 'other', username: 'hidden', name: 'Other org', databases: ['db_hidden'] },
      { id: 'rp_3', orgUsername: 'quantum-box', username: 'docs', name: 'Markdown', backendKind: 'CLOUDFLARE_ARTIFACTS' },
      { id: 'rp_4', orgUsername: 'quantum-box', username: 'legacy', name: 'Missing DB' },
    ])
    mocks.createRepositoryProperty.mockResolvedValue({
      id: 'prop-owner', name: 'owner', displayName: 'Owner', typ: 'Relation', meta: { databaseId: 'db_people' },
    })
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    await screen.findByText('First item')
    fireEvent.click(screen.getByTestId('library-table-add-column'))
    expect(mocks.fetchLibraryRepositories).not.toHaveBeenCalled()
    fireEvent.change(screen.getByTestId('library-table-add-column-name'), { target: { value: 'owner' } })
    fireEvent.change(screen.getByTestId('library-table-add-column-display-name'), { target: { value: 'Owner' } })
    fireEvent.keyDown(screen.getByTestId('library-table-add-column-type'), { key: 'Enter' })
    fireEvent.keyDown(await screen.findByRole('option', { name: 'Relation' }), { key: 'Enter' })
    await screen.findByRole('option', { name: 'quantum-box / People' })
    expect(screen.queryByRole('option', { name: /Other org|Markdown|Missing DB/ })).toBeNull()
    const submit = screen.getByTestId('library-table-add-column-submit')
    expect(submit).toBeDisabled()
    fireEvent.change(screen.getByRole('combobox', { name: 'Related repository' }), { target: { value: 'db_people' } })
    fireEvent.click(submit)
    await waitFor(() => expect(mocks.createRepositoryProperty).toHaveBeenCalledWith(
      { orgUsername: 'quantum-box', repoUsername: 'docs' },
      { name: 'owner', displayName: 'Owner', type: 'RELATION', relationDatabaseId: 'db_people' },
    ))
    expect(await screen.findByText('Owner')).toBeVisible()
  })

  it('keeps an unsaved relation selection when the surrounding view re-renders', async ({ onTestFinished }) => {
    const scroll = HTMLElement.prototype.scrollIntoView
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    HTMLElement.prototype.scrollIntoView = vi.fn()
    onTestFinished(() => {
      HTMLElement.prototype.scrollIntoView = scroll
      vi.unstubAllGlobals()
    })
    mocks.fetchLibraryRepositories.mockResolvedValue([
      { id: 'rp_people', orgUsername: 'quantum-box', username: 'people', databases: ['db_people'] },
    ])
    mocks.fetchLibraryRepoTableData
      .mockResolvedValueOnce({
        items: [{ id: 'data-1', name: 'Article', recordVersion: '3', propertyData: [] }],
        properties: [{ id: 'prop-owner', name: 'Owner', typ: 'Relation', meta: { databaseId: 'db_people' } }],
      })
      .mockResolvedValueOnce({
        items: [{ id: 'person-1', name: 'Aoi Tanaka' }], properties: [],
      })
    const table = () => <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    const { rerender } = render(table())
    fireEvent.click(await screen.findByTestId('library-relation-cell-prop-owner'))
    fireEvent.click(await screen.findByRole('option', { name: /Aoi Tanaka/ }))
    expect(screen.getByRole('option', { name: /Aoi Tanaka/ })).toHaveAttribute('aria-checked', 'true')
    rerender(table())
    expect(screen.getByRole('option', { name: /Aoi Tanaka/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('button', { name: /Save 1 link/ })).toBeEnabled()
  })

  /**
   * Hiding is the reader's own arrangement rather than a change to the
   * repository, so it has to survive the table being opened again.
   */
  it('hides a column from its header menu and remembers it', async () => {
    const { unmount } = render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )
    await waitFor(() => {
      expect(screen.getByText('Title')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-column-menu-prop-title'))
    fireEvent.click(screen.getByTestId('library-table-hide-prop-title'))

    await waitFor(() => {
      expect(screen.queryByText('Title')).not.toBeInTheDocument()
    })

    unmount()
    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )
    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })
    expect(screen.queryByText('Title')).not.toBeInTheDocument()
  })

  /**
   * A repository nobody has written to yet is exactly when someone needs to
   * define a column, so the header has to be there before the first row is.
   */
  it('keeps the column header reachable when the repository has no rows', async () => {
    mocks.fetchLibraryRepoTableData.mockResolvedValue({
      items: [],
      properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
      repoName: 'docs',
    })

    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )

    await waitFor(() => {
      expect(screen.getByTestId('library-table-empty')).toBeInTheDocument()
    })
    expect(screen.getByTestId('library-table-add-column')).toBeInTheDocument()
    expect(screen.getByText('Title')).toBeInTheDocument()
  })

  /**
   * A listing says nothing about who may change Properties, so the table
   * learns it from the refusal and stops offering what cannot succeed.
   */
  it('stops offering Property writes once the repository refuses one', async () => {
    mocks.createRepositoryProperty.mockRejectedValue(new Error('permission'))

    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )
    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-add-column'))
    fireEvent.change(screen.getByTestId('library-table-add-column-name'), {
      target: { value: 'Owner' },
    })
    fireEvent.change(screen.getByTestId('library-table-add-column-display-name'), {
      target: { value: 'Owner' },
    })
    fireEvent.click(screen.getByTestId('library-table-add-column-submit'))

    await waitFor(() => {
      expect(screen.queryByTestId('library-table-add-column')).not.toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('library-table-column-menu-prop-title'))
    expect(screen.queryByTestId('library-table-rename-prop-title')).not.toBeInTheDocument()
    expect(screen.queryByTestId('library-table-delete-column-prop-title')).not.toBeInTheDocument()
  })

  it('renames a Property from its header menu', async () => {
    mocks.updateRepositoryProperty.mockResolvedValue({
      id: 'prop-title',
      name: 'Title',
      displayName: 'Heading',
      typ: 'STRING',
    })

    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )
    await waitFor(() => {
      expect(screen.getByText('Title')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-column-menu-prop-title'))
    fireEvent.click(screen.getByTestId('library-table-rename-prop-title'))
    const input = screen.getByTestId('library-table-rename-input-prop-title')
    fireEvent.change(input, { target: { value: 'Heading' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(screen.getByText('Heading')).toBeInTheDocument()
    })
    expect(mocks.updateRepositoryProperty).toHaveBeenCalledWith(
      { orgUsername: 'quantum-box', repoUsername: 'docs' },
      'prop-title',
      { name: 'Title', displayName: 'Heading', type: 'STRING' },
    )
  })

  it('shows an option another screen saved', async () => {
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    await screen.findByText('Title')
    const publish = cache.subscribeToProperty.mock.calls.at(-1)![1]
    act(() => publish({ id: 'prop-title', name: 'Title', displayName: 'Renamed elsewhere', typ: 'STRING' }))
    expect(screen.getByText('Renamed elsewhere')).toBeInTheDocument()
  })

  describe('with a table this device remembers', () => {
    const remembered: CachedRepoTable = {
      items: [
        {
          id: 'data-1',
          name: 'Remembered item',
          updatedAt: '2026-05-01T00:00:00.000Z',
          propertyData: [{ propertyId: 'prop-title', value: { string: 'Old' } }],
        },
      ],
      properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
      nextPage: null,
      totalItems: 1,
    }

    function deferredListing() {
      let resolve!: (value: unknown) => void
      let reject!: (error: unknown) => void
      mocks.fetchLibraryRepoTableData.mockReset()
      mocks.fetchLibraryRepoTableData.mockReturnValue(
        new Promise((resolveListing, rejectListing) => {
          resolve = resolveListing
          reject = rejectListing
        })
      )
      return { resolve: (value: unknown) => resolve(value), reject: (error: unknown) => reject(error) }
    }

    it.each([true, false])('keeps one new row when an older refresh arrives (listed %s)', async (listed) => {
      const created = { id: 'new', name: 'Added while refreshing', propertyData: [] }
      mocks.addLibraryData.mockResolvedValueOnce(created)
      render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={vi.fn()} />)
      await screen.findByText('First item')
      const listing = deferredListing()
      fireEvent.keyDown(screen.getByRole('button', { name: 'Data options' }), { key: 'Enter' })
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Refresh data' }))
      fireEvent.click(screen.getByTestId('quick-add-row'))
      const title = screen.getByTestId('quick-row-name')
      fireEvent.change(title, { target: { value: created.name } })
      fireEvent.submit(title.closest('form')!)
      expect(await screen.findByTestId('library-table-row-new')).toBeVisible()
      listing.resolve({
        ...remembered,
        items: listed ? [...remembered.items, created] : remembered.items,
        totalItems: listed ? 2 : 1,
      })
      expect(await screen.findByText('Remembered item')).toBeVisible()
      expect(screen.getAllByText(created.name)).toHaveLength(1)
    })

    it.each([true, false])('finishes loading when a page save beats the listing (cache %s)', async (cached) => {
      const session = new RepositorySession()
      const item = remembered.items[0]!
      const saved = { ...item, name: 'Saved from page' }
      const finish = session.edits.beginPageWrite(item, saved)
      if (cached) cache.peekRepoTable.mockReturnValue(remembered)
      const listing = deferredListing()
      render(<LibraryTableView session={session} org="quantum-box" repo="docs" onSelectData={vi.fn()} />)
      act(() => finish(saved, new Map()))
      listing.resolve({
        ...remembered,
        items: [item, { ...item, id: 'data-2', name: 'Another page' }],
      })
      expect(await screen.findByText('Another page')).toBeVisible()
      expect(screen.getByText('Saved from page')).toBeVisible()
      expect(screen.queryByText('Remembered item')).toBeNull()
      expect(screen.getByTestId('library-table-add-row')).toBeEnabled()
    })

    /**
     * The whole point: going back to a table draws it in the first frame, not
     * after a round trip. And a remembered row may not be written from --
     * a write sends the whole row, stale values included.
     */
    it('draws it at once, read-only until the listing confirms it', async () => {
      cache.peekRepoTable.mockReturnValue(remembered)
      const listing = deferredListing()

      render(
        <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
      )

      expect(screen.getByText('Remembered item')).toBeInTheDocument()
      expect(screen.queryByTestId('library-table-loading')).not.toBeInTheDocument()
      expect(await screen.findByTestId('library-table-delete-data-1')).toBeDisabled()
      expect(screen.getByTestId('library-table-add-row')).toBeDisabled()

      listing.resolve({
        items: [
          {
            id: 'data-1',
            name: 'Listed item',
            updatedAt: '2026-06-01T00:00:00.000Z',
            propertyData: [{ propertyId: 'prop-title', value: { string: 'New' } }],
          },
        ],
        properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
        repoName: 'docs',
      })

      await waitFor(() => {
        expect(screen.getByText('Listed item')).toBeInTheDocument()
      })
      expect(screen.queryByText('Remembered item')).not.toBeInTheDocument()
      expect(screen.getByTestId('library-table-delete-data-1')).not.toBeDisabled()
      expect(screen.getByTestId('library-table-add-row')).not.toBeDisabled()
    })

    it('keeps it on screen when the listing fails, and says so', async () => {
      cache.peekRepoTable.mockReturnValue(remembered)
      const listing = deferredListing()

      render(
        <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
      )
      listing.reject(new Error('network down'))

      await waitFor(() => {
        expect(screen.getByTestId('library-table-stale-notice')).toHaveTextContent('network down')
      })
      expect(screen.getByTestId('library-table-stale-notice')).toHaveTextContent(
        'Showing the copy saved on this device.'
      )
      expect(screen.getByText('Remembered item')).toBeInTheDocument()
      expect(screen.queryByTestId('library-table-error')).not.toBeInTheDocument()
      expect(screen.getByTestId('library-table-delete-data-1')).toBeDisabled()
    })

    it('reads it from the store when it could not be had at once', async () => {
      cache.readRepoTable.mockResolvedValue(remembered)
      const listing = deferredListing()

      render(
        <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
      )

      await waitFor(() => {
        expect(screen.getByText('Remembered item')).toBeInTheDocument()
      })
      expect(cache.readRepoTable).toHaveBeenCalledWith({ org: 'quantum-box', repo: 'docs' })

      listing.resolve({
        items: [],
        properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
        repoName: 'docs',
      })
      await waitFor(() => {
        expect(screen.getByTestId('library-table-empty')).toBeInTheDocument()
      })
    })
  })

  it('loads the record pages its rows open onto', () => {
    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )

    expect(cache.warmDataDetails).toHaveBeenCalled()
  })

  it('remembers the listed table for the next visit', async () => {
    render(
      <LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />
    )

    await waitFor(() => {
      expect(cache.rememberRepoTable).toHaveBeenCalledWith(
        { org: 'quantum-box', repo: 'docs' },
        expect.objectContaining({
          items: [expect.objectContaining({ id: 'data-1', name: 'First item' })],
          properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
        })
      )
    })
  })

  /**
   * The record's page, opened next, draws from the cache in its first frame,
   * so the deletion does not read as done until the cache has forgotten it.
   */
  it('hides a deleted row while cache cleanup is pending', async () => {
    mocks.deleteLibraryData.mockResolvedValue(undefined)
    let forgotten!: () => void
    cache.forgetData.mockReturnValue(new Promise<void>((resolve) => {
      forgotten = resolve
    }))
    const onDataDeleted = vi.fn()
    render(
      <LibraryTableView
        org="quantum-box"
        repo="docs"
        onSelectData={() => undefined}
        onDataDeleted={onDataDeleted}
      />
    )
    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-delete-data-1'))
    fireEvent.click(screen.getByTestId('library-delete-dialog-confirm'))
    await waitFor(() => {
      expect(cache.forgetData).toHaveBeenCalledWith({ org: 'quantum-box', repo: 'docs' }, 'data-1')
    })
    expect(onDataDeleted).not.toHaveBeenCalled()
    expect(screen.queryByTestId('library-table-row-data-1')).not.toBeInTheDocument()

    forgotten()
    await waitFor(() => {
      expect(onDataDeleted).toHaveBeenCalledWith('data-1')
    })
    expect(screen.queryByTestId('library-table-row-data-1')).not.toBeInTheDocument()
  })

  /**
   * A record's remembered page would be drawn in preference to its row, so an
   * edit made in the table takes the page away and the record opens from the
   * edited row.
   */
  it('forgets the record page an edit in the table makes out of date', async () => {
    mocks.updateLibraryData.mockImplementation(async (_target: unknown, _properties: unknown, item: unknown) => item)
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    await waitFor(() => {
      expect(screen.getByText('First item')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('library-table-rename-data-1'))
    const input = screen.getByDisplayValue('First item')
    fireEvent.change(input, { target: { value: 'Renamed item' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      expect(cache.forgetDataPages).toHaveBeenCalledWith(
        expect.objectContaining({ org: 'quantum-box', repo: 'docs' }),
        'data-1'
      )
    })
    expect(mocks.updateLibraryData).toHaveBeenCalledWith(
      expect.anything(), expect.anything(),
      expect.objectContaining({ name: 'Renamed item', propertyData: [] }),
      { expectedRecordVersion: '9007199254740993', nameChanged: true },
    )
  })

  it.each(['name', 'property'])('does not rebase an open %s editor on a background refresh', async (field) => {
    const table = (recordsRevision: string) => (
      <LibraryTableView org="quantum-box" repo="docs" recordsRevision={new Map([['data-1', recordsRevision]])} onSelectData={() => undefined} />
    )
    const { rerender } = render(table('initial'))
    await screen.findByText('First item')
    if (field === 'name') fireEvent.click(screen.getByTestId('library-table-rename-data-1'))
    else fireEvent.click(screen.getByTestId('library-editable-cell-prop-title'))
    const input = screen.getByDisplayValue(field === 'name' ? 'First item' : 'Alpha')
    fireEvent.change(input, { target: { value: 'My draft' } })
    mocks.fetchLibraryRepoTableData.mockResolvedValueOnce({
      items: [{
        id: 'data-1', name: 'Changed title', recordVersion: '9007199254740994',
        propertyData: [{ propertyId: 'prop-title', value: { string: 'Beta' } }],
      }],
      properties: [{ id: 'prop-title', name: 'Title', typ: 'String' }],
      repoName: 'docs',
    })
    rerender(table('new revision'))
    await screen.findByText(field === 'name' ? 'Beta' : 'Changed title')
    fireEvent.keyDown(screen.getByDisplayValue('My draft'), { key: 'Enter' })
    expect(await screen.findByTestId('library-table-mutation-error')).toHaveTextContent('The record changed')
    expect(mocks.updateLibraryData).not.toHaveBeenCalled()
    expect(screen.getByText('Changed title')).toBeVisible()
    expect(screen.getByText('Beta')).toBeVisible()
  })

  it('keeps conflicting edits for copying and reloads the current row on discard', async () => {
    mocks.updateLibraryData.mockRejectedValueOnce(new RecordApiError('Conflict', 409))
    render(<LibraryTableView org="quantum-box" repo="docs" onSelectData={() => undefined} />)
    fireEvent.click(await screen.findByTestId('library-table-rename-data-1'))
    const input = screen.getByDisplayValue('First item')
    mocks.fetchLibraryRepoTableData.mockResolvedValueOnce({
      items: [{ id: 'data-1', name: 'Restored title', recordVersion: '9007199254740994', propertyData: [] }],
      properties: [], repoName: 'docs',
    })
    fireEvent.change(input, { target: { value: 'Older title' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    const alert = await screen.findByTestId('unsaved-row-data-1')
    expect(alert).toHaveTextContent('The record changed')
    expect(alert).toHaveTextContent('Older title')
    expect(within(alert).queryByRole('button', { name: 'Retry' })).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: 'Discard' }))
    expect(await screen.findByText('Restored title')).toBeVisible()
    expect(mocks.updateLibraryData).toHaveBeenCalledTimes(1)
  })
})
