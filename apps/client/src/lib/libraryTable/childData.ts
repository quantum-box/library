import {
  fetchLibraryDataDetail,
  fetchLibraryDataRelations,
  fetchLibraryRepoProperties,
  normalizeLibraryPropertyType,
  upsertLibraryRestData,
  type LibraryDataItem,
  type LibraryProperty,
} from '../recordsApi'
import { createRepositoryProperty } from '../repositorySettingsApi'
import { t } from '../../i18n'
import { forgetDataPages, type ReadCacheRepository } from '../libraryReadCache'
import { getBodyProperty } from './bodyProperty'
import {
  appendChildPageLinkInOpenEditor, childPageLinkBlock, containsChildPageLink,
  parseRichTextDocument, repositoryPagePath, richTextDocumentBlocks,
} from './childPageLink'
import { checkpointLibraryBody, updateLibraryData, type LibraryRepoTarget } from './libraryDataCrud'
import { getLibraryDataPropertyValue, propertyValueEditText } from './libraryPropertyFormat'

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
  const { properties, parentProperty } = await ensureParentProperty(target, await fetchLibraryRepoProperties(target))
  const item = await upsertLibraryRestData(childId, name, target, properties, [
    { propertyId: parentProperty.id, value: { dataIds: [parentId] } },
  ], false)
  return { item, properties }
}

async function ensureParentProperty(target: LibraryRepoTarget, properties: LibraryProperty[]) {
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

  return { parentProperty, properties }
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

export async function moveLibraryDataToParent(
  target: LibraryRepoTarget & ReadCacheRepository,
  dataId: string,
  parentId: string | null,
): Promise<Pick<LibraryDataItem, 'id' | 'name'>> {
  if (dataId === parentId) throw new Error(t('workflow.cycleRejected'))
  const properties = await fetchLibraryRepoProperties(target)

  // The server validates the edited Parent property under a lock. In a
  // repository with several Parent properties, the tree can follow a
  // different property at each step, so also check that effective path.
  if (parentId !== null && properties.filter((property) => property.typ === 'Parent').length > 1) {
    const visited = new Set([dataId])
    let ancestorId: string | undefined = parentId
    while (ancestorId !== undefined) {
      if (visited.has(ancestorId)) throw new Error(t('workflow.cycleRejected'))
      visited.add(ancestorId)
      const ancestor = await fetchLibraryDataRelations(ancestorId, target)
      if (!ancestor) throw new Error(t('errors.dataNotFound'))
      ancestorId = selectLibraryDataParent(ancestor, properties)?.id
    }
  }

  const item = await fetchLibraryDataRelations(dataId, target)
  if (!item) throw new Error(t('errors.dataNotFound'))
  const current = selectLibraryDataParent(item, properties)
  if ((current?.id ?? null) === parentId) return item

  // Use the relation the tree actually follows. Clearing it must not erase
  // another populated Parent field or silently promote that field instead.
  if (parentId === null && properties.some((property) =>
    property.typ === 'Parent' && property.id !== current?.propertyId && parentDataId(item, property.id),
  )) throw new Error(t('editor.childPageParentUnavailable'))
  const parentProperty = properties.find((property) => property.id === current?.propertyId)
    ?? (await ensureParentProperty(target, properties)).parentProperty

  // Send only the Parent value. The update API also requires the current name.
  const moved = await updateLibraryData(target, [parentProperty], {
    ...item,
    propertyData: [{ propertyId: parentProperty.id, value: { dataIds: parentId === null ? [] : [parentId] } }],
  })
  await forgetDataPages(target, dataId)
  return moved
}

/** Add the same child-page block the body editor creates, at the end of the destination. */
export async function appendLibraryChildPageBlock(
  target: LibraryRepoTarget & ReadCacheRepository,
  parentId: string,
  child: Pick<LibraryDataItem, 'id' | 'name'>,
  { retry = false }: { retry?: boolean } = {},
): Promise<void> {
  if (retry) {
    const [item, properties] = await Promise.all([
      fetchLibraryDataRelations(child.id, target),
      fetchLibraryRepoProperties(target),
    ])
    if (!item || selectLibraryDataParent(item, properties)?.id !== parentId) {
      throw new Error(t('sidebar.tree.moveLinkFailed'))
    }
    child = item
  }
  const link = { href: `${repositoryPagePath(target)}${encodeURIComponent(child.id)}`, name: child.name || t('common.untitled') }
  const destination = { ...target, dataId: parentId }
  const block = { ...childPageLinkBlock(link), id: crypto.randomUUID?.() ?? newLibraryChildDataId(), children: [] }

  for (let attempt = 0; attempt < 3; attempt++) {
    const { item, properties } = await fetchLibraryDataDetail(parentId, target)
    const property = getBodyProperty(properties)
    if (property?.typ !== 'RichText') return

    // Use the open editor's current document, including edits not sent to the API yet.
    const pending = appendChildPageLinkInOpenEditor(destination, link)
    if (pending !== undefined) {
      if (await pending) return
      throw new Error(t('sidebar.tree.moveLinkFailed'))
    }

    if (!item.recordVersion) throw new Error(t('sidebar.tree.moveLinkFailed'))
    const value = propertyValueEditText(property, getLibraryDataPropertyValue(item, property.id) ?? {}) ?? ''
    const document = parseRichTextDocument(value)
    const blocks = richTextDocumentBlocks(document) ?? (value.trim()
      ? (await import('../../components/blocknote/legacyRichText')).blocksFromLegacyRichText(value)
      : [])
    if (containsChildPageLink(blocks, link.href)) {
      await forgetDataPages(target, parentId)
      return
    }
    const updated = [...blocks, block]
    const body = JSON.stringify(document && !Array.isArray(document) ? { ...document, blocks: updated } : updated)
    const committed = await checkpointLibraryBody(destination, {
      propertyId: property.id,
      expectedRecordVersion: item.recordVersion,
      format: 'richText',
      body,
    })
    if (committed) {
      await forgetDataPages(target, parentId)
      return
    }
    // The body or another property changed. Read the new version before appending again.
  }
  throw new Error(t('sidebar.tree.moveLinkFailed'))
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
