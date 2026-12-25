import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { resetLinkedRecordsReleaseForTests } from '../../lib/linkedRecords/useLinkedRecords'
import type { LibraryDataItem, RecordLink } from '../../lib/recordsApi'
import { PageProperties } from '../PageProperties'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params, className }: { children: ReactNode; params: Record<string, string>; className?: string }) =>
    <a className={className} href={`/${params.organization}/${params.repository}/data/${params.recordId}`}>{children}</a>,
}))

const issue = (dataId: string, name: string, status: string, index: number): RecordLink => ({
  incoming: true, propertyId: 'prop_project', propertyLabel: 'project', databaseId: 'db_issues',
  repo: 'issues', repoName: 'Issues', dataId, name, recordVersion: '1',
  details: { status: { key: status, name: status, index }, parent: null, blockedBy: [], dependency: null },
})

const links = [issue('one', 'Notify once', 'in_progress', 1), issue('two', 'Friends', 'todo', 0), issue('three', 'Voice', 'done', 2)]
const fetchMock = vi.fn<typeof fetch>()
let released = true

const page = () => render(<PageProperties repository="acme/projects" target={{ org: 'acme', repo: 'projects' }}
  item={{ id: 'bot', name: 'AIP Bot', recordVersion: '1', propertyData: [] } as unknown as LibraryDataItem}
  properties={[]} attachments={[]} confirmed compact={false}
  onSave={vi.fn()} onAttach={vi.fn()} onPreview={vi.fn()} />)

beforeEach(() => {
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
    const names = () => within(panel).getAllByRole('link').map((link) => link.textContent)
    expect(names()).toEqual(['Friends', 'Notify once', 'Voice'])
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Status' }), { target: { value: 'done' } })
    expect(names()).toEqual(['Voice'])
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/relations?details=true'))).toBe(true)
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
