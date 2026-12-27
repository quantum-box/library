import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  fetchWorkloadConnections: vi.fn(),
  createWorkloadConnection: vi.fn(),
  removeWorkloadConnection: vi.fn(),
}))
vi.mock('../lib/workloadConnectionsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/workloadConnectionsApi')>(),
  ...api,
}))

import { ApiKeysApiError } from '../lib/apiKeysApi'
import type { WorkloadConnection } from '../lib/workloadConnectionsApi'
import { WorkloadConnectionsCard } from './WorkloadConnectionsCard'

const target = { orgUsername: 'acme', operatorId: 'tn_acme' }
const connection: WorkloadConnection = {
  id: 'library-wif-reader-1',
  tenantId: 'tn_acme',
  environment: 'library',
  role: 'READER',
  enabled: true,
  issuer: 'https://token.actions.githubusercontent.com',
  audience: 'tachyon-api/workload-identity',
  subject: 'repo:*',
  githubRepository: 'acme/website',
  githubBranch: 'main',
  createdAt: '2026-12-26T00:00:00Z',
}

describe('WorkloadConnectionsCard', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.fetchWorkloadConnections.mockResolvedValue([])
  })
  afterEach(cleanup)

  it('registers a GitHub repository and then shows how to connect it', async () => {
    api.createWorkloadConnection.mockResolvedValue(connection)
    render(<WorkloadConnectionsCard target={target} />)
    await screen.findByText('No keyless connections yet.')

    fireEvent.click(screen.getByRole('button', { name: 'Add a keyless connection' }))
    fireEvent.change(screen.getByLabelText('GitHub repository'), {
      target: { value: ' acme/website ' },
    })
    api.fetchWorkloadConnections.mockResolvedValue([connection])
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Create' }),
    )

    expect(await screen.findByText(/id-token: write/)).toBeTruthy()
    expect(api.createWorkloadConnection).toHaveBeenCalledWith(target, 'READER', {
      github: { repository: 'acme/website', branch: 'main' },
    })
  })

  it('keeps the form open when registering is refused', async () => {
    api.createWorkloadConnection.mockRejectedValue(
      new ApiKeysApiError('denied', 403, 'permission'),
    )
    render(<WorkloadConnectionsCard target={target} />)
    await screen.findByText('No keyless connections yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Add a keyless connection' }))
    const repository = screen.getByLabelText<HTMLInputElement>('GitHub repository')
    fireEvent.change(repository, { target: { value: 'acme/website' } })
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Create' }),
    )

    expect((await screen.findByRole('alert')).textContent).toMatch(/do not have permission/)
    expect(repository.value).toBe('acme/website')
  })

  it('removes a connection only after confirming', async () => {
    api.fetchWorkloadConnections.mockResolvedValue([connection])
    api.removeWorkloadConnection.mockResolvedValue(undefined)
    render(<WorkloadConnectionsCard target={target} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove acme/website' }))
    expect(api.removeWorkloadConnection).not.toHaveBeenCalled()
    api.fetchWorkloadConnections.mockResolvedValue([])
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }),
    )

    await waitFor(() =>
      expect(api.removeWorkloadConnection).toHaveBeenCalledWith(target, connection.id),
    )
    expect(await screen.findByText('Removed acme/website.')).toBeTruthy()
  })
})
