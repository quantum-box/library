import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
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
