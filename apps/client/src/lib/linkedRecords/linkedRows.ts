import type { RecordLink } from '../recordsApi'

export interface LinkedGroup {
  key: string
  repoName: string
  propertyLabel: string
  dependency: 'blockedBy' | 'blocks' | null
  /** Another group comes from the same repository, so the name is not enough. */
  ambiguous: boolean
  links: RecordLink[]
}

/** Records that point here, grouped by the column they point with. */
export function incomingGroups(links: readonly RecordLink[]): LinkedGroup[] {
  const groups = new Map<string, LinkedGroup>()
  for (const link of links) {
    if (!link.incoming) continue
    const key = `${link.databaseId}:${link.propertyId}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        repoName: link.repoName || link.repo,
        propertyLabel: link.propertyLabel,
        dependency: link.details?.dependency ?? null,
        ambiguous: false,
        links: [],
      }
      groups.set(key, group)
    }
    group.links.push(link)
  }
  const result = [...groups.values()]
  for (const group of result) {
    group.ambiguous = result.some((other) => other !== group && other.repoName === group.repoName)
  }
  return result
}

export function linkedGroupLabel(
  group: LinkedGroup,
  t: (key: 'linkedRecords.dependents' | 'linkedRecords.dependsOn') => string,
) {
  if (group.dependency === 'blockedBy') return t('linkedRecords.dependents')
  if (group.dependency === 'blocks') return t('linkedRecords.dependsOn')
  return group.ambiguous ? `${group.repoName} · ${group.propertyLabel}` : group.repoName
}

export type LinkSort = 'name' | 'status'

export interface LinkSection {
  /** `null` when the rows are not grouped; `''` for rows without a parent. */
  parent: string | null
  rows: RecordLink[]
}

export function linkSections(
  links: readonly RecordLink[],
  options: { status: string; sort: LinkSort; byParent: boolean },
  compare: (left: string, right: string) => number,
): LinkSection[] {
  const name = (link: RecordLink) => link.name ?? ''
  const statusRank = (link: RecordLink) => link.details?.status?.index ?? Number.MAX_SAFE_INTEGER
  const rows = links
    .filter((link) => !options.status || link.details?.status?.name === options.status)
    .sort((left, right) =>
      (options.sort === 'status' ? statusRank(left) - statusRank(right) : 0) || compare(name(left), name(right)))
  if (!options.byParent) return rows.length ? [{ parent: null, rows }] : []
  const sections = new Map<string, LinkSection & { label: string }>()
  for (const row of rows) {
    const parent = row.details?.parent
    const key = parent?.dataId ?? ''
    let section = sections.get(key)
    if (!section) {
      section = { parent: parent?.name ?? '', label: parent?.name ?? '', rows: [] }
      sections.set(key, section)
    }
    section.rows.push(row)
  }
  // Rows without a parent go last.
  return [...sections.values()]
    .sort((left, right) => Number(!left.label) - Number(!right.label) || compare(left.label, right.label))
    .map(({ parent, rows: grouped }) => ({ parent, rows: grouped }))
}
