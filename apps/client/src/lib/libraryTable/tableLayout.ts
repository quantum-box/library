import { appKitConfig, namespacedKey } from '../../app/kitConfig'
import { isOwnerField } from '../databaseViews/presentation'
import type { LibraryProperty } from '../recordsApi'
import { getBodyProperty } from './bodyProperty'

/**
 * Personal views keep the saved arrangement on the reader's device. Shared
 * views include the same settings in their repository view definition.
 * Changes to either stay in the tab's draft until the reader saves the view.
 */
export interface LibraryTableLayout {
  summary?: SummaryColumn
  /** Property ids, in display order. Ids absent here fall in after them. */
  order: string[]
  /** Property ids hidden from the table. The name column cannot be hidden. */
  hidden: string[]
  /** Column width in pixels, by property id (or `name` / `updatedAt`). */
  widths: Record<string, number>
  hierarchy?: boolean
  showUpdatedAt?: boolean
  sort?: { id: string; desc: boolean }
}

export interface SummaryColumn {
  databaseId: string
  relationId: string
  groupId?: string
  completeId?: string
}

export function summaryColumn(value?: SummaryColumn): SummaryColumn | undefined {
  if (!value?.databaseId || !value.relationId || typeof value.databaseId !== 'string' || typeof value.relationId !== 'string') return
  const { databaseId, relationId, groupId, completeId } = value
  return {
    databaseId, relationId,
    ...(typeof groupId === 'string' && groupId ? {
      groupId, ...(typeof completeId === 'string' && completeId ? { completeId } : {}),
    } : {}),
  }
}

export const emptyTableLayout: LibraryTableLayout = { order: [], hidden: [], widths: {} }

/** Lists already show the parent in the tree and the body under the title.
 * Start with a short set of fields, keeping the repository's display order.
 * The reader can show any other property from the same visibility menu. */
export function defaultListLayout(properties: LibraryProperty[]): LibraryTableLayout {
  const body = getBodyProperty(properties)
  const fields = properties.filter((p) => p.id !== body?.id && p.typ !== 'Parent')
  const compact = new Set(['Select', 'MultiSelect', 'Date', 'Boolean'])
  const visible = new Set([
    ...fields.filter((p) => p.typ === 'Member'),
    ...fields.filter((p) => compact.has(p.typ)),
    ...fields.filter((p) => p.typ !== 'Member' && !compact.has(p.typ)),
  ].slice(0, 5))
  const hidden = properties.filter((p) => p !== body && !visible.has(p)).map((p) => p.id)
  return { ...emptyTableLayout, hidden }
}

/**
 * What a board's cards show. Until the reader picks, that is the parent and
 * the owner. Picking records the order of every property, which is how a
 * choice is told apart from the table defaults that earlier versions stored
 * in `hidden` when only a sort was set. Properties added after the choice
 * stay off the cards.
 */
export function boardLayout(properties: LibraryProperty[], layout: LibraryTableLayout, showOwner = true): LibraryTableLayout {
  const owner = showOwner ? properties.find(isOwnerField) : undefined
  const picked = new Set(layout.order)
  const hidden = properties
    .filter((p) => layout.order.length ? !picked.has(p.id) || layout.hidden.includes(p.id) : p !== owner && p.typ !== 'Parent')
    .map((p) => p.id)
  return { ...layout, hidden }
}

/** Timelines created before the column picker had only the name. A sort can
 * already have stored table defaults, so opt in by id, as on board cards. */
export function timelineColumnLayout(properties: LibraryProperty[], layout: LibraryTableLayout): LibraryTableLayout {
  const visible = new Set(layout.order)
  for (const id of layout.hidden) visible.delete(id)
  const hidden = properties.filter((p) => !visible.has(p.id)).map((p) => p.id)
  return { ...layout, hidden, showUpdatedAt: layout.showUpdatedAt ?? false }
}

export const NAME_COLUMN_ID = 'name'
export const UPDATED_COLUMN_ID = 'updatedAt'

export function tableLayoutStorageKey(org: string, repo: string, viewId?: string): string {
  // The original table is also used without an explicit view id.
  const suffix = viewId && !viewId.endsWith(':table') ? `:${viewId}` : ''
  return namespacedKey(
    appKitConfig.storage.tableLayoutKeyPrefix,
    `${org.toLowerCase()}/${repo.toLowerCase()}${suffix}`,
  )
}

/** Read the old Name-only preference until this view has a set of pins. */
export function readPinnedColumns(raw: string | null, legacyNamePin: string | null): Set<string> {
  if (raw !== null) {
    try {
      const ids: unknown = JSON.parse(raw)
      if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) return new Set(ids)
    } catch {
      // An unreadable preference should not prevent the table from opening.
    }
  }
  return new Set(legacyNamePin === 'false' ? [] : [NAME_COLUMN_ID])
}

export function parseTableLayout(value: unknown): LibraryTableLayout {
  if (!value || typeof value !== 'object') return emptyTableLayout
  const parsed = value as Partial<LibraryTableLayout>
  return {
    order: Array.isArray(parsed.order) ? parsed.order.filter((id) => typeof id === 'string') : [],
    hidden: Array.isArray(parsed.hidden)
      ? parsed.hidden.filter((id) => typeof id === 'string')
      : [],
    widths:
      parsed.widths && typeof parsed.widths === 'object'
        ? Object.fromEntries(
            Object.entries(parsed.widths).filter(
              (entry): entry is [string, number] => typeof entry[1] === 'number',
            ),
          )
        : {},
    ...(parsed.summary ? { summary: summaryColumn(parsed.summary) } : {}),
    ...(parsed.hierarchy === true ? { hierarchy: true } : {}),
    ...(typeof parsed.showUpdatedAt === 'boolean' ? { showUpdatedAt: parsed.showUpdatedAt } : {}),
    ...(typeof parsed.sort?.id === 'string'
      ? { sort: { id: parsed.sort.id, desc: parsed.sort.desc === true } } : {}),
  }
}

/** What a column is worth before anyone drags its edge. */
function defaultColumnWidth(property: LibraryProperty): number {
  if (property.typ === 'Markdown' || property.typ === 'Html' || property.typ === 'RichText') return 260
  if (property.typ === 'Boolean') return 96
  if (property.typ === 'Id') return 128
  if (property.typ === 'Date') return property.meta?.includeTime ? 196 : 144
  if (property.typ === 'Select') return 136
  if (property.typ === 'Member') return 176
  return 140
}

/** `name` and `updatedAt` are columns of every table rather than Properties. */
export function columnWidth(layout: LibraryTableLayout, column: LibraryProperty | 'name' | 'updatedAt'): number {
  if (column === 'name') return layout.widths.name ?? 300
  if (column === 'updatedAt') return layout.widths.updatedAt ?? 104
  return layout.widths[column.id] ?? defaultColumnWidth(column)
}

/**
 * Whether two arrangements look the same, so undoing a change by hand leaves
 * nothing to save. Moving a column records the order of every property, and
 * toggling the updated date or resizing a column can record a value equal to
 * the default, so these are compared as shown rather than as stored.
 */
export function sameTableLayout(
  properties: LibraryProperty[], list: boolean, a: LibraryTableLayout, b: LibraryTableLayout,
  timeline = false,
): boolean {
  const key = (value: LibraryTableLayout) => {
    const { hidden, summary, hierarchy, sort } = parseTableLayout(value)
    const ordered = orderedProperties(properties, value)
    const order = ordered.map((property) => property.id)
    // The timeline's automatic name width depends on the viewport.
    const widths = (['name', 'updatedAt', ...ordered] as const).map((column) =>
      timeline && column === 'name' ? value.widths.name : columnWidth(value, column))
    return JSON.stringify([order, [...hidden].sort(), widths,
      summary, hierarchy, showsUpdatedAt(visibleProperties(properties, value), value, list), sort])
  }
  return key(a) === key(b)
}

function readStoredLayout(key: string): LibraryTableLayout {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? parseTableLayout(JSON.parse(raw)) : emptyTableLayout
  } catch {
    // A private window, cleared site data, or a half-written entry: the table
    // opens in the repository's own order rather than refusing to open.
    return emptyTableLayout
  }
}

export function loadTableLayout(org: string, repo: string, viewId?: string): LibraryTableLayout {
  if (typeof window === 'undefined') return emptyTableLayout
  return readStoredLayout(tableLayoutStorageKey(org, repo, viewId))
}

export function saveTableLayout(org: string, repo: string, layout: LibraryTableLayout, viewId?: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(tableLayoutStorageKey(org, repo, viewId), JSON.stringify(layout))
  } catch {
    // Storage being unavailable costs the arrangement, not the table.
  }
}

export function copyTableLayout(org: string, repo: string, fromId: string, toId: string) {
  const layout = loadTableLayout(org, repo, fromId)
  // Leave automatic layouts responsive to new repository properties.
  if (layout !== emptyTableLayout) saveTableLayout(org, repo, layout, toId)
  if (typeof window === 'undefined') return
  try {
    const source = tableLayoutStorageKey(org, repo, fromId)
    const target = tableLayoutStorageKey(org, repo, toId)
    const pins = window.localStorage.getItem(`${source}:pinned-columns`)
    const legacy = window.localStorage.getItem(`${source}:pin-name`)
    if (pins !== null || legacy !== null) {
      window.localStorage.setItem(`${target}:pinned-columns`, JSON.stringify([...readPinnedColumns(pins, legacy)]))
    }
  } catch {
    // Copying a view still works without access to local storage.
  }
}

export function clearTableLayout(org: string, repo: string, viewId: string) {
  if (typeof window === 'undefined') return
  try {
    const key = tableLayoutStorageKey(org, repo, viewId)
    window.localStorage.removeItem(key)
    window.localStorage.removeItem(`${key}:pin-name`)
    window.localStorage.removeItem(`${key}:pinned-columns`)
  } catch {
    // Deleting a view still works without access to local storage.
  }
}

/**
 * The repository's Properties in the reader's order.
 *
 * A Property the layout has never seen -- one added since the arrangement was
 * saved -- goes to the end rather than disappearing, and an id in the layout
 * whose Property is gone is dropped.
 */
export function orderedProperties(
  properties: LibraryProperty[],
  layout: LibraryTableLayout,
): LibraryProperty[] {
  const byId = new Map(properties.map((property) => [property.id, property]))
  const ordered: LibraryProperty[] = []
  for (const id of layout.order) {
    const property = byId.get(id)
    if (property) {
      ordered.push(property)
      byId.delete(id)
    }
  }
  for (const property of properties) {
    if (byId.has(property.id)) ordered.push(property)
  }
  return ordered
}

/** The visible subset, in order. */
export function visibleProperties(
  properties: LibraryProperty[],
  layout: LibraryTableLayout,
): LibraryProperty[] {
  const hidden = new Set(layout.hidden)
  return orderedProperties(properties, layout).filter((property) => !hidden.has(property.id))
}

/**
 * An unlabeled second date in a list is easy to mistake for a property's
 * value. Keep it for documents and let an explicit choice take priority.
 */
export function showsUpdatedAt(shown: LibraryProperty[], layout: LibraryTableLayout, list: boolean): boolean {
  return layout.showUpdatedAt ?? (!list || !shown.some((property) => property.typ === 'Date'))
}

/**
 * Move `movedId` to where `overId` sits, in the order the reader is looking
 * at. The full order is rewritten from that arrangement, so an id the layout
 * had never recorded is now recorded in its right place.
 */
export function reorderProperties(
  properties: LibraryProperty[],
  layout: LibraryTableLayout,
  movedId: string,
  overId: string,
): LibraryTableLayout {
  if (movedId === overId) return layout
  const ids = orderedProperties(properties, layout).map((property) => property.id)
  const from = ids.indexOf(movedId)
  const to = ids.indexOf(overId)
  if (from === -1 || to === -1) return layout
  ids.splice(to, 0, ...ids.splice(from, 1))
  return { ...layout, order: ids }
}

export function togglePropertyHidden(layout: LibraryTableLayout, propertyId: string): LibraryTableLayout {
  const hidden = layout.hidden.includes(propertyId)
    ? layout.hidden.filter((id) => id !== propertyId)
    : [...layout.hidden, propertyId]
  return { ...layout, hidden }
}

export function setColumnWidth(
  layout: LibraryTableLayout,
  columnId: string,
  width: number,
): LibraryTableLayout {
  const rounded = Math.round(width)
  if (!Number.isFinite(rounded) || rounded <= 0) return layout
  return { ...layout, widths: { ...layout.widths, [columnId]: rounded } }
}

/** Forget the arrangement: back to the repository's own order, all shown. */
export function resetTableLayout(layout: LibraryTableLayout): LibraryTableLayout {
  return layout.order.length === 0 && layout.hidden.length === 0 && Object.keys(layout.widths).length === 0 && layout.showUpdatedAt === undefined
    ? layout
    : { ...emptyTableLayout, hierarchy: layout.hierarchy, sort: layout.sort, summary: layout.summary }
}
