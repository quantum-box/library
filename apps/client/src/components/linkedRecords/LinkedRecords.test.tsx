import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { LibraryPropertyCell } from '../../lib/libraryTable/libraryPropertyCells'
import { resetLinkedRecordsReleaseForTests } from '../../lib/linkedRecords/useLinkedRecords'
import type { LibraryDataItem, RecordLink, RecordLinkDetails } from '../../lib/recordsApi'
import { MOBILE_VIEWPORT_QUERY } from '../../lib/ui/useIsMobileViewport'
import { PageProperties } from '../PageProperties'
import { LinkedRecordsPanel } from './LinkedRecordsPanel'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params, className }: { children: ReactNode; params: Record<string, string>; className?: string }) =>
    <a className={className} href={`/${params.organization}/${params.repository}/data/${params.recordId}`}>{children}</a>,
}))

const issue = (dataId: string, name: string, status: string, index: number, details: Partial<RecordLinkDetails> = {}): RecordLink => ({
  incoming: true, propertyId: 'prop_project', propertyLabel: 'project', databaseId: 'db_issues',
  repo: 'issues', repoName: 'Issues', dataId, name, recordVersion: '1',
  details: { status: { key: status, name: status, index }, parent: null, blockedBy: [], dependency: null, ...details },
})

const links = [issue('one', 'Notify once', 'in_progress', 1), issue('two', 'Friends', 'todo', 0), issue('three', 'Voice', 'done', 2)]
const fetchMock = vi.fn<typeof fetch>()
let released = true

async function choose(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'Enter' })
  fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' })
}

const page = () => render(<PageProperties repository="acme/projects" target={{ org: 'acme', repo: 'projects' }}
  item={{ id: 'bot', name: 'AIP Bot', recordVersion: '1', propertyData: [] } as unknown as LibraryDataItem}
  properties={[]} attachments={[]} confirmed compact={false}
  onSave={vi.fn()} onAttach={vi.fn()} onPreview={vi.fn()} />)

beforeEach(() => {
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  resetLinkedRecordsReleaseForTests()
  released = true
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = String(input)
    if (url.endsWith('/features')) return Response.json({ linkedRecords: released })
    if (url.includes('/relations')) return Response.json({ recordVersion: '1', items: links, nextCursor: null })
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return () => { HTMLElement.prototype.scrollIntoView = scroll }
})

afterEach(() => vi.unstubAllGlobals())

describe('linked records on a page', () => {
  it('uses the stored target when metadata is missing and resolves each distinct link independently', async () => {
    const loadSelected = vi.fn(async (_db: string, [id]: readonly string[]) => {
      if (id === 'hidden') throw new Error('No access')
      return [{ id, name: 'Design', repository: 'acme/projects' }]
    })
    render(<LibraryPropertyCell property={{ id: 'project', name: 'Project', typ: 'Relation' }}
      item={{ id: 'task', name: 'Prepare the assets', propertyData: [
        { propertyId: 'project', value: { databaseId: 'db_projects', dataIds: ['hidden', 'design', 'design'] } },
      ] }}
      relationLoader={{ loadSelected, loadPage: vi.fn() }} />)

    expect(await screen.findByRole('link')).toHaveAttribute('href', '/acme/projects/data/design')
    expect(screen.getByText('Relation target unavailable')).toBeVisible()
    expect(screen.queryByText('hidden')).toBeNull()
    expect(loadSelected).toHaveBeenCalledWith('db_projects', ['design'])
    expect(loadSelected).toHaveBeenCalledTimes(2)
  })

  it('links the current outgoing selection in order, keeping deleted targets and backlinks separate', async () => {
    const outgoing = links.map((link) => ({ ...link, incoming: false }))
    const removed = { ...outgoing[0], dataId: 'removed', name: null }
    fetchMock.mockImplementation(async (input) => String(input).endsWith('/features')
      ? Response.json({ linkedRecords: true })
      : Response.json({ recordVersion: '1', items: [...outgoing, removed, { ...links[0], name: 'Backlink' }], nextCursor: null }))
    render(<PageProperties repository="acme/projects" target={{ org: 'acme', repo: 'projects' }}
      item={{ id: 'bot', name: 'AIP Bot', recordVersion: '1', propertyData: [
        { propertyId: 'prop_project', value: { dataIds: ['two', 'one', 'removed'] } },
      ] }}
      properties={[{ id: 'prop_project', name: 'Tasks', typ: 'Relation', meta: { databaseId: 'db_issues' } }]}
      attachments={[]} confirmed={false} compact={false} onSave={vi.fn()} onAttach={vi.fn()} onPreview={vi.fn()} />)

    expect(await screen.findByRole('link', { name: /Friends/ })).toHaveAttribute('href', '/acme/issues/data/two')
    const [first, second] = screen.getAllByRole('link')
    expect(first).toHaveTextContent('Friends')
    expect(second).toHaveTextContent('Notify once')
    expect(second).toHaveAttribute('href', '/acme/issues/data/one')
    expect(within(screen.getByTestId('linked-record-row')).getByRole('link')).toHaveTextContent('Backlink')
    expect(screen.getByRole('button', { name: 'Edit Tasks' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /Open as table/ }))
    const panel = within(await screen.findByTestId('linked-records-panel'))
    expect(panel.getByRole('heading', { name: 'Tasks · 3' })).toBeVisible()
    expect(panel.getByText('Relation target unavailable')).toBeVisible()
    expect(panel.getAllByRole('link')).toHaveLength(2)
    expect(panel.queryByText('Voice')).toBeNull()
  })

  it('names two records and opens the rest as a table', async () => {
    page()
    const row = await screen.findByTestId('linked-record-row')
    expect(within(row).getByRole('link', { name: /Notify once/ })).toHaveAttribute('href', '/acme/issues/data/one')
    expect(within(row).queryByText('Voice')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: /1 more · Open as table/ }))

    const panel = await screen.findByTestId('linked-records-panel')
    expect(within(panel).getByRole('table')).toBeVisible()
    const names = () => within(panel).getAllByRole('link').map((link) => link.textContent)
    expect(names()).toEqual(['Friends', 'Notify once', 'Voice'])
    await choose('Status', 'done')
    expect(names()).toEqual(['Voice'])
    await choose('Status', 'All statuses')
    expect(names()).toEqual(['Friends', 'Notify once', 'Voice'])
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/relations?details=true'))).toBe(true)
  })

  it('keeps the first selected record and the remaining count in a collapsed page', async () => {
    const outgoing = links.map((link) => ({ ...link, incoming: false }))
    fetchMock.mockImplementation(async (input) => String(input).endsWith('/features')
      ? Response.json({ linkedRecords: true })
      : Response.json({ recordVersion: '1', items: outgoing, nextCursor: null }))
    render(<PageProperties repository="acme/summary" target={{ org: 'acme', repo: 'summary' }}
      item={{ id: 'bot', name: 'AIP Bot', recordVersion: '1', propertyData: [
        { propertyId: 'prop_project', value: { dataIds: ['two', 'three', 'one'] } },
      ] }}
      properties={[
        { id: 'prop_project', name: 'Tasks', typ: 'Relation', meta: { databaseId: 'db_issues' } },
        { id: 'empty', name: 'Other tasks', typ: 'Relation', meta: { databaseId: 'db_issues' } },
      ]}
      attachments={[]} confirmed compact onSave={vi.fn()} onAttach={vi.fn()} onPreview={vi.fn()} />)

    const summary = within(screen.getByTestId('data-page-summary'))
    expect(await summary.findByRole('link', { name: 'Friends' })).toHaveAttribute('href', '/acme/issues/data/two')
    expect(summary.getAllByRole('link')).toHaveLength(1)
    expect(summary.queryByText('Other tasks')).toBeNull()
    const more = summary.getByRole('button', { name: '2 more' })
    expect(more).toHaveTextContent('+2')
    fireEvent.click(more)
    const panel = within(await screen.findByTestId('linked-records-panel'))
    expect(panel.getByRole('link', { name: /Voice/ })).toHaveAttribute('href', '/acme/issues/data/three')
    expect(panel.getAllByRole('link')).toHaveLength(3)
  })

  it('shows a phone list with expandable dependencies and the same grouping and filters', async () => {
    const matchMedia = window.matchMedia
    vi.stubGlobal('matchMedia', (query: string) => ({ ...matchMedia(query), matches: query === MOBILE_VIEWPORT_QUERY }))
    const grouped = issue('four', 'Review the draft', 'todo', 0, {
      parent: { dataId: 'parent', name: 'Launch' },
      blockedBy: [{ dataId: 'a', name: 'Collect feedback' }, { dataId: 'b', name: 'Check copy' }],
    })
    render(<LinkedRecordsPanel org="acme" title="Issues" recordName="AIP Bot"
      links={[...links, grouped]} truncated={false} onClose={vi.fn()} />)

    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByRole('heading', { name: 'Issues · 4' })).toHaveFocus()
    expect(panel.queryByRole('table')).toBeNull()
    expect(panel.getByRole('heading', { name: 'Launch' })).toBeVisible()
    expect(panel.getByRole('heading', { name: 'No parent' })).toBeVisible()
    expect(panel.getByRole('link', { name: 'Review the draft' })).toHaveAttribute('href', '/acme/issues/data/four')
    expect(panel.queryByText('—')).toBeNull()
    const toggle = panel.getByRole('button', { name: 'Dependencies (2)' })
    expect(panel.queryByText('Collect feedback')).toBeNull()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(panel.getByText('Collect feedback')).toBeVisible()
    expect(panel.getByText('Check copy')).toBeVisible()
    fireEvent.click(toggle)
    expect(panel.queryByText('Check copy')).toBeNull()

    fireEvent.click(panel.getByRole('checkbox', { name: 'Group by parent' }))
    expect(panel.queryByRole('heading', { name: 'Launch' })).toBeNull()
    await choose('Sort', 'Name')
    expect(panel.getAllByRole('link').map((link) => link.textContent))
      .toEqual(['Friends', 'Notify once', 'Review the draft', 'Voice'])
    await choose('Status', 'done')
    expect(panel.getByRole('link')).toHaveTextContent('Voice')
    expect(panel.queryByRole('button', { name: /Dependencies/ })).toBeNull()
  })

  it('reads no links while the feature is off', async () => {
    released = false
    page()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await Promise.resolve()
    expect(screen.queryByTestId('linked-record-row')).toBeNull()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/relations'))).toBe(false)
  })
})
