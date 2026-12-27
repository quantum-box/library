import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The screen links back to the repository, and a real Link needs a router.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#repository">{children}</a>,
}))

const apiMocks = vi.hoisted(() => ({
  createRepositoryProperty: vi.fn(),
  deleteRepositoryProperty: vi.fn(),
  fetchRepositorySettings: vi.fn(),
  updateRepositoryProperty: vi.fn(),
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
import { availablePropertyTypeChoices } from '../lib/repositoryPropertyTypes'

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
    apiMocks.createRepositoryProperty.mockResolvedValue({
      id: 'property-status',
      name: 'status',
      displayName: 'Status',
      typ: 'STRING',
      meta: null,
    })
    apiMocks.updateRepositoryProperty.mockResolvedValue({
      id: 'property-summary',
      name: 'Summary',
      displayName: 'Abstract',
      typ: 'STRING',
      meta: null,
    })
    apiMocks.deleteRepositoryProperty.mockResolvedValue(undefined)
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

  it('shows an explicit loading state before rendering repository metadata and schema', async () => {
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
    expect(screen.getByTestId('repository-property-list')).toHaveTextContent('Summary')
    expect(screen.getByTestId('repository-property-list')).toHaveTextContent('ext_github')
    // HTML graduated from Beta: an Html Property edits and deletes like any
    // other now that the artifact preview exists.
    expect(screen.queryByText('Beta · read-only')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Legacy body' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Delete Legacy body' })).toBeEnabled()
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

  it('searches the schema ledger and distinguishes no matches from an empty repository', async () => {
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.change(screen.getByLabelText('Search Properties'), {
      target: { value: 'not-a-property' },
    })
    expect(screen.getByTestId('repository-property-search-empty')).toHaveTextContent(
      'No matching Properties',
    )
    expect(screen.queryByText('No Property definitions')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByTestId('repository-property-list')).toHaveTextContent('Summary')
  })

  it('preserves Select option IDs while renaming labels and adding options', async () => {
    apiMocks.fetchRepositorySettings.mockResolvedValueOnce({
      ...settings,
      properties: [
        ...settings.properties,
        {
          id: 'property-status',
          name: 'Status',
          typ: 'SELECT' as const,
          meta: {
            options: [{ id: 'option-todo', key: 'todo', name: 'Todo' }],
          },
        },
        {
          id: 'property-labels',
          name: 'Labels',
          typ: 'MULTI_SELECT' as const,
          meta: {
            options: [{ id: 'option-bug', key: 'bug', name: 'Bug' }],
          },
        },
      ],
    })
    apiMocks.updateRepositoryProperty.mockResolvedValueOnce({
      id: 'property-status',
      name: 'Status',
      displayName: 'Status',
      typ: 'SELECT',
      meta: {
        options: [
          { id: 'option-todo', key: 'todo', name: 'To do' },
          { id: 'option-done', key: 'done', name: 'Done' },
        ],
      },
    })
    renderView()

    await screen.findByTestId('repository-settings-body')

    const edit = screen.getByRole('button', { name: 'Edit Status' })
    const editMultiSelect = screen.getByRole('button', { name: 'Edit Labels' })
    expect(edit).toBeEnabled()
    expect(editMultiSelect).toBeEnabled()

    fireEvent.click(edit)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Label of option 1'), {
      target: { value: 'To do' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add option' }))
    // The identifier follows the label until someone types one, so the new
    // option only needs its label.
    fireEvent.change(within(dialog).getByLabelText('Label of option 2'), {
      target: { value: 'Done' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Property' }))
    await waitFor(() => expect(apiMocks.updateRepositoryProperty).toHaveBeenCalledWith(
      expect.objectContaining({ orgUsername: 'quantum-box', repoUsername: 'library' }),
      'property-status',
      {
        name: 'Status',
        displayName: 'Status',
        type: 'SELECT',
        options: [
          { id: 'option-todo', identifier: 'todo', label: 'To do' },
          { identifier: 'done', label: 'Done' },
        ],
      },
    ))
  })

  it('locks the identifier and the remove button of an existing Select option', async () => {
    apiMocks.fetchRepositorySettings.mockResolvedValueOnce({
      ...settings,
      properties: [
        ...settings.properties,
        {
          id: 'property-status',
          name: 'Status',
          typ: 'SELECT' as const,
          meta: {
            options: [{ id: 'option-todo', key: 'todo', name: 'Todo' }],
          },
        },
      ],
    })
    renderView()

    await screen.findByTestId('repository-settings-body')
    fireEvent.click(screen.getByRole('button', { name: 'Edit Status' }))
    const dialog = screen.getByRole('dialog')

    // Records already reference the identifier, so the editor makes the
    // unsafe edits unreachable instead of rejecting them on save.
    expect(within(dialog).getByLabelText('Identifier of option 1')).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Remove option 1' })).toBeDisabled()
    expect(within(dialog).getByLabelText('Label of option 1')).toBeEnabled()
    expect(apiMocks.updateRepositoryProperty).not.toHaveBeenCalled()
  })

  it('offers Rich text but not Markdown when creating a Property', () => {
    // Markdown loses a blank line on every save, so a new Property should
    // not be able to choose it.
    const values = availablePropertyTypeChoices(undefined).map((choice) => choice.value)

    expect(values).toContain('RICH_TEXT')
    expect(values).not.toContain('MARKDOWN')
  })

  it('offers Boolean when creating a Property', () => {
    expect(availablePropertyTypeChoices(undefined).map((choice) => choice.value)).toContain(
      'BOOLEAN',
    )
  })

  it('creates a Relation by choosing a repository instead of entering a database id', async () => {
    apiMocks.createRepositoryProperty.mockResolvedValueOnce({
      id: 'property-related',
      name: 'related_people',
      displayName: 'Related people',
      typ: 'RELATION',
      meta: { databaseId: 'db_people' },
    })
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.click(screen.getByRole('button', { name: 'Add Property' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Property key'), {
      target: { value: 'related_people' },
    })
    fireEvent.change(within(dialog).getByLabelText('Display name'), {
      target: { value: 'Related people' },
    })
    fireEvent.click(within(dialog).getByRole('combobox', { name: 'Type' }))
    fireEvent.click(screen.getByRole('option', { name: 'Relation' }))

    await waitFor(() => expect(recordsMocks.fetchLibraryRepositories).toHaveBeenCalled())
    fireEvent.click(within(dialog).getByRole('combobox', { name: 'Related repository' }))
    expect(screen.queryByRole('option', { name: /other-tenant \/ Private people/ }))
      .not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /quantum-box \/ People/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add Property' }))

    await waitFor(() => expect(apiMocks.createRepositoryProperty).toHaveBeenCalledWith(
      expect.objectContaining({ orgUsername: 'quantum-box', repoUsername: 'library' }),
      {
        name: 'related_people',
        displayName: 'Related people',
        type: 'RELATION',
        relationDatabaseId: 'db_people',
      },
    ))
  })

  it('keeps Markdown selectable on a Property that already uses it', () => {
    // Hiding it outright would strand existing Markdown Properties: the
    // type dropdown is the only way to move one to Rich text.
    const values = availablePropertyTypeChoices('MARKDOWN').map((choice) => choice.value)

    expect(values).toContain('MARKDOWN')
    expect(values).toContain('RICH_TEXT')
  })

  it('flags a legacy Markdown Property for migration in the list', async () => {
    apiMocks.fetchRepositorySettings.mockResolvedValueOnce({
      ...settings,
      properties: [
        { id: 'property-body', name: 'content', typ: 'MARKDOWN' as const, meta: null },
      ],
    })
    renderView()
    await screen.findByTestId('repository-settings-body')

    expect(screen.getByText('Legacy · switch to Rich text')).toBeInTheDocument()
  })

  it('lets an artifact repository delete its seeded content Property', async () => {
    // `create_repo` seeds `content`, and an Html artifact repository has to
    // drop it — the reader picks Rich text over Html for the body.
    apiMocks.fetchRepositorySettings.mockResolvedValueOnce({
      ...settings,
      properties: [
        { id: 'property-id', name: 'id', typ: 'ID' as const, meta: null },
        { id: 'property-content', name: 'content', typ: 'RICH_TEXT' as const, meta: null },
      ],
    })
    renderView()
    await screen.findByTestId('repository-settings-body')

    expect(screen.getByRole('button', { name: 'Delete content' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Delete id' })).toBeDisabled()
  })

  it('invites creation when the repository has no Property definitions', async () => {
    apiMocks.fetchRepositorySettings.mockResolvedValueOnce({ ...settings, properties: [] })
    renderView()

    expect(await screen.findByText('No Property definitions')).toBeInTheDocument()
    expect(screen.getByText('Add the first field before creating structured data.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Search Properties')).not.toBeInTheDocument()
  })

  it('adds, renames, and confirms deletion of Property definitions', async () => {
    renderView()
    await screen.findByTestId('repository-settings-body')

    fireEvent.click(screen.getByRole('button', { name: 'Add Property' }))
    let dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Property key'), { target: { value: 'status' } })
    fireEvent.change(within(dialog).getByLabelText('Display name'), { target: { value: 'Status' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add Property' }))

    await waitFor(() => expect(apiMocks.createRepositoryProperty).toHaveBeenCalledWith(
      expect.objectContaining({ orgUsername: 'quantum-box', repoUsername: 'library' }),
      { name: 'status', displayName: 'Status', type: 'STRING' },
    ))
    expect(await screen.findByText('Property added.')).toBeInTheDocument()
    expect(screen.getByTestId('repository-property-list')).toHaveTextContent('Status')

    fireEvent.click(screen.getByRole('button', { name: 'Edit Summary' }))
    dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Display name'), { target: { value: 'Abstract' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Property' }))
    await waitFor(() => expect(apiMocks.updateRepositoryProperty).toHaveBeenCalledWith(
      expect.objectContaining({ orgUsername: 'quantum-box', repoUsername: 'library' }),
      'property-summary',
      { name: 'Summary', displayName: 'Abstract', type: 'STRING' },
    ))
    expect(screen.getByTestId('repository-property-list')).toHaveTextContent('Abstract')

    fireEvent.click(screen.getByRole('button', { name: 'Delete Abstract' }))
    dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/cannot be undone/i)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Property' }))

    await waitFor(() => expect(apiMocks.deleteRepositoryProperty).toHaveBeenCalledWith(
      expect.objectContaining({ orgUsername: 'quantum-box', repoUsername: 'library' }),
      'property-summary',
    ))
    expect(screen.getByTestId('repository-property-list')).not.toHaveTextContent('Abstract')
  }, 30_000)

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
    expect(screen.getByRole('button', { name: 'Add Property' })).toBeDisabled()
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
