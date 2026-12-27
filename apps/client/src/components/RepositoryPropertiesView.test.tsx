import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The repository tabs link to other screens, and a real Link needs a router.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#repository">{children}</a>,
}))

const apiMocks = vi.hoisted(() => ({
  createRepositoryProperty: vi.fn(),
  deleteRepositoryProperty: vi.fn(),
  fetchRepositorySettings: vi.fn(),
  updateRepositoryProperty: vi.fn(),
}))

const recordsMocks = vi.hoisted(() => ({
  fetchLibraryRepositories: vi.fn(),
}))

vi.mock('../lib/repositorySettingsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/repositorySettingsApi')>(),
  ...apiMocks,
}))

vi.mock('../lib/recordsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/recordsApi')>(),
  ...recordsMocks,
}))

import { RepositorySettingsApiError } from '../lib/repositorySettingsApi'
import { RepositoryPropertiesView } from './RepositoryPropertiesView'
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

function renderView() {
  return render(
    <RepositoryPropertiesView
      organization="quantum-box"
      repository="library"
      operatorId="operator-1"
    />,
  )
}

describe('RepositoryPropertiesView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    HTMLElement.prototype.scrollIntoView = vi.fn()
    apiMocks.fetchRepositorySettings.mockResolvedValue(settings)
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
  })

  it('lists every Property, and an Html one edits and deletes like any other', async () => {
    renderView()
    const list = await screen.findByTestId('repository-property-list')

    expect(screen.getByRole('heading', { level: 1, name: 'Properties' })).toBeInTheDocument()
    expect(list).toHaveTextContent('Summary')
    expect(list).toHaveTextContent('ext_github')
    expect(screen.getByRole('button', { name: 'Edit Legacy body' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Delete Legacy body' })).toBeEnabled()
  })

  it('switches to read-only after a permission failure', async () => {
    apiMocks.deleteRepositoryProperty.mockRejectedValueOnce(new RepositorySettingsApiError(
      'You do not have permission to manage this repository.',
      403,
      'permission',
    ))
    renderView()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Summary' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete Property' }))

    expect(await screen.findByTestId('repository-properties-permission-error')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add Property', hidden: true })).toBeDisabled()
  })

  it('searches Properties and distinguishes no matches from an empty repository', async () => {
    renderView()
    await screen.findByRole('heading', { level: 1, name: 'Properties' })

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

    await screen.findByRole('heading', { level: 1, name: 'Properties' })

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

    await screen.findByRole('heading', { level: 1, name: 'Properties' })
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
    await screen.findByRole('heading', { level: 1, name: 'Properties' })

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
    await screen.findByRole('heading', { level: 1, name: 'Properties' })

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
    await screen.findByRole('heading', { level: 1, name: 'Properties' })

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
    await screen.findByRole('heading', { level: 1, name: 'Properties' })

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
})
