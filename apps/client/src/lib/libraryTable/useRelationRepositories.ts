import { useEffect, useMemo, useState } from 'react'
import { fetchLibraryRepositories, type LibraryRepository } from '../recordsApi'
import type { RepositorySettingsTarget } from '../repositorySettingsApi'
import { getRepositoryDatabaseId } from './repositoryDatabaseId'

/** Both column creation and repository settings use the same target scope.
 * A repo slug, label or rp_ id can never stand in for its Database id. */
export function useRelationRepositories(target: RepositorySettingsTarget, enabled: boolean) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ repositories: LibraryRepository[]; failed: boolean }>()
  useEffect(() => {
    if (!enabled) return
    let active = true
    void fetchLibraryRepositories().then((repositories) => {
      if (active) setResult({ repositories, failed: false })
    }).catch(() => {
      if (active) setResult({ repositories: [], failed: true })
    })
    return () => { active = false }
  }, [enabled, attempt, target.orgUsername, target.operatorId])

  const options = useMemo(() => {
    const seen = new Set<string>()
    return (result?.repositories ?? []).flatMap((repository) => {
      const database = getRepositoryDatabaseId(repository)
      if (!database || seen.has(database) || !repository.orgUsername) return []
      if (repository.backendKind && repository.backendKind !== 'DATABASE') return []
      const sameOrganization = target.operatorId && repository.operatorId
        ? target.operatorId === repository.operatorId
        : repository.orgUsername.toLowerCase() === target.orgUsername.toLowerCase()
      if (!sameOrganization) return []
      seen.add(database)
      return [{
        value: database,
        label: `${repository.orgUsername} / ${repository.name || repository.username}`,
        description: database,
      }]
    })
  }, [result, target.operatorId, target.orgUsername])
  return {
    options,
    loading: enabled && !result,
    failed: result?.failed,
    retry: () => { setResult(undefined); setAttempt((value) => value + 1) },
  }
}
