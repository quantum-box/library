import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { RecordContextDialog, StoredValue } from './RecordContextDialog'
import type { RecordLink, RecordVersionDetail } from '../lib/recordsApi'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params }: { children: ReactNode; params: Record<string, string> }) =>
    <a href={`/${params.organization}/${params.repository}/data/${params.recordId}`}>{children}</a>,
}))

const target = { org: 'acme', repo: 'docs', operatorId: 'tenant' }
it('localizes stored dates and exact decimal values without losing the original', () => {
  const instant = '2026-12-12T04:00:00Z'
  render(<>
    <StoredValue type="decimal" value="9007199254740993.50" names={{}} />
    <StoredValue type="quantity" value={{ value: '1234.50', unit: 'g' }} names={{}} />
    <StoredValue type="date" value={instant} names={{}} />
  </>)
  expect(screen.getByTitle('9007199254740993.50')).toHaveTextContent('9,007,199,254,740,993.50')
  expect(screen.getByTitle('1234.50')).toHaveTextContent('1,234.50 g')
  expect(screen.getByTitle(instant)).not.toHaveTextContent(instant)
})
const current = { recordVersion: '9007199254740993', name: 'Now', updatedAt: '2026-12-12T04:00:00Z' }
const version = { ...current, name: 'Earlier', recordVersion: '9007199254740992' }
const oldValue = '<img src="https://example.invalid/tracker">'
const detail: RecordVersionDetail = {
  current, version, compatible: true,
  relationNames: { people: { person: 'Mina' }, other: { deleted: 'Wrong repository' } },
  properties: [
    { propertyId: 'link', key: 'owner', label: 'Owner', typeKey: 'relation', changed: true,
      value: { database_id: 'people', data_ids: ['person', 'deleted'] }, currentValue: null },
    { propertyId: 'a', key: 'body', label: 'Content', typeKey: 'html', value: oldValue, currentValue: 'New body', changed: true },
    { propertyId: 'b', key: 'flag', label: 'Verified', typeKey: 'boolean', value: false, currentValue: false, changed: false },
  ],
}
const fetchMock = vi.fn<typeof fetch>()
const restored = vi.fn()
const props = {
  dataId: 'record/a', target, name: current.name, properties: [], restoreBlocked: false,
  onClose: vi.fn(), onRestored: restored,
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function openHistory(compatible = true, blocked = false) {
  fetchMock.mockResolvedValueOnce(Response.json({ current, items: [version], nextBefore: null }))
    .mockResolvedValueOnce(Response.json({ ...detail, compatible }))
  render(<RecordContextDialog {...props} panel="history" restoreBlocked={blocked} />)
  const row = await screen.findByRole('button', { name: /Earlier/ })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][0]).toMatch(/\/acme\/docs\/data\/record%2Fa\/versions$/)
  fireEvent.click(row)
  await screen.findByText('New body')
}

describe('RecordContextDialog', () => {
  it('resolves links across repositories and pages without navigating to a missing target', async () => {
    const link: RecordLink = {
      incoming: true, propertyId: 'p', propertyLabel: 'Owner', databaseId: 'd',
      repo: 'people', repoName: 'People', dataId: 'person', name: 'Mina', recordVersion: '3',
    }
    fetchMock.mockResolvedValueOnce(Response.json({ recordVersion: '2', items: [link], nextCursor: 'cursor&2' }))
      .mockResolvedValueOnce(Response.json({
        recordVersion: '2', nextCursor: null,
        items: [{ ...link, incoming: false, name: null, recordVersion: null }],
      }))
    render(<RecordContextDialog {...props} panel="relations" />)
    expect(await screen.findByRole('link', { name: /Mina/ })).toHaveAttribute('href', '/acme/people/data/person')
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText(/Relation target unavailable/)
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(fetchMock.mock.calls[1][0]).toMatch(/relations\?cursor=cursor%262$/)
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ 'x-operator-id': 'tenant' })
  })

  it('displays escaped values and sends the exact compared version only after confirmation', async () => {
    await openHistory()
    expect(screen.getByText(oldValue)).toBeVisible()
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText('Verified')).not.toBeVisible()
    fireEvent.click(screen.getByText('Unchanged properties'))
    expect(screen.getByText('Verified')).toBeVisible()
    expect(screen.getByText('No')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Restore as new version' }))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    fetchMock.mockResolvedValueOnce(Response.json({ ...version, recordVersion: '9007199254740994' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(restored).toHaveBeenCalledWith(expect.objectContaining({ recordVersion: '9007199254740994' })))
    const [path, init] = fetchMock.mock.calls[2]
    expect(path).toMatch(/versions\/9007199254740992\/restore$/)
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ expectedRecordVersion: current.recordVersion })
  })

  it('shows each readable target by name without resolving IDs against a different database', async () => {
    await openHistory(false)
    expect(screen.getByText('Mina')).toBeVisible()
    expect(screen.getByText('person')).toBeVisible()
    expect(screen.getByText('deleted')).toBeVisible()
    expect(screen.getByText('Relation target unavailable')).toBeVisible()
    expect(screen.queryByText('Wrong repository')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('requires a fresh comparison and a new confirmation after a conflict', async () => {
    await openHistory()
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ...detail, current: { ...current, name: 'Third edit', recordVersion: '9007199254740994' } }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore as new version' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The record changed')
    expect(restored).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('Third edit')
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  })

  it.each([[false, false], [true, true]])('blocks an incompatible or unsaved restore', async (compatible, blocked) => {
    await openHistory(compatible, blocked)
    expect(screen.queryByRole('button', { name: 'Restore as new version' })).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(blocked ? 'Finish saving' : 'can only be viewed')
  })

  it('does not display an error payload or fetch any snapshots when history access is denied', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'private server detail' }, { status: 403 }))
    render(<RecordContextDialog {...props} panel="history" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/permission/)
    expect(screen.queryByText('private server detail')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
