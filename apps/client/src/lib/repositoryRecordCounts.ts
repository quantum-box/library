type CountedRecord = { orgUsername?: string; repoUsername?: string; project: string }
type CountedRepository = { id: string; orgUsername?: string; repoUsername?: string; label: string }

/**
 * Records per repository, keyed by repository id.
 *
 * `project` is the repository label only until a record has a property named
 * "project" or "repo", so it places a record only when the record does not say
 * which repository it came from.
 */
export function countRecordsByRepository(
  records: readonly CountedRecord[],
  repositories: readonly CountedRepository[],
): Map<string, number> {
  const byPath = new Map<string, number>()
  const byLabel = new Map<string, number>()
  for (const { orgUsername, repoUsername, project } of records) {
    const [counts, key] = orgUsername && repoUsername
      ? [byPath, `${orgUsername}/${repoUsername}`]
      : [byLabel, project]
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Map(repositories.map(({ id, orgUsername, repoUsername, label }) => [
    id,
    (byPath.get(`${orgUsername}/${repoUsername}`) ?? 0) + (byLabel.get(label) ?? 0),
  ]))
}
