import type { BranchDetail, BranchField } from '../recordBranches'
import type { LibraryProperty } from '../recordsApi'
import { dateTimeLocalInputValue, dateTimeLocalToIso, isDateTimeValue } from '../propertyDateFormat'
import { createLibraryRelationRecordLoader, type LibraryRelationRecordLoader } from './relationRecords'
import { parseEditablePropertyValue } from './libraryPropertyInput'

export function fieldLabel(field: BranchField, body: string) {
  const label = field.label || field.key
  return field.typeKey === 'rich_text' && label === 'content' ? body : label
}

export const includesTime = (field: BranchField, property?: LibraryProperty) =>
  property?.meta?.includeTime || isDateTimeValue(typeof field.proposed === 'string' ? field.proposed : undefined)

/** Keep in-progress numeric text separate from the value sent to the API.
 * Unedited fields never pass through a form conversion. */
export function editValue(field: BranchField, property?: LibraryProperty): unknown {
  const value = field.proposed
  if (field.typeKey === 'rich_text') return value == null ? '' : JSON.stringify(value)
  if (value == null) return null
  if (field.typeKey === 'quantity' && typeof value === 'object' && 'value' in value && 'unit' in value) {
    return `${value.value} ${value.unit}`
  }
  if (field.typeKey === 'location' && typeof value === 'object' && 'latitude' in value && 'longitude' in value) {
    return `${value.latitude}, ${value.longitude}`
  }
  if (field.typeKey === 'date' && typeof value === 'string' && includesTime(field, property)) return dateTimeLocalInputValue(value)
  return value
}

/** An undefined result is invalid. JSON null is an intentional clear. */
export function branchValue(field: BranchField, value: unknown, property?: LibraryProperty): unknown {
  if (value === null || value === '') return null
  const text = String(value).trim()
  switch (field.typeKey) {
    case 'integer': {
      const n = Number(text)
      return /^-?\d+$/.test(text) && Number.isInteger(n) && n >= -2147483648 && n <= 2147483647 ? n : undefined
    }
    case 'decimal':
      return /^-?\d+(?:\.\d+)?$/.test(text) ? text : undefined
    case 'quantity':
      return parseEditablePropertyValue({ id: field.propertyId, typ: 'Quantity', name: field.key }, text)?.quantity || undefined
    case 'date':
      return includesTime(field, property) ? dateTimeLocalToIso(text) : text
    case 'location': {
      const coords = text.split(',').map((part) => part.trim())
      if (coords.length !== 2 || !coords.every((part) => /^-?\d+(?:\.\d+)?$/.test(part))) return undefined
      const [latitude, longitude] = coords.map(Number)
      return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : undefined
    }
    case 'rich_text':
      try {
        const blocks: unknown = JSON.parse(text)
        return Array.isArray(blocks) ? blocks : undefined
      } catch {
        return undefined
      }
    default: return value
  }
}

/** A proposal's reserved records are visible in that proposal's picker only.
 * Selecting a new ingredient must never issue a detail request against main. */
export function branchRelationLoader(
  detail: BranchDetail, live: LibraryRelationRecordLoader = createLibraryRelationRecordLoader(),
): LibraryRelationRecordLoader {
  function drafts(databaseId: string) {
    return new Map(detail.records.filter((r) => r.databaseId === databaseId && !r.baseVersion)
      .map((r) => [r.dataId, { id: r.dataId, name: r.name }]))
  }
  return {
    async loadPage(databaseId, page = 1) {
      const result = await live.loadPage(databaseId, page)
      const pending = drafts(databaseId)
      const items = result.items.filter((item) => !pending.has(item.id))
      return { ...result, items: page === 1 ? [...pending.values(), ...items] : items }
    },
    async loadSelected(databaseId, ids) {
      const pending = drafts(databaseId)
      const stored = ids.filter((id) => !pending.has(id))
      const resolved = new Map((stored.length ? await live.loadSelected(databaseId, stored) : []).map((record) => [record.id, record]))
      return ids.flatMap((id) => pending.get(id) ?? resolved.get(id) ?? [])
    },
  }
}
