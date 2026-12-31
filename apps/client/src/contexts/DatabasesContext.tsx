/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  createLibraryOrganization,
  createLibraryPersonalSpace,
  createLibraryRepository,
  fetchLibraryOrganizations,
  fetchLibraryRepositories,
  importLibraryTenant,
  type CreatedLibraryOrganization,
  type LibraryOrganization,
  type LibraryRepository,
  type LibraryRepoBackendInput,
  type LibraryRepoBackendKind,
} from '../lib/recordsApi'
import { deleteRepository as deleteLibraryRepository } from '../lib/repositorySettingsApi'
import { readWorkspace, rememberWorkspace, type CachedWorkspace } from '../lib/libraryReadCache'
import { loadStoredAuthIdentity } from '../lib/auth'
import { subscribeWorkspaceReload } from '../lib/workspaceReload'
import { t } from '../i18n'
import {
  loadSelectedOrganization,
  saveSelectedOrganization,
  type StoredOrganizationSelection,
} from '../lib/selectedOrganizationStorage'
import { organizationIdForUsername } from '../lib/ui/organizationLocation'

export interface WorkspaceDatabase {
  backendKind?: LibraryRepoBackendKind
  id: string
  label: string
  description?: string | null
  orgUsername?: string
  repoUsername?: string
  operatorId?: string
  /** The repository's immutable Library id; its username can be renamed or reused. */
  databaseId?: string
}

export interface WorkspaceOrganization {
  id: string
  label: string
  platformTenantId: string
  isPersonalSpace?: boolean
}

interface DatabasesContextValue {
  databases: WorkspaceDatabase[]
  organizations: WorkspaceOrganization[]
  selectedOrganizationId: string | null
  repositoriesLoading: boolean
  repositoriesError: string | null
  setSelectedOrganizationId: (organizationId: string | null) => void
  refreshRepositories: () => Promise<void>
  applyGitTransfer: (repo: LibraryRepository) => void
  createOrganization: (name: string, username: string) => Promise<WorkspaceOrganization>
  createPersonalSpace: () => Promise<WorkspaceOrganization>
  importOrganization: (tenantId: string) => Promise<WorkspaceOrganization>
  createRepository: (
    organizationId: string,
    name: string,
    username: string,
    description: string,
    isPublic: boolean,
    backend?: LibraryRepoBackendInput,
  ) => Promise<WorkspaceDatabase>
  deleteRepository: (
    orgUsername: string,
    repoUsername: string,
    operatorId?: string,
  ) => Promise<void>
  addDatabase: (label: string) => WorkspaceDatabase | null
  removeDatabase: (databaseId: string) => boolean
  canRemoveDatabase: (databaseId: string | null | undefined) => boolean
  getDatabase: (databaseId: string | undefined) => WorkspaceDatabase | null
}

const DatabasesContext = createContext<DatabasesContextValue | null>(null)

interface WorkspaceLists extends CachedWorkspace {
  source: 'cached' | 'route' | 'listed'
  viewer: string | null
}

function repoToDatabase(repo: LibraryRepository): WorkspaceDatabase {
  const label = repo.orgUsername
    ? `${repo.orgUsername} / ${repo.name || repo.username}`
    : repo.name || repo.username
  return {
    id: repo.orgUsername ? `${repo.orgUsername}/${repo.username}` : repo.username,
    label,
    description: repo.description,
    orgUsername: repo.orgUsername,
    repoUsername: repo.username,
    operatorId: repo.operatorId,
    databaseId: repo.id,
    backendKind: repo.backendKind,
  }
}

function orgToWorkspaceOrganization(org: LibraryOrganization): WorkspaceOrganization {
  return {
    id: org.id,
    label: org.operatorName,
    platformTenantId: org.platformTenantId,
    isPersonalSpace: org.isPersonalSpace,
  }
}

function uniqueOrganizations(orgs: LibraryOrganization[]): WorkspaceOrganization[] {
  const seen = new Set<string>()
  return orgs.flatMap((org) => {
    const key = org.id || org.operatorName
    if (seen.has(key)) return []
    seen.add(key)
    return [orgToWorkspaceOrganization(org)]
  }).sort((a, b) => Number(Boolean(b.isPersonalSpace)) - Number(Boolean(a.isPersonalSpace)))
}

/**
 * Picks the organization filter after a (re)load of the organization list.
 *
 * `intent` is what the user last asked for: an explicit "all", a specific
 * organization, or nothing yet. "All" is the one answer the URL cannot
 * override, because it already includes whatever the URL points at.
 *
 * `route` is the organization the current URL is about, and it outranks the
 * remembered pick: a link into a repository has to open with that repository's
 * organization selected, whatever the sidebar was left on.
 *
 * Otherwise the intent wins over `current`, which is cleared on load errors and
 * may lag behind. An organization that no longer exists falls back to the first
 * one that has repositories.
 */
export function resolveSelectedOrganizationId(
  orgs: Pick<LibraryOrganization, 'id' | 'repos'>[],
  current: string | null,
  intent: StoredOrganizationSelection,
  route: string | null = null,
): string | null {
  if (intent.kind === 'all') return null
  if (route && orgs.some((org) => org.id === route)) return route
  if (intent.kind === 'organization' && orgs.some((org) => org.id === intent.organizationId)) {
    return intent.organizationId
  }
  if (current && orgs.some((org) => org.id === current)) return current
  return orgs.find((org) => org.repos.length > 0)?.id ?? orgs[0]?.id ?? null
}

function currentViewer(): string | null {
  return loadStoredAuthIdentity()?.userId ?? null
}

function repositoryLoadErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  return t('errors.loadRepositories')
}

export function DatabasesProvider({
  children,
  organizationUsername = null,
  repositoryUsername = null,
}: {
  children: ReactNode
  /**
   * The organization named by the current URL, if any. Supplied by the router
   * so the provider itself stays usable without one.
   */
  organizationUsername?: string | null
  /** A cached sidebar may predate the repository linked by a data URL. */
  repositoryUsername?: string | null
}) {
  const [databases, setDatabases] = useState<WorkspaceDatabase[]>([])
  const [organizations, setOrganizations] = useState<WorkspaceOrganization[]>([])
  // localStorage is read once, here; afterwards the ref is the source of truth
  // for what the user chose. A failed write must not make a stale stored value
  // override a selection that is alive in memory.
  const selectionIntent = useRef<StoredOrganizationSelection | null>(null)
  if (selectionIntent.current === null) selectionIntent.current = loadSelectedOrganization()
  const [selectedOrganizationId, setSelectedOrganizationIdState] = useState<string | null>(() => {
    const intent = selectionIntent.current
    return intent?.kind === 'organization' ? intent.organizationId : null
  })
  // Read in `refreshRepositories`, which is created once; the URL can change
  // between two loads, and the load has to land on the organization the user is
  // looking at now.
  const route = useRef({ organizationUsername, repositoryUsername })
  route.current = { organizationUsername, repositoryUsername }
  const appliedRouteOrganizationUsername = useRef<string | null>(null)
  const resolvesRoute = useCallback((repos: LibraryRepository[]) => {
    const { organizationUsername, repositoryUsername } = route.current
    return !repositoryUsername || repos.some((repo) =>
      repo.orgUsername === organizationUsername && repo.username === repositoryUsername
    )
  }, [])
  const repositoriesRequestGeneration = useRef(0)
  const repositoriesLoadedAt = useRef<number | null>(null)
  const [repositoriesLoading, setRepositoriesLoading] = useState(true)
  const [repositoriesError, setRepositoriesError] = useState<string | null>(null)
  /**
   * A remembered list is only drawn over nothing, never over a response
   * that has already resolved the organization named in a link.
   */
  const lists = useRef<WorkspaceLists | null>(null)
  /** Newly created rows remain visible until a list response includes them. */
  const optimisticOrganizations = useRef(new Map<string, WorkspaceOrganization>())
  const optimisticDatabases = useRef(new Map<string, WorkspaceDatabase>())

  const showLists = useCallback((
    repos: LibraryRepository[],
    orgs: LibraryOrganization[],
    source: WorkspaceLists['source'],
  ) => {
    lists.current = { repositories: repos, organizations: orgs, source, viewer: currentViewer() }
    const listedOrganizationIds = new Set(orgs.map((org) => org.id))
    for (const id of listedOrganizationIds) optimisticOrganizations.current.delete(id)
    const mergedOrganizations = [
      ...orgs,
      ...[...optimisticOrganizations.current.values()]
        .filter((organization) => !listedOrganizationIds.has(organization.id))
        .map((organization) => ({
          id: organization.id,
          operatorName: organization.label,
          platformTenantId: organization.platformTenantId,
          repos: [],
          isPersonalSpace: organization.isPersonalSpace,
        })),
    ]
    const listedDatabases = repos.map(repoToDatabase)
    const listedDatabaseIds = new Set(listedDatabases.map((database) => database.id))
    for (const id of listedDatabaseIds) optimisticDatabases.current.delete(id)
    const mergedDatabases = [
      ...listedDatabases,
      ...[...optimisticDatabases.current.values()]
        .filter((database) => !listedDatabaseIds.has(database.id)),
    ]
    setOrganizations(uniqueOrganizations(mergedOrganizations))
    const routeOrg = route.current.organizationUsername
    const routeOrganizationId = organizationIdForUsername(
      appliedRouteOrganizationUsername.current === routeOrg ? null : routeOrg,
      mergedOrganizations.map((org) => ({ id: org.id, username: org.operatorName })),
      [...repos, ...[...optimisticDatabases.current.values()].map((database) => ({
        id: database.databaseId ?? database.id,
        username: database.repoUsername ?? database.id,
        orgUsername: database.orgUsername,
        operatorId: database.operatorId,
      }))],
    )
    setSelectedOrganizationIdState((current) =>
      resolveSelectedOrganizationId(
        mergedOrganizations,
        current,
        selectionIntent.current ?? { kind: 'unset' },
        routeOrganizationId,
      ),
    )
    setDatabases(mergedDatabases)
  }, [])

  const refreshRepositories = useCallback(async () => {
    const requestGeneration = ++repositoriesRequestGeneration.current
    repositoriesLoadedAt.current = null
    setRepositoriesLoading(true)
    setRepositoriesError(null)
    try {
      const [repos, orgs] = await Promise.all([
        fetchLibraryRepositories((organization) => {
          if (
            requestGeneration !== repositoriesRequestGeneration.current ||
            organization.operatorName !== route.current.organizationUsername ||
            !organization.repos.length ||
            !resolvesRoute(organization.repos)
          ) return
          const previous = lists.current
          if (previous && (
            previous.source !== 'cached' ||
            previous.viewer !== currentViewer() ||
            resolvesRoute(previous.repositories)
          )) return
          // Resolve the route now, but keep loading the sidebar. Only the
          // complete result below may replace the persisted workspace.
          const otherRepos = previous?.repositories.filter((repo) => repo.operatorId !== organization.id) ?? []
          const otherOrgs = previous?.organizations.filter((org) => org.id !== organization.id) ?? []
          showLists([...organization.repos, ...otherRepos], [organization, ...otherOrgs], 'route')
        }),
        fetchLibraryOrganizations(),
      ])
      if (requestGeneration !== repositoriesRequestGeneration.current) return
      showLists(repos, orgs, 'listed')
      repositoriesLoadedAt.current = Date.now()
      rememberWorkspace({ repositories: repos, organizations: orgs })
    } catch (error: unknown) {
      if (requestGeneration !== repositoriesRequestGeneration.current) return
      console.warn('Failed to load Library repositories', error)
      // The lists on screen stay up rather than an error in their place --
      // remembered or listed, a repository URL still resolves and the sidebar
      // still leads somewhere. Only the same account's, though: after an
      // account change they are someone else's, and go as before.
      if (lists.current && lists.current.viewer === currentViewer()) {
        if (!resolvesRoute(lists.current.repositories)) setRepositoriesError(repositoryLoadErrorMessage(error))
        return
      }
      lists.current = null
      setRepositoriesError(repositoryLoadErrorMessage(error))
      setOrganizations([...optimisticOrganizations.current.values()])
      // Load failures are transient; keep the persisted choice for the retry.
      setSelectedOrganizationIdState(null)
      setDatabases([...optimisticDatabases.current.values()])
    } finally {
      if (requestGeneration === repositoriesRequestGeneration.current) {
        setRepositoriesLoading(false)
      }
    }
  }, [resolvesRoute, showLists])

  /**
   * The lists this device remembers, drawn while the request for them is out.
   *
   * A remembered list can resolve a known URL. An absent repository might
   * have been created since, so wait for the server to confirm it is missing.
   */
  useEffect(() => {
    let cancelled = false
    void readWorkspace().then((cached) => {
      if (cancelled || !cached || lists.current) return
      showLists(cached.repositories, cached.organizations, 'cached')
      if (!resolvesRoute(cached.repositories)) return
      setRepositoriesLoading(false)
      // A request that failed before these arrived: the lists take the
      // error's place, as they would have had they arrived first.
      setRepositoriesError(null)
    })
    return () => {
      cancelled = true
    }
  }, [resolvesRoute, showLists])

  // The user's pick outlives the page: it is written through to localStorage
  // so a reload (or a Tauri window relaunch) reopens the same organization.
  const setSelectedOrganizationId = useCallback((organizationId: string | null) => {
    appliedRouteOrganizationUsername.current = route.current.organizationUsername
    selectionIntent.current = organizationId
      ? { kind: 'organization', organizationId }
      : { kind: 'all' }
    saveSelectedOrganization(organizationId)
    setSelectedOrganizationIdState(organizationId)
  }, [])

  // Creating an organization and importing an existing tenant both end with a
  // new organization the user should land on, so they share the reconciliation.
  /**
   * Add what was just created to the remembered lists.
   *
   * The refresh after a creation is what normally remembers it, but it is
   * allowed to fail -- and the creation, having succeeded, is on screen all
   * the same. Remembered here too, it is still there on an offline start.
   */
  const rememberCreated = useCallback((created: {
    repository?: LibraryRepository
    organization?: LibraryOrganization
  }) => {
    void readWorkspace().then((cached) => {
      const workspace = cached ?? { repositories: [], organizations: [] }
      const { repository, organization } = created
      rememberWorkspace({
        repositories: repository && !workspace.repositories.some((known) => known.id === repository.id)
          ? [...workspace.repositories, repository]
          : workspace.repositories,
        organizations: organization && !workspace.organizations.some((known) => known.id === organization.id)
          ? [...workspace.organizations, organization]
          : workspace.organizations,
      })
    })
  }, [])

  const adoptOrganization = useCallback(async (
    created: CreatedLibraryOrganization,
    isPersonalSpace = false,
  ) => {
    const organization = {
      id: created.id,
      label: created.username,
      platformTenantId: '',
      isPersonalSpace,
    }
    optimisticOrganizations.current.set(organization.id, organization)
    rememberCreated({
      organization: {
        id: created.id,
        operatorName: created.username,
        platformTenantId: '',
        repos: [],
        isPersonalSpace,
      },
    })
    setOrganizations((current) => {
      const existing = current.some((candidate) => candidate.id === created.id)
      return existing
        ? current.map((candidate) => candidate.id === created.id
          ? { ...candidate, ...organization, isPersonalSpace: candidate.isPersonalSpace || isPersonalSpace }
          : candidate)
        : [...current, organization]
    })
    setSelectedOrganizationId(created.id)
    void refreshRepositories()
    return organization
  }, [refreshRepositories, rememberCreated, setSelectedOrganizationId])

  const createOrganization = useCallback(
    async (name: string, username: string) =>
      adoptOrganization(await createLibraryOrganization({ name, username })),
    [adoptOrganization],
  )

  const createPersonalSpace = useCallback(async () => {
    const existing = organizations.find((organization) => organization.isPersonalSpace)
    if (existing) return existing
    return adoptOrganization(await createLibraryPersonalSpace(), true)
  }, [adoptOrganization, organizations])

  const importOrganization = useCallback(
    async (tenantId: string) => adoptOrganization(await importLibraryTenant(tenantId)),
    [adoptOrganization],
  )

  const createRepository = useCallback(async (
    organizationId: string,
    name: string,
    username: string,
    description: string,
    isPublic: boolean,
    backend?: LibraryRepoBackendInput,
  ) => {
    const organization = organizations.find((candidate) => candidate.id === organizationId)
    if (!organization) throw new Error(t('createRepo.organizationRequired'))

    const orgUsername = databases.find(
      (database) => database.operatorId === organization.id && database.orgUsername,
    )?.orgUsername ?? organization.label
    const optimisticDatabase: WorkspaceDatabase = {
      id: `${orgUsername}/${username}`,
      label: `${orgUsername} / ${name || username}`,
      description,
      orgUsername,
      repoUsername: username,
      operatorId: organization.id,
      backendKind: backend?.kind ?? 'DATABASE',
    }
    optimisticDatabases.current.set(optimisticDatabase.id, optimisticDatabase)
    setDatabases((current) => current.some((candidate) => candidate.id === optimisticDatabase.id)
      ? current
      : [...current, optimisticDatabase])
    try {
      const created = await createLibraryRepository({
        orgUsername,
        operatorId: organization.id,
        platformTenantId: organization.platformTenantId,
        name,
        username,
        description,
        isPublic,
        ...(backend ? { backend } : {}),
      })
      const repository: LibraryRepository = {
        ...created,
        orgUsername: created.orgUsername || orgUsername,
        operatorId: organization.id,
        platformTenantId: organization.platformTenantId,
      }
      rememberCreated({ repository })
      const database = repoToDatabase(repository)
      optimisticDatabases.current.set(database.id, database)
      setDatabases((current) => current.some((candidate) => candidate.id === database.id)
        ? current.map((candidate) => candidate.id === database.id ? database : candidate)
        : [...current, database])
      setSelectedOrganizationId(organization.id)
      void refreshRepositories()
      return database
    } catch (error) {
      optimisticDatabases.current.delete(optimisticDatabase.id)
      setDatabases((current) => current.filter((candidate) => candidate.id !== optimisticDatabase.id))
      throw error
    }
  }, [databases, organizations, refreshRepositories, rememberCreated, setSelectedOrganizationId])

  const applyGitTransfer = useCallback((repo: LibraryRepository) => {
    const next = repoToDatabase(repo)
    const replace = (item: WorkspaceDatabase) => item.databaseId === repo.id || item.id === next.id
    for (const [key, item] of optimisticDatabases.current) {
      if (replace(item)) optimisticDatabases.current.delete(key)
    }
    optimisticDatabases.current.set(next.id, next)
    setDatabases((current) => [...current.filter((item) => !replace(item)), next])
    setSelectedOrganizationId(repo.operatorId ?? null)

    // A move changes the URL of the existing ID. A fork has a fresh ID, so
    // the source survives. Update both cached indexes even when offline on
    // the next launch, without overwriting a newer server response.
    const viewer = currentViewer()
    const generation = repositoriesRequestGeneration.current + 1
    void readWorkspace().then((cached) => {
      if (!cached || currentViewer() !== viewer || generation !== repositoriesRequestGeneration.current
        || !optimisticDatabases.current.has(next.id)) return
      const without = (list: LibraryRepository[]) => list.filter((item) => item.id !== repo.id)
      rememberWorkspace({
        repositories: [...without(cached.repositories), repo],
        organizations: cached.organizations.map((item) => ({
          ...item,
          repos: item.id === repo.operatorId ? [...without(item.repos), repo] : without(item.repos),
        })),
      })
    })
    void refreshRepositories()
  }, [refreshRepositories, setSelectedOrganizationId])

  const deleteRepository = useCallback(async (
    orgUsername: string,
    repoUsername: string,
    operatorId?: string,
  ) => {
    await deleteLibraryRepository({ orgUsername, repoUsername, operatorId })
    for (const [id, database] of optimisticDatabases.current) {
      if (database.orgUsername === orgUsername && database.repoUsername === repoUsername) {
        optimisticDatabases.current.delete(id)
      }
    }
    // A refresh that began before the mutation may still carry the deleted
    // repository. Invalidate it before updating the local collection so its
    // stale response cannot put the repository back.
    repositoriesRequestGeneration.current += 1
    setRepositoriesLoading(false)
    setRepositoriesError(null)
    // Nor may the remembered lists, on the next start.
    void readWorkspace().then((cached) => {
      if (!cached) return
      const gone = (repository: LibraryRepository, owner = repository.orgUsername) =>
        owner === orgUsername && repository.username === repoUsername
      rememberWorkspace({
        repositories: cached.repositories.filter((repository) => !gone(repository)),
        // Each organization carries its own list too, and an organization left
        // holding a deleted repository reads as non-empty when choosing one.
        organizations: cached.organizations.map((organization) => ({
          ...organization,
          repos: organization.repos.filter(
            (repository) => !gone(repository, repository.orgUsername ?? organization.operatorName),
          ),
        })),
      })
    })
    setDatabases((current) => current.filter(
      (database) => !(
        database.orgUsername === orgUsername && database.repoUsername === repoUsername
      ),
    ))
    window.dispatchEvent(new CustomEvent('library-repository-deleted', {
      detail: { orgUsername, repoUsername },
    }))
  }, [])

  // Each URL is acted on once. The sidebar's own picker selects and then
  // navigates, so for a moment the selection is already the new organization
  // while the URL still names the old one; acting on that URL a second time
  // would pull the selection back to the page being navigated away from.
  useEffect(() => {
    if (!organizationUsername) {
      // A page that is about no organization in particular. Coming back to this
      // organization later has to switch to it again.
      appliedRouteOrganizationUsername.current = null
      return
    }
    if (appliedRouteOrganizationUsername.current === organizationUsername) return
    // Before the first load there is no selection to compare against; the load
    // itself resolves the URL.
    if (organizations.length === 0) return
    // "All organizations" is not the wrong organization: it already lists what
    // the URL points at, and narrowing it would take away the list the user is
    // browsing from.
    if (!selectedOrganizationId) {
      appliedRouteOrganizationUsername.current = organizationUsername
      return
    }
    const routeOrganizationId = organizationIdForUsername(
      organizationUsername,
      organizations.map((organization) => ({
        id: organization.id,
        username: organization.label,
      })),
      databases,
    )
    // An organization that has not loaded yet stays unapplied, so the list
    // arriving is what finally switches to it.
    if (!routeOrganizationId) return
    appliedRouteOrganizationUsername.current = organizationUsername
    setSelectedOrganizationId(routeOrganizationId)
  }, [
    databases,
    organizationUsername,
    organizations,
    selectedOrganizationId,
    setSelectedOrganizationId,
  ])

  useEffect(() => {
    void refreshRepositories()
  }, [refreshRepositories])

  useEffect(() => subscribeWorkspaceReload(
    () => { void refreshRepositories() },
    () => repositoriesLoadedAt.current,
  ), [refreshRepositories])

  const getDatabase = useCallback(
    (databaseId: string | undefined) =>
      databases.find((database) => database.id === databaseId) ?? null,
    [databases]
  )

  const addDatabase = useCallback(() => null, [])
  const removeDatabase = useCallback(() => false, [])
  const canRemoveDatabase = useCallback(() => false, [])

  const value = useMemo(
    () => ({
      databases,
      organizations,
      selectedOrganizationId,
      repositoriesLoading,
      repositoriesError,
      setSelectedOrganizationId,
      refreshRepositories,
      applyGitTransfer,
      createOrganization,
      createPersonalSpace,
      importOrganization,
      createRepository,
      deleteRepository,
      addDatabase,
      removeDatabase,
      canRemoveDatabase,
      getDatabase,
    }),
    [
      addDatabase,
      applyGitTransfer,
      canRemoveDatabase,
      databases,
      createOrganization,
      createPersonalSpace,
      importOrganization,
      createRepository,
      deleteRepository,
      getDatabase,
      organizations,
      refreshRepositories,
      removeDatabase,
      repositoriesError,
      repositoriesLoading,
      selectedOrganizationId,
      setSelectedOrganizationId,
    ]
  )

  return <DatabasesContext.Provider value={value}>{children}</DatabasesContext.Provider>
}

export function useWorkspaceDatabases() {
  const context = useContext(DatabasesContext)
  if (!context) {
    throw new Error('useWorkspaceDatabases must be used within DatabasesProvider')
  }
  return context
}
