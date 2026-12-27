import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The screen links back to the repository, and a real Link needs a router.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#repository">{children}</a>,
}))

const apiMocks = vi.hoisted(() => ({
  fetchRepositorySettings: vi.fn(),
  updateRepositorySettings: vi.fn(),
}))

const externalSyncMocks = vi.hoisted(() => ({
  decideInboundChange: vi.fn(),
  fetchExternalSyncOverview: vi.fn(),
  retryOutboundDelivery: vi.fn(),
  setExternalSyncBindingStatus: vi.fn(),
}))

const recordsMocks = vi.hoisted(() => ({
  fetchLibraryRepositories: vi.fn(),
}))

vi.mock('../lib/repositorySettingsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/repositorySettingsApi')>(),
  ...apiMocks,
}))

vi.mock('../lib/externalSyncApi', () => externalSyncMocks)

vi.mock('../lib/recordsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/recordsApi')>(),
  ...recordsMocks,
}))

import { RepositorySettingsApiError } from '../lib/repositorySettingsApi'
import { RepositorySettingsView } from './RepositorySettingsView'

const settings = {
  repository: {
    id: 'repo-1',
    name: 'Library',
    username: 'library',
    description: 'Knowledge workspace',
    isPublic: false,
    publicDocsNavigationPropertyId: null,
  },
  properties: [
    {
      id: 'property-summary',
      name: 'Summary',
      typ: 'STRING' as const,
      meta: null,
    },
    {
      id: 'property-extension',
      name: 'ext_github',
      typ: 'STRING' as const,
      meta: null,
    },
    {
      id: 'property-html',
      name: 'Legacy body',
      typ: 'HTML' as const,
      meta: null,
    },
  ],
  policies: [{ userId: 'user-1', role: 'owner' }],
}

const deleteRepository = vi.fn<() => Promise<void>>()

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function renderView() {
  return render(
    <RepositorySettingsView
      organization="quantum-box"
      repository="library"
      operatorId="operator-1"
      onDeleteRepository={deleteRepository}
    />,
  )
}

describe('RepositorySettingsView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    HTMLElement.prototype.scrollIntoView = vi.fn()
    apiMocks.fetchRepositorySettings.mockResolvedValue(settings)
    apiMocks.updateRepositorySettings.mockImplementation(async (_target, update) => ({
      ...settings.repository,
      ...update,
    }))
    externalSyncMocks.fetchExternalSyncOverview.mockResolvedValue({
      bindings: [],
      changes: [],
      deliveries: [],
    })
    recordsMocks.fetchLibraryRepositories.mockResolvedValue([
      {
        id: 'rp_people',
        databases: ['db_people'],
        username: 'people',
        name: 'People',
        orgUsername: 'quantum-box',
      },
      {
        id: 'rp_other_tenant',
        databases: ['db_other_tenant'],
        username: 'private-people',
        name: 'Private people',
        orgUsername: 'other-tenant',
      },
    ])
    deleteRepository.mockResolvedValue(undefined)
  })

  it('names the operator that owns the repository', async () => {
    renderView()
    expect(await screen.findByTestId('repository-operator')).toHaveTextContent('Operator operator-1')
  })

  it('shows an explicit loading state before rendering repository metadata', async () => {
    let resolveSettings: ((value: typeof settings) => void) | undefined
    apiMocks.fetchRepositorySettings.mockImplementation(() => new Promise((resolve) => {
      resolveSettings = resolve
    }))

    renderView()
    expect(screen.getByTestId('repository-settings-loading')).toHaveTextContent(
      'Loading quantum-box/library settings',
    )
    // The read only takes over the body: the section strip stays on screen so
    // another tab is one click away while Settings is still loading.
    expect(screen.getByTestId('repository-tabs')).toBeInTheDocument()

    resolveSettings?.(settings)
    expect(await screen.findByTestId('repository-settings-body')).toBeInTheDocument()
    expect(screen.getByText('Knowledge workspace')).toBeInTheDocument()
  })

  it('points to the Properties tab instead of editing Properties', async () => {
    renderView()
    await screen.findByTestId('repository-settings-body')

    expect(screen.getByRole('link', { name: '3 Properties' })).toBeInTheDocument()
    expect(screen.queryByTestId('repository-property-list')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add Property' })).not.toBeInTheDocument()
  })

  it('reviews inbound changes and exposes outbound delivery recovery', async () => {
    externalSyncMocks.fetchExternalSyncOverview.mockResolvedValue({
      bindings: [{
        id: 'esb_1', repositoryId: 'repo-1', provider: 'GITHUB', connectionId: 'con_1',
        externalScope: JSON.stringify({ repository: 'quantum-box/library', ref: 'main', path_pattern: 'docs/**/*.md' }),
        objectType: 'markdown_document', inboundPolicy: 'review', outboundPolicy: 'review',
        deletePolicy: 'review_tombstone', status: 'ACTIVE', updatedAt: '2026-09-11T00:00:00Z',
      }],
      changes: [{
        id: 'ics_1', bindingId: 'esb_1', dataId: 'data_1', externalObjectId: 'docs/guide.md',
        externalRevision: 'abcdef123456', baseExternalRevision: 'previous', changeType: 'upsert',
        status: 'pending', createdAt: '2026-09-11T00:00:00Z',
      }],
      deliveries: [{
        id: 'odl_1', bindingId: 'esb_1', dataId: 'data_1', externalObjectId: 'docs/guide.md',
        libraryRevision: 'evt_1', status: 'conflict', attemptCount: 2,
        nextAttemptAt: '2026-09-11T00:05:00Z', lastErrorCategory: 'revision_conflict',
        updatedAt: '2026-09-11T00:00:00Z',
      }],
    })
    externalSyncMocks.decideInboundChange.mockResolvedValue({ id: 'ics_1' })
    externalSyncMocks.retryOutboundDelivery.mockResolvedValue({ id: 'odl_1' })
    renderView()

    const section = await screen.findByTestId('external-sync-section')
    expect(await within(section).findByText('quantum-box/library')).toBeInTheDocument()
    expect(section).toHaveTextContent('docs/guide.md')

    fireEvent.click(within(section).getByRole('button', { name: 'Accept' }))
    await waitFor(() => expect(externalSyncMocks.decideInboundChange).toHaveBeenCalledWith(
      { repositoryId: 'repo-1', operatorId: 'operator-1' }, 'ics_1', true,
    ))
    fireEvent.click(within(section).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(externalSyncMocks.retryOutboundDelivery).toHaveBeenCalledWith(
      { repositoryId: 'repo-1', operatorId: 'operator-1' }, 'odl_1',
    ))
  })

  it('shows permission failure distinctly and retries the same GraphQL settings read', async () => {
    apiMocks.fetchRepositorySettings
      .mockRejectedValueOnce(new RepositorySettingsApiError(
        'You do not have permission to manage this repository.',
        403,
        'permission',
      ))
      .mockResolvedValueOnce(settings)

    renderView()
    expect(await screen.findByRole('heading', { name: 'Permission required' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByTestId('repository-settings-body')).toBeInTheDocument()
    expect(apiMocks.fetchRepositorySettings).toHaveBeenCalledTimes(2)
  })

  it('updates description and visibility with one explicit save action', async () => {
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: ' Public knowledge workspace ' },
    })
    fireEvent.click(screen.getByRole('radio', { name: /Public/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(apiMocks.updateRepositorySettings).toHaveBeenCalledWith(
      {
        orgUsername: 'quantum-box',
        repoUsername: 'library',
        operatorId: 'operator-1',
      },
      {
        description: 'Public knowledge workspace',
        isPublic: true,
      },
    ))
    expect(await screen.findByText('Repository settings saved.')).toBeInTheDocument()
  })

  it('blocks description removal because the current backend cannot represent it', async () => {
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'current API cannot remove an existing description',
    )
    expect(apiMocks.updateRepositorySettings).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save changes' })).not.toBeDisabled()
  })

  it('saves and clears the public sidebar property using supported repository fields', async () => {
    apiMocks.fetchRepositorySettings.mockResolvedValue({
      ...settings,
      properties: [
        ...settings.properties,
        { id: 'category', name: 'Category', typ: 'SELECT' },
        { id: 'topics', name: 'Topics', typ: 'MULTI_SELECT' },
        { id: 'parent', name: 'Parent', typ: 'PARENT' },
        { id: 'relation', name: 'Related', typ: 'RELATION' },
      ],
    })
    renderView()
    const picker = await screen.findByRole('combobox', { name: 'Sidebar property' })
    expect(within(picker).getAllByRole('option').map((option) => option.getAttribute('value')))
      .toEqual(['', 'category', 'topics', 'parent'])

    fireEvent.change(picker, { target: { value: 'category' } })
    const save = screen.getByRole('button', { name: 'Save changes' })
    fireEvent.click(save)
    await waitFor(() => expect(save).toBeDisabled())
    expect(picker).toHaveValue('category')
    expect(apiMocks.updateRepositorySettings.mock.lastCall?.[1])
      .toMatchObject({ publicDocsNavigationPropertyId: 'category' })

    fireEvent.change(picker, { target: { value: '' } })
    fireEvent.click(save)
    await waitFor(() => expect(apiMocks.updateRepositorySettings.mock.lastCall?.[1])
      .toMatchObject({ publicDocsNavigationPropertyId: null }))
  })

  it('switches write controls to read-only after a permission failure', async () => {
    apiMocks.updateRepositorySettings.mockRejectedValueOnce(new RepositorySettingsApiError(
      'You do not have permission to manage this repository.',
      403,
      'permission',
    ))
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Changed' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByTestId('repository-settings-permission-error')).toHaveTextContent(
      'Changes are read-only',
    )
    expect(screen.getByLabelText('Description')).toBeDisabled()
  })

  it('requires the exact repository path before deleting', async () => {
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.click(screen.getByRole('button', { name: 'Delete repository' }))
    const dialog = screen.getByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Delete repository' })
    const input = within(dialog).getByLabelText('Type quantum-box/library to confirm')

    expect(confirm).toBeDisabled()
    fireEvent.change(input, { target: { value: 'quantum-box/Library' } })
    expect(confirm).toBeDisabled()
    fireEvent.change(input, { target: { value: 'quantum-box/library' } })
    expect(confirm).toBeEnabled()
    fireEvent.click(confirm)

    await waitFor(() => expect(deleteRepository).toHaveBeenCalledTimes(1))
  })

  it('does not allow deletion while a metadata save is in flight', async () => {
    const update = deferred<typeof settings.repository>()
    apiMocks.updateRepositorySettings.mockReturnValueOnce(update.promise)
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Saving description' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(apiMocks.updateRepositorySettings).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Delete repository' })).toBeDisabled()

    update.resolve({ ...settings.repository, description: 'Saving description' })
    await update.promise
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Delete repository' })).toBeEnabled()
    })
  })

  it('keeps the confirmation open and reports a repository deletion failure', async () => {
    deleteRepository.mockRejectedValueOnce(new RepositorySettingsApiError(
      'You do not have permission to delete this repository.',
      403,
      'permission',
    ))
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.click(screen.getByRole('button', { name: 'Delete repository' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Type quantum-box/library to confirm'), {
      target: { value: 'quantum-box/library' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete repository' }))

    expect(await screen.findByTestId('delete-repository-error')).toHaveTextContent(
      'You do not have permission to delete this repository.',
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('repository-settings-permission-error')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Description')).toBeEnabled()
  })
})
