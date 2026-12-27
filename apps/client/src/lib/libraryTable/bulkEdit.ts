import type { LibraryDataItem, LibraryProperty, LibraryPropertyDataValue } from '../recordsApi'
import { getLibraryDataPropertyValue } from './libraryPropertyFormat'
import { libraryPropertyValueToGraphqlInput } from './libraryPropertyInput'

export function canBulkEdit(field: LibraryProperty) {
  return ['Member', 'Select', 'MultiSelect', 'Date', 'Boolean'].includes(field.typ) ||
    (field.typ === 'Relation' && Boolean(field.meta?.databaseId))
}

/** Freeze the version when selecting. A refreshed listing must never
 * silently authorize overwriting a subsequent change. */
export function selectionRange(
  items: LibraryDataItem[], previous: Map<string, LibraryDataItem>,
  id: string, selected: boolean, anchor?: string,
) {
  const start = items.findIndex((r) => r.id === id)
  if (start < 0) return previous
  const end = items.findIndex((r) => r.id === anchor)
  const next = new Map(previous)
  const range = end < 0 ? [items[start]] : items.slice(Math.min(start, end), Math.max(start, end) + 1)
  for (const item of range) {
    if (!selected) next.delete(item.id)
    else if (item.recordVersion && !next.has(item.id)) next.set(item.id, item)
  }
  return next
}

export function selectLoaded(items: LibraryDataItem[], previous?: Map<string, LibraryDataItem>) {
  return new Map(items.filter((row) => row.recordVersion).map((row) => [row.id, previous?.get(row.id) ?? row]))
}

export interface BatchResult {
  saved: LibraryDataItem[]
  skipped: string[]
  failed: { item: LibraryDataItem, conflict: boolean }[]
  remaining: LibraryDataItem[]
}

export async function editSelected(
  selection: readonly LibraryDataItem[],
  property: LibraryProperty,
  value: LibraryPropertyDataValue,
  write: (patch: LibraryDataItem) => Promise<LibraryDataItem>,
  canWrite: (item: LibraryDataItem) => boolean,
  signal: AbortSignal,
  progress: (n: number) => void,
): Promise<BatchResult> {
  const items = [...new Map(selection.map((item) => [item.id, item])).values()]
  const result: BatchResult = { saved: [], failed: [], skipped: [], remaining: [] }
  const payload = libraryPropertyValueToGraphqlInput(property, value)
  let cursor = 0
  let count = 0
  let denied = false
  async function worker() {
    while (!denied && !signal.aborted && cursor < items.length) {
      const item = items[cursor++]
      if (!canWrite(item) || !item.recordVersion || !canBulkEdit(property) || !payload) {
        result.failed.push({ item, conflict: true })
      } else {
        const before = getLibraryDataPropertyValue(item, property.id)
        if (before && JSON.stringify(libraryPropertyValueToGraphqlInput(property, before)) === JSON.stringify(payload)) {
          result.skipped.push(item.id)
        } else {
          try {
            const saved = await write({ id: item.id, name: item.name, recordVersion: item.recordVersion,
              propertyData: [{ propertyId: property.id, value }] })
            result.saved.push(saved)
          } catch (err) {
            const status = err && typeof err === 'object' && 'status' in err ? err.status : undefined
            result.failed.push({ item, conflict: status === 409 })
            // Stop scheduling further calls after an account or permission error.
            if (status === 401 || status === 403) denied = true
          }
        }
      }
      progress(++count)
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker))
  result.remaining = items.slice(cursor)
  return result
}
