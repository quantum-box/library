import {
  fetchLibraryDataRelations,
  fetchLibraryRepoProperties,
  normalizeLibraryPropertyType,
  upsertLibraryRestData,
  type LibraryDataItem,
  type LibraryProperty,
} from '../recordsApi'
import { createRepositoryProperty } from '../repositorySettingsApi'
import { t } from '../../i18n'
import type { LibraryRepoTarget } from './libraryDataCrud'
import { getLibraryDataPropertyValue } from './libraryPropertyFormat'

const ULID_DIGITS = '0123456789abcdefghjkmnpqrstvwxyz'

export function newLibraryChildDataId(): string {
  // Match DataId::default(): 48 bits of time and 80 bits of randomness.
  let value = BigInt(Date.now())
  for (const byte of crypto.getRandomValues(new Uint8Array(10))) {
    value = (value << 8n) | BigInt(byte)
  }
  let ulid = ''
  for (let digit = 0; digit < 26; digit++) {
    ulid = ULID_DIGITS[Number(value & 31n)] + ulid
    value >>= 5n
  }
  return `data_${ulid}`
}

export async function createLibraryChildData(
  target: LibraryRepoTarget,
  parentId: string,
  childId: string,
  name: string,
) {
  let properties = await fetchLibraryRepoProperties(target)
  let parentProperty = defaultParentProperty(properties)

  if (!parentProperty) {
    const keys = new Set(properties.map((property) => property.name.toLowerCase()))
    let key = 'parent'
    for (let suffix = 2; keys.has(key); suffix++) key = `parent_${suffix}`

    try {
      const property = await createRepositoryProperty({
        orgUsername: target.org,
        repoUsername: target.repo,
        operatorId: target.operatorId,
      }, {
        name: key,
        displayName: t('propertyType.parent'),
        type: 'PARENT',
      })
      const created: LibraryProperty = {
        id: property.id,
        name: property.name,
        displayName: property.displayName,
        typ: normalizeLibraryPropertyType(property.typ),
        meta: { databaseId: property.meta?.databaseId },
      }
      if (created.typ !== 'Parent') throw new Error(t('editor.childPageParentUnavailable'))
      properties = [...properties, created]
      parentProperty = created
    } catch (error) {
      // Another editor can add the schema while this request is in flight.
      properties = await fetchLibraryRepoProperties(target)
      parentProperty = defaultParentProperty(properties)
      if (!parentProperty) throw error
    }
  }

  const item = await upsertLibraryRestData(childId, name, target, properties, [
    { propertyId: parentProperty.id, value: { dataIds: [parentId] } },
  ])
  return { item, properties }
}

function defaultParentProperty(properties: LibraryProperty[]): LibraryProperty | undefined {
  const parents = properties.filter((property) => property.typ === 'Parent')
  return parents.find((property) => property.name.toLowerCase() === 'parent') ?? parents[0]
}

function parentDataId(item: LibraryDataItem, propertyId: string) {
  return getLibraryDataPropertyValue(item, propertyId)?.dataIds?.[0]
}

export function selectLibraryDataParent(item: LibraryDataItem, properties: LibraryProperty[]) {
  const preferred = defaultParentProperty(properties)
  const property = preferred && parentDataId(item, preferred.id)
    ? preferred
    : properties.find((candidate) => candidate.typ === 'Parent' && parentDataId(item, candidate.id))
  if (!property) return
  const id = parentDataId(item, property.id)
  return id ? { id, propertyId: property.id } : undefined
}

/** Read only the pages in this Parent chain. A missing or unreadable page ends the trail. */
export async function loadLibraryDataAncestors(
  target: LibraryRepoTarget,
  currentId: string,
  immediateParentId: string,
  propertyId: string,
  signal: AbortSignal,
) {
  const visited = new Set([currentId])
  const ancestors: Pick<LibraryDataItem, 'id' | 'name'>[] = []
  let id: string | undefined = immediateParentId
  while (id && !visited.has(id) && !signal.aborted) {
    const page = await fetchLibraryDataRelations(id, target).catch(() => null)
    if (page?.id !== id || signal.aborted) break
    visited.add(id)
    ancestors.push({ id, name: page.name })
    id = parentDataId(page, propertyId)
  }
  return ancestors.reverse()
}
