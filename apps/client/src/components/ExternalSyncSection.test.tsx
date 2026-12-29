import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalSyncOverview, InboundChangeSet, OutboundDelivery } from '../lib/externalSyncApi'

const mocks = vi.hoisted(() => ({
  fetchExternalSyncOverview: vi.fn(),
  decideInboundChange: vi.fn(),
  retryOutboundDelivery: vi.fn(),
  scanGitHubBinding: vi.fn(),
  setExternalSyncBindingStatus: vi.fn(),
}))
vi.mock('../lib/externalSyncApi', () => mocks)
import { ExternalSyncSection } from './ExternalSyncSection'

const NOTICE = /Accepting replaces it with the GitHub version/

const REJECT_NOTICE = /Rejecting keeps the Library version/

const change = {
  id: 'ics_1', bindingId: 'esb_1', dataId: 'data_1', externalObjectId: 'docs/incoming.md',
  externalRevision: '8b680a54ffff', changeType: 'upsert', status: 'pending', createdAt: '2026-12-27T14:36:50Z',
} as InboundChangeSet
const delivery = {
  id: 'odl_1', bindingId: 'esb_1', dataId: 'data_1', externalObjectId: 'docs/outgoing.md', libraryRevision: '4',
  status: 'conflict', attemptCount: 1, nextAttemptAt: '2026-12-27T14:38:00Z', updatedAt: '2026-12-27T14:38:00Z',
} as OutboundDelivery

function overview(changes: InboundChangeSet[], deliveries: OutboundDelivery[]): ExternalSyncOverview {
  return {
    bindings: [{
      id: 'esb_1', repositoryId: 'rp_1', provider: 'GITHUB', connectionId: 'con_1', externalScope: '{}',
      objectType: 'markdown_document', inboundPolicy: 'review', outboundPolicy: 'review', deletePolicy: 'tombstone',
      status: 'ACTIVE', updatedAt: '2026-12-27T14:00:00Z',
    }],
    changes,
    deliveries,
  }
}

async function show(value: ExternalSyncOverview) {
  mocks.fetchExternalSyncOverview.mockResolvedValue(value)
  render(<ExternalSyncSection repositoryId="rp_1" operatorId="tn_1" readOnly={false} />)
  await screen.findByRole('button', { name: 'Pause' })
}

describe('ExternalSyncSection', () => {
  beforeEach(() => vi.clearAllMocks())

  it('says that accepting replaces an unsent Library edit of the same record', async () => {
    await show(overview([change], [delivery]))
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
  })

  it.each([
    ['the edit belongs to another record', change, { ...delivery, dataId: 'data_2' }],
    ['the edit was delivered', change, { ...delivery, status: 'delivered' }],
    ['the change is a deletion, which keeps the record', { ...change, changeType: 'tombstone' }, delivery],
  ])('shows no such notice when %s', async (_reason, incoming, outgoing) => {
    await show(overview([incoming], [outgoing]))
    expect(screen.getByText('docs/incoming.md')).toBeInTheDocument()
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
  })

  it('says that rejecting keeps the Library version', async () => {
    await show(overview([change], []))
    expect(screen.getByText(REJECT_NOTICE)).toBeInTheDocument()
  })

  it.each([
    ['the file has no Library record', { ...change, dataId: null }, 'review'],
    ['the change is a deletion', { ...change, changeType: 'tombstone' }, 'review'],
    ['nothing is sent to GitHub', change, 'disabled'],
  ])('shows no rejection notice when %s', async (_reason, incoming, outboundPolicy) => {
    const value = overview([incoming], [])
    await show({ ...value, bindings: value.bindings.map((binding) => ({ ...binding, outboundPolicy })) })
    expect(screen.getByText('docs/incoming.md')).toBeInTheDocument()
    expect(screen.queryByText(REJECT_NOTICE)).not.toBeInTheDocument()
  })

  it('drops the conflict and its retry once accepting has superseded it', async () => {
    await show(overview([change], [delivery]))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    mocks.decideInboundChange.mockResolvedValue({ ...change, status: 'accepted' })
    mocks.fetchExternalSyncOverview.mockResolvedValue(overview([], [{ ...delivery, status: 'superseded' }]))
    const section = within(screen.getByTestId('external-sync-section'))
    fireEvent.click(section.getByRole('button', { name: 'Accept' }))
    await waitFor(() => expect(screen.queryByText('docs/outgoing.md')).not.toBeInTheDocument())
    expect(mocks.decideInboundChange).toHaveBeenCalledWith({ repositoryId: 'rp_1', operatorId: 'tn_1' }, 'ics_1', true)
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })
})
