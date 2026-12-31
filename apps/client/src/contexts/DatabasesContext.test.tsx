import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabasesProvider, useWorkspaceDatabases } from './DatabasesContext'
import { appKitConfig } from '../app/kitConfig'
import type { CachedWorkspace } from '../lib/libraryReadCache'

const SELECTED_ORGANIZATION_KEY = appKitConfig.storage.selectedOrganizationKey

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const mocks = vi.hoisted(() => ({
  fetchLibraryRepositories: vi.fn(),
  fetchLibraryOrganizations: vi.fn(),
  createLibraryOrganization: vi.fn(),
  createLibraryRepository: vi.fn(),
  importLibraryTenant: vi.fn(),
}))

vi.mock('../lib/recordsApi', () => ({
  fetchLibraryRepositories: mocks.fetchLibraryRepositories,
  fetchLibraryOrganizations: mocks.fetchLibraryOrganizations,
  createLibraryOrganization: mocks.createLibraryOrganization,
  createLibraryRepository: mocks.createLibraryRepository,
  importLibraryTenant: mocks.importLibraryTenant,
}))

const settingsMocks = vi.hoisted(() => ({
  deleteRepository: vi.fn(),
}))

vi.mock('../lib/repositorySettingsApi', () => ({
  deleteRepository: settingsMocks.deleteRepository,
}))

/** Nothing remembered unless a test says so: every other test is a first start. */
const cache = vi.hoisted(() => ({
  readWorkspace: vi.fn<() => Promise<CachedWorkspace | null>>(async () => null),
  rememberWorkspace: vi.fn(),
}))

vi.mock('../lib/libraryReadCache', () => cache)

function Probe() {
  const {
    databases,
    organizations,
    repositoriesLoading,
    repositoriesError,
    refreshRepositories,
    createOrganization,
    importOrganization,
    createRepository,
    applyGitTransfer,
    deleteRepository,
    selectedOrganizationId,
    setSelectedOrganizationId,
  } = useWorkspaceDatabases()

  return (
    <div>
      <span data-testid="loading">{String(repositoriesLoading)}</span>
      <span data-testid="error">{repositoriesError ?? ''}</span>
      <span data-testid="database-count">{databases.length}</span>
      <span data-testid="organization-count">{organizations.length}</span>
      <span data-testid="selected-organization">{selectedOrganizationId ?? ''}</span>
      <ul data-testid="database-labels">
        {databases.map((database) => (
          <li key={database.id}>{database.label}</li>
        ))}
      </ul>
      <button type="button" data-testid="refresh" onClick={() => void refreshRepositories()}>
        Refresh
      </button>
      <button
        type="button"
        data-testid="create-organization"
        onClick={() => void createOrganization('New Org', 'new-org')}
      >
        Create organization
      </button>
      <button
        type="button"
        data-testid="import-organization"
        onClick={() => void importOrganization('tn_imported')}
      >
        Import organization
      </button>
      <button
        type="button"
        data-testid="select-all"
        onClick={() => setSelectedOrganizationId(null)}
      >
        All organizations
      </button>
      <button
        type="button"
        data-testid="select-org-2"
        onClick={() => setSelectedOrganizationId('org-2')}
      >
        Select org-2
      </button>
      <button
        type="button"
        data-testid="create-repository"
        onClick={() => void createRepository(
          'org-1',
          'Research Library',
          'research-library',
          'Research notes',
          false,
        )}
      >
        Create repository
      </button>
      <button
        type="button"
        data-testid="move-repository"
        onClick={() => applyGitTransfer({
          id: 'repo-1', username: 'alpha', name: 'Alpha Repo', orgUsername: 'lab', operatorId: 'org-2', backendKind: 'CLOUDFLARE_ARTIFACTS',
        })}
      >
        Move repository
      </button>
      <button
        type="button"
        data-testid="delete-repository"
        onClick={() => void deleteRepository('acme', 'alpha', 'org-1')}
      >
        Delete repository
      </button>
    </div>
  )
}

describe('DatabasesProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.removeItem(SELECTED_ORGANIZATION_KEY)
    mocks.fetchLibraryRepositories.mockResolvedValue([
      {
        id: 'repo-1',
        username: 'alpha',
        name: 'Alpha Repo',
        orgUsername: 'acme',
        operatorId: 'org-1',
      },
    ])
    mocks.fetchLibraryOrganizations.mockResolvedValue([
      {
        id: 'org-1',
        operatorName: 'Acme',
        platformTenantId: 'tn_test',
        repos: [],
      },
    ])
    mocks.createLibraryOrganization.mockResolvedValue({
      id: 'org-2',
      name: 'New Org',
      username: 'new-org',
    })
    mocks.importLibraryTenant.mockResolvedValue({
      id: 'org-3',
      name: 'Imported Org',
      username: 'imported-org',
    })
    mocks.createLibraryRepository.mockResolvedValue({
      id: 'repo-2',
      name: 'Research Library',
      username: 'research-library',
      description: 'Research notes',
      orgUsername: 'acme',
      isPublic: false,
    })
    settingsMocks.deleteRepository.mockResolvedValue(undefined)
    cache.readWorkspace.mockResolvedValue(null)
  })

  it('loads sidebar repositories via fetchLibraryRepositories on mount', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false')
    })

    expect(mocks.fetchLibraryRepositories).toHaveBeenCalled()
    expect(mocks.fetchLibraryOrganizations).toHaveBeenCalled()
    expect(screen.getByTestId('database-count')).toHaveTextContent('1')
    expect(screen.getByTestId('organization-count')).toHaveTextContent('1')
    expect(screen.getByTestId('database-labels')).toHaveTextContent('acme / Alpha Repo')
  })

  it('resolves the linked organization early but only stores the complete workspace', async () => {
    const repositories = deferred<CachedWorkspace['repositories']>()
    const organizations = deferred<CachedWorkspace['organizations']>()
    const stored = deferred<CachedWorkspace | null>()
    cache.readWorkspace.mockReturnValue(stored.promise)
    mocks.fetchLibraryRepositories.mockReturnValue(repositories.promise)
    mocks.fetchLibraryOrganizations.mockReturnValue(organizations.promise)
    const acme = {
      id: 'org-1', operatorName: 'acme', platformTenantId: 'tn_test',
      repos: [{ id: 'repo-1', name: 'Alpha', username: 'alpha', operatorId: 'org-1', orgUsername: 'acme' }],
    }
    const lab = {
      id: 'org-2', operatorName: 'lab', platformTenantId: 'tn_test',
      repos: [{ id: 'repo-2', name: 'Beta', username: 'beta', operatorId: 'org-2', orgUsername: 'lab' }],
    }
    render(<DatabasesProvider organizationUsername="acme"><Probe /></DatabasesProvider>)
    const [listed] = mocks.fetchLibraryRepositories.mock.calls[0]
    act(() => listed(lab))
    expect(screen.getByTestId('database-count')).toHaveTextContent('0')
    act(() => listed(acme))
    await act(async () => stored.resolve({ repositories: lab.repos, organizations: [lab] }))
    expect(screen.getByTestId('database-labels')).toHaveTextContent('acme / Alpha')
    expect(screen.getByTestId('loading')).toHaveTextContent('true')
    expect(cache.rememberWorkspace).not.toHaveBeenCalled()

    const all = [...acme.repos, ...lab.repos]
    await act(async () => {
      repositories.resolve(all)
      organizations.resolve([acme, lab])
    })
    expect(screen.getByTestId('database-count')).toHaveTextContent('2')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
    expect(cache.rememberWorkspace).toHaveBeenCalledExactlyOnceWith({ repositories: all, organizations: [acme, lab] })
  })

  describe('with lists this device remembers', () => {
    const remembered: CachedWorkspace = {
      repositories: [
        { id: 'repo-9', username: 'kept', name: 'Kept Repo', orgUsername: 'acme', operatorId: 'org-1' },
      ],
      organizations: [{ id: 'org-1', operatorName: 'Acme', platformTenantId: 'tn_test', repos: [] }],
    }

    it('resolves a new link missing from the cache while keeping other organizations visible', async () => {
      cache.readWorkspace.mockResolvedValue(remembered)
      const listing = deferred<CachedWorkspace['repositories']>()
      mocks.fetchLibraryRepositories.mockReturnValue(listing.promise)
      const lab = {
        id: 'org-2', operatorName: 'lab', platformTenantId: 'tn_test',
        repos: [{ id: 'repo-2', name: 'Beta', username: 'beta', operatorId: 'org-2', orgUsername: 'lab' }],
      }
      mocks.fetchLibraryOrganizations.mockResolvedValue([...remembered.organizations, lab])
      render(
        <DatabasesProvider organizationUsername="lab" repositoryUsername="beta">
          <Probe />
        </DatabasesProvider>
      )
      await waitFor(() => expect(screen.getByTestId('database-labels')).toHaveTextContent('Kept Repo'))
      expect(screen.getByTestId('loading')).toHaveTextContent('true')
      const [listed] = mocks.fetchLibraryRepositories.mock.calls[0]
      act(() => listed(lab))
      expect(screen.getByTestId('database-labels')).toHaveTextContent('lab / Beta')
      expect(screen.getByTestId('database-labels')).toHaveTextContent('Kept Repo')
      expect(screen.getByTestId('organization-count')).toHaveTextContent('2')
      expect(cache.rememberWorkspace).not.toHaveBeenCalled()
      await act(async () => listing.resolve([...remembered.repositories, ...lab.repos]))
      expect(screen.getByTestId('loading')).toHaveTextContent('false')
    })

    /**
     * A repository URL waits on `repositoriesLoading` before it can resolve,
     * so the remembered lists are what let it draw without a round trip.
     */
    it('shows them, no longer loading, while the request is out', async () => {
      cache.readWorkspace.mockResolvedValue(remembered)
      const repositories = deferred<unknown[]>()
      mocks.fetchLibraryRepositories.mockReturnValue(repositories.promise)

      render(
        <DatabasesProvider>
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('database-labels')).toHaveTextContent('acme / Kept Repo')
      })
      expect(screen.getByTestId('loading')).toHaveTextContent('false')

      await act(async () => {
        repositories.resolve([
          { id: 'repo-1', username: 'alpha', name: 'Alpha Repo', orgUsername: 'acme', operatorId: 'org-1' },
        ])
      })

      await waitFor(() => {
        expect(screen.getByTestId('database-labels')).toHaveTextContent('acme / Alpha Repo')
      })
      expect(screen.getByTestId('database-labels')).not.toHaveTextContent('Kept Repo')
      expect(cache.rememberWorkspace).toHaveBeenCalledWith({
        repositories: [expect.objectContaining({ id: 'repo-1' })],
        organizations: [expect.objectContaining({ id: 'org-1' })],
      })
    })

    it('keeps them rather than an error when the request fails', async () => {
      cache.readWorkspace.mockResolvedValue(remembered)
      const repositories = deferred<unknown[]>()
      mocks.fetchLibraryRepositories.mockReturnValue(repositories.promise)

      render(
        <DatabasesProvider>
          <Probe />
        </DatabasesProvider>
      )
      await waitFor(() => {
        expect(screen.getByTestId('database-labels')).toHaveTextContent('Kept Repo')
      })

      await act(async () => {
        repositories.reject(new Error('GraphQL unavailable'))
      })

      expect(screen.getByTestId('database-labels')).toHaveTextContent('Kept Repo')
      expect(screen.getByTestId('error')).toHaveTextContent('')
    })

    it('never draws them over what a request has already returned', async () => {
      const workspace = deferred<CachedWorkspace | null>()
      cache.readWorkspace.mockReturnValue(workspace.promise)

      render(
        <DatabasesProvider>
          <Probe />
        </DatabasesProvider>
      )
      await waitFor(() => {
        expect(screen.getByTestId('database-labels')).toHaveTextContent('Alpha Repo')
      })

      await act(async () => {
        workspace.resolve(remembered)
      })

      expect(screen.getByTestId('database-labels')).toHaveTextContent('Alpha Repo')
      expect(screen.getByTestId('database-labels')).not.toHaveTextContent('Kept Repo')
    })
  })

  /**
   * A refresh that fails -- a token refresh blip, a dropped connection -- must
   * not take away lists the same account already has on screen.
   */
  it('keeps listed repositories when a later refresh fails', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )
    await waitFor(() => {
      expect(screen.getByTestId('database-labels')).toHaveTextContent('acme / Alpha Repo')
    })

    mocks.fetchLibraryRepositories.mockRejectedValueOnce(new Error('GraphQL unavailable'))
    await act(async () => {
      screen.getByTestId('refresh').click()
    })

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false')
    })
    expect(screen.getByTestId('database-labels')).toHaveTextContent('acme / Alpha Repo')
    expect(screen.getByTestId('error')).toHaveTextContent('')
  })

  it('replaces the old path in both caches and selects the new owner even if refresh is unavailable', async () => {
    const alpha = { id: 'repo-1', username: 'alpha', name: 'Alpha Repo', orgUsername: 'acme', operatorId: 'org-1' }
    const orgs = [
      { id: 'org-1', operatorName: 'acme', platformTenantId: 'tn_test', repos: [alpha] },
      { id: 'org-2', operatorName: 'lab', platformTenantId: 'tn_test', repos: [] },
    ]
    mocks.fetchLibraryOrganizations.mockResolvedValue(orgs)
    cache.readWorkspace.mockResolvedValue({ organizations: orgs, repositories: [alpha] })
    render(<DatabasesProvider><Probe /></DatabasesProvider>)
    await waitFor(() => expect(screen.getByTestId('database-labels')).toHaveTextContent('acme / Alpha Repo'))
    mocks.fetchLibraryRepositories.mockImplementationOnce(() => new Promise(() => {}))
    await act(async () => { screen.getByTestId('move-repository').click() })
    expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
    expect(screen.getByTestId('database-count')).toHaveTextContent('1')
    expect(screen.getByTestId('database-labels')).toHaveTextContent('lab / Alpha Repo')
    const moved = expect.objectContaining({ id: 'repo-1', operatorId: 'org-2', orgUsername: 'lab' })
    expect(cache.rememberWorkspace).toHaveBeenLastCalledWith({
      repositories: [moved],
      organizations: [
        expect.objectContaining({ id: 'org-1', repos: [] }),
        expect.objectContaining({ id: 'org-2', repos: [moved] }),
      ],
    })
  })

  it('drops a deleted repository from the remembered organization lists too', async () => {
    cache.readWorkspace.mockResolvedValue({
      repositories: [
        { id: 'repo-1', username: 'alpha', name: 'Alpha Repo', orgUsername: 'acme', operatorId: 'org-1' },
      ],
      organizations: [{
        id: 'org-1',
        operatorName: 'acme',
        platformTenantId: 'tn_test',
        repos: [{ id: 'repo-1', username: 'alpha', name: 'Alpha Repo', orgUsername: 'acme' }],
      }],
    })
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )
    await waitFor(() => {
      expect(screen.getByTestId('database-labels')).toHaveTextContent('Alpha Repo')
    })

    await act(async () => {
      screen.getByTestId('delete-repository').click()
    })

    await waitFor(() => {
      expect(cache.rememberWorkspace).toHaveBeenLastCalledWith({
        repositories: [],
        organizations: [expect.objectContaining({ id: 'org-1', repos: [] })],
      })
    })
  })

  /** A creation that succeeded is remembered even if the refresh after it fails. */
  it('remembers a created repository when the refresh after it fails', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )
    await waitFor(() => {
      expect(screen.getByTestId('organization-count')).toHaveTextContent('1')
    })
    cache.readWorkspace.mockResolvedValue({ repositories: [], organizations: [] })
    mocks.fetchLibraryRepositories.mockRejectedValueOnce(new Error('GraphQL unavailable'))

    await act(async () => {
      screen.getByTestId('create-repository').click()
    })

    await waitFor(() => {
      expect(cache.rememberWorkspace).toHaveBeenLastCalledWith({
        repositories: [expect.objectContaining({ id: 'repo-2', username: 'research-library' })],
        organizations: [],
      })
    })
  })

  it('surfaces load errors and retries with fetchLibraryRepositories', async () => {
    mocks.fetchLibraryRepositories
      .mockRejectedValueOnce(new Error('GraphQL unavailable'))
      .mockResolvedValueOnce([
        {
          id: 'repo-2',
          username: 'beta',
          name: 'Beta Repo',
          orgUsername: 'acme',
          operatorId: 'org-1',
        },
      ])

    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('error')).toHaveTextContent('GraphQL unavailable')
    })
    expect(screen.getByTestId('database-count')).toHaveTextContent('0')

    await act(async () => {
      screen.getByTestId('refresh').click()
    })

    await waitFor(() => {
      expect(screen.getByTestId('error')).toHaveTextContent('')
      expect(screen.getByTestId('database-count')).toHaveTextContent('1')
    })
    expect(mocks.fetchLibraryRepositories).toHaveBeenCalledTimes(2)
  })

  it('refreshes organizations and selects the newly created organization', async () => {
    mocks.fetchLibraryOrganizations
      .mockResolvedValueOnce([
        {
          id: 'org-1',
          operatorName: 'Acme',
          platformTenantId: 'tn_test',
          repos: [],
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'org-1',
          operatorName: 'Acme',
          platformTenantId: 'tn_test',
          repos: [],
        },
      ])

    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))

    await act(async () => {
      screen.getByTestId('create-organization').click()
    })

    await waitFor(() => {
      expect(screen.getByTestId('organization-count')).toHaveTextContent('2')
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
    })
    expect(mocks.createLibraryOrganization).toHaveBeenCalledWith({
      name: 'New Org',
      username: 'new-org',
    })
  })

  it('selects the organization imported from an existing Tachyon tenant', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))

    await act(async () => {
      screen.getByTestId('import-organization').click()
    })

    await waitFor(() => {
      expect(screen.getByTestId('organization-count')).toHaveTextContent('2')
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-3')
    })
    expect(mocks.importLibraryTenant).toHaveBeenCalledWith('tn_imported')
  })

  it('reloads repositories when library-auth-change fires', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )

    await waitFor(() => {
      expect(mocks.fetchLibraryRepositories).toHaveBeenCalledTimes(1)
    })

    await act(async () => {
      window.dispatchEvent(new Event('library-auth-change'))
    })

    await waitFor(() => {
      expect(mocks.fetchLibraryRepositories).toHaveBeenCalledTimes(2)
    })
  })

  it('keeps the loaded repositories when the token is only renewed', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>
    )
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))

    await act(async () => {
      window.dispatchEvent(new CustomEvent('library-auth-change', { detail: { reason: 'refreshed' } }))
    })

    expect(mocks.fetchLibraryRepositories).toHaveBeenCalledTimes(1)
  })

  it('creates a repository and exposes it immediately after refresh', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))

    await act(async () => {
      screen.getByTestId('create-repository').click()
    })

    await waitFor(() => {
      expect(screen.getByTestId('database-count')).toHaveTextContent('2')
      expect(screen.getByTestId('database-labels')).toHaveTextContent(
        'acme / Research Library',
      )
    })
    expect(mocks.createLibraryRepository).toHaveBeenCalledWith({
      orgUsername: 'acme',
      operatorId: 'org-1',
      platformTenantId: 'tn_test',
      name: 'Research Library',
      username: 'research-library',
      description: 'Research notes',
      isPublic: false,
    })
  })

  it('removes a deleted repository from the client collection immediately', async () => {
    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('database-count')).toHaveTextContent('1'))

    await act(async () => {
      screen.getByTestId('delete-repository').click()
    })

    await waitFor(() => expect(screen.getByTestId('database-count')).toHaveTextContent('0'))
    expect(settingsMocks.deleteRepository).toHaveBeenCalledWith({
      orgUsername: 'acme',
      repoUsername: 'alpha',
      operatorId: 'org-1',
    })
  })

  it('does not restore a deleted repository from an older refresh response', async () => {
    const staleRefresh = deferred<Array<{
      id: string
      username: string
      name: string
      orgUsername: string
      operatorId: string
    }>>()
    mocks.fetchLibraryRepositories
      .mockResolvedValueOnce([
        {
          id: 'repo-1',
          username: 'alpha',
          name: 'Alpha Repo',
          orgUsername: 'acme',
          operatorId: 'org-1',
        },
      ])
      .mockReturnValueOnce(staleRefresh.promise)

    render(
      <DatabasesProvider>
        <Probe />
      </DatabasesProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('database-count')).toHaveTextContent('1'))

    act(() => {
      screen.getByTestId('refresh').click()
    })
    await waitFor(() => expect(mocks.fetchLibraryRepositories).toHaveBeenCalledTimes(2))

    await act(async () => {
      screen.getByTestId('delete-repository').click()
    })
    await waitFor(() => expect(screen.getByTestId('database-count')).toHaveTextContent('0'))

    await act(async () => {
      staleRefresh.resolve([
        {
          id: 'repo-1',
          username: 'alpha',
          name: 'Alpha Repo',
          orgUsername: 'acme',
          operatorId: 'org-1',
        },
      ])
      await staleRefresh.promise
    })

    expect(screen.getByTestId('database-count')).toHaveTextContent('0')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
  })

  describe('persisted organization selection', () => {
    const twoOrganizations = [
      { id: 'org-1', operatorName: 'Acme', platformTenantId: 'tn_a', repos: [{ id: 'repo-1' }] },
      { id: 'org-2', operatorName: 'Beta', platformTenantId: 'tn_b', repos: [] },
    ]

    it('restores the organization saved before a reload instead of the default pick', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)
      window.localStorage.setItem(SELECTED_ORGANIZATION_KEY, 'org-2')

      render(
        <DatabasesProvider>
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('loading')).toHaveTextContent('false')
      })
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
    })

    it('falls back to the default when the saved organization no longer exists', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)
      window.localStorage.setItem(SELECTED_ORGANIZATION_KEY, 'org-gone')

      render(
        <DatabasesProvider>
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('loading')).toHaveTextContent('false')
      })
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
    })

    it('writes the chosen organization through to localStorage', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)

      render(
        <DatabasesProvider>
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
      })

      await act(async () => {
        screen.getByTestId('select-org-2').click()
      })

      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
      expect(window.localStorage.getItem(SELECTED_ORGANIZATION_KEY)).toBe('org-2')
    })

    it('keeps the in-memory selection when the localStorage write fails', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)
      window.localStorage.setItem(SELECTED_ORGANIZATION_KEY, 'all')
      const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError')
      })

      try {
        render(
          <DatabasesProvider>
            <Probe />
          </DatabasesProvider>
        )

        await waitFor(() => {
          expect(screen.getByTestId('loading')).toHaveTextContent('false')
        })
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('')

        await act(async () => {
          screen.getByTestId('select-org-2').click()
        })
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')

        await act(async () => {
          window.dispatchEvent(new Event('library-auth-change'))
        })
        await waitFor(() => {
          expect(mocks.fetchLibraryOrganizations).toHaveBeenCalledTimes(2)
        })

        // The stored "all" is stale; the live selection must survive the refresh.
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
      } finally {
        setItem.mockRestore()
      }
    })

    it('opens the organization the URL names instead of the stored one', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)
      window.localStorage.setItem(SELECTED_ORGANIZATION_KEY, 'org-1')

      render(
        <DatabasesProvider organizationUsername="Beta">
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('loading')).toHaveTextContent('false')
      })
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
    })

    it('resolves the URL organization through a repository username', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)

      render(
        <DatabasesProvider organizationUsername="acme">
          <Probe />
        </DatabasesProvider>
      )

      // `acme` is the repository's org username; the organization calls itself
      // `Acme`, and only the repository ties the two together.
      await waitFor(() => {
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
      })
      // The organization arrived at through the URL is the one to reopen next
      // time, the same as one picked in the sidebar.
      await waitFor(() => {
        expect(window.localStorage.getItem(SELECTED_ORGANIZATION_KEY)).toBe('org-1')
      })
    })

    it('switches when navigation changes the organization in the URL', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)

      const { rerender } = render(
        <DatabasesProvider organizationUsername="Acme">
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
      })

      rerender(
        <DatabasesProvider organizationUsername="Beta">
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
      })
      expect(window.localStorage.getItem(SELECTED_ORGANIZATION_KEY)).toBe('org-2')
    })

    it('leaves the selection alone on a URL that names no organization', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)
      window.localStorage.setItem(SELECTED_ORGANIZATION_KEY, 'org-2')

      const { rerender } = render(
        <DatabasesProvider organizationUsername="Acme">
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
      })

      rerender(
        <DatabasesProvider organizationUsername={null}>
          <Probe />
        </DatabasesProvider>
      )

      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
    })

    it('keeps the sidebar pick made while a repository page is still on screen', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)

      render(
        <DatabasesProvider organizationUsername="Acme">
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
      })

      // The picker selects first and navigates after, so the URL still points
      // at the old organization for a render or two.
      await act(async () => {
        screen.getByTestId('select-org-2').click()
      })

      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
      // The remaining lists may land during the same interval.
      await act(async () => screen.getByTestId('refresh').click())
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-2')
    })

    it('leaves "all organizations" alone when the URL names one of them', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)
      window.localStorage.setItem(SELECTED_ORGANIZATION_KEY, 'all')

      const { rerender } = render(
        <DatabasesProvider organizationUsername={null}>
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('loading')).toHaveTextContent('false')
      })
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('')

      // Opening a repository from the unfiltered list must not narrow the list
      // it was opened from.
      rerender(
        <DatabasesProvider organizationUsername="Beta">
          <Probe />
        </DatabasesProvider>
      )

      expect(screen.getByTestId('selected-organization')).toHaveTextContent('')
      expect(window.localStorage.getItem(SELECTED_ORGANIZATION_KEY)).toBe('all')
    })

    it('keeps "all organizations" across a reload of the organization list', async () => {
      mocks.fetchLibraryOrganizations.mockResolvedValue(twoOrganizations)

      render(
        <DatabasesProvider>
          <Probe />
        </DatabasesProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('selected-organization')).toHaveTextContent('org-1')
      })

      await act(async () => {
        screen.getByTestId('select-all').click()
      })
      expect(screen.getByTestId('selected-organization')).toHaveTextContent('')

      await act(async () => {
        window.dispatchEvent(new Event('library-auth-change'))
      })
      await waitFor(() => {
        expect(mocks.fetchLibraryOrganizations).toHaveBeenCalledTimes(2)
      })

      expect(screen.getByTestId('selected-organization')).toHaveTextContent('')
      expect(window.localStorage.getItem(SELECTED_ORGANIZATION_KEY)).toBe('all')
    })
  })
})
