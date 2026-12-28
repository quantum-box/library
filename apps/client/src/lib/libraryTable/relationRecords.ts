import { getRepositoryDatabaseId } from './repositoryDatabaseId'
import {
  fetchLibraryDataName,
  fetchLibraryRepositories,
  fetchLibraryRepoTableData,
  fetchLibraryRepoProperties,
  type LibraryProperty,
  type LibraryRepository,
} from '../recordsApi'
import { t } from '../../i18n'

export interface RelationRecordOption {
  id: string
  name: string
  /** The routable org/repo of a readable record, distinct from its db_ id. */
  repository?: string
  unavailable?: boolean
}

export interface RelationRecordPage {
  items: RelationRecordOption[]
  hasMore: boolean
  nextPage?: number
  repositoryLabel: string
}

export interface LibraryRelationRecordLoader {
  loadProperties?: (databaseId: string) => Promise<LibraryProperty[]>
  loadPage: (databaseId: string, page?: number) => Promise<RelationRecordPage>
  loadSelected: (databaseId: string, dataIds: readonly string[]) => Promise<RelationRecordOption[]>
}

interface RelationTarget {
  org: string
  repo: string
  operatorId?: string
  databaseId: string
  repoName: string
}

function recordOption(target: RelationTarget, id: string, name: string): RelationRecordOption {
  return { id, name, repository: `${target.org}/${target.repo}` }
}

function relationTarget(
  repositories: readonly LibraryRepository[],
  databaseId: string,
): RelationTarget {
  const repository = repositories.find((candidate) => getRepositoryDatabaseId(candidate) === databaseId)
  if (!repository?.orgUsername) {
    throw new Error(t('repoSettings.relationUnavailable'))
  }
  return {
    org: repository.orgUsername,
    repo: repository.username,
    operatorId: repository.operatorId,
    databaseId,
    repoName: repository.name || repository.username,
  }
}

/**
 * Creates one loader per repository screen.
 *
 * Repository discovery and resolved labels are shared by every Relation cell
 * on that screen, while a new screen gets a fresh cache after an auth or route
 * change. The API remains paged: opening one picker never downloads the whole
 * target repository.
 */
export function createLibraryRelationRecordLoader(): LibraryRelationRecordLoader {
  let repositoriesPromise: Promise<LibraryRepository[]> | null = null
  const recordCache = new Map<string, RelationRecordOption>()
  const recordPromises = new Map<string, Promise<RelationRecordOption>>()

  const repositories = () => {
    repositoriesPromise ??= fetchLibraryRepositories().catch((error: unknown) => {
      // A failed discovery must not poison the loader forever: the picker has
      // an explicit retry action and expects the next attempt to reach the API.
      repositoriesPromise = null
      throw error
    })
    return repositoriesPromise
  }

  const target = async (databaseId: string) =>
    relationTarget(await repositories(), databaseId)

  const remember = (databaseId: string, items: readonly RelationRecordOption[]) => {
    for (const item of items) recordCache.set(`${databaseId}:${item.id}`, item)
  }

  const loadRecord = (
    databaseId: string,
    dataId: string,
    resolved: RelationTarget,
  ): Promise<RelationRecordOption> => {
    const key = `${databaseId}:${dataId}`
    const cached = recordCache.get(key)
    if (cached) return Promise.resolve(cached)

    const inFlight = recordPromises.get(key)
    if (inFlight) return inFlight

    const request = fetchLibraryDataName(dataId, resolved)
      .then((name) => {
        if (name === undefined) return { id: dataId, name: dataId, unavailable: true }
        const item = recordOption(resolved, dataId, name)
        remember(databaseId, [item])
        return item
      })
      .catch((error: unknown) => {
        if (
          typeof error === 'object'
          && error !== null
          && 'status' in error
          && error.status === 404
        ) {
          return { id: dataId, name: dataId, unavailable: true }
        }
        throw error
      })
      .finally(() => recordPromises.delete(key))

    recordPromises.set(key, request)
    return request
  }

  return {
    async loadProperties(databaseId) {
      return fetchLibraryRepoProperties(await target(databaseId))
    },

    async loadPage(databaseId, page = 1) {
      const resolved = await target(databaseId)
      const result = await fetchLibraryRepoTableData(resolved, page)
      const items = result.items.map((item) => recordOption(resolved, item.id, item.name))
      remember(databaseId, items)
      return {
        items,
        hasMore: result.hasMore,
        nextPage: result.nextPage,
        repositoryLabel: `${resolved.org} / ${resolved.repoName}`,
      }
    },

    async loadSelected(databaseId, dataIds) {
      const resolved = await target(databaseId)
      const uniqueIds = [...new Set(dataIds)]
      const loaded = await Promise.all(
        uniqueIds.map((dataId) => loadRecord(databaseId, dataId, resolved)),
      )
      return loaded
    },
  }
}
