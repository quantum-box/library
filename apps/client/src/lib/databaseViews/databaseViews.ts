import * as Y from 'yjs'
import { normalizeConditions } from './conditions'
import type { DatabaseRecord, Priority, Status } from '../../data/mock'
import type {
  DatabaseViewBoardSettings,
  DatabaseViewDefinition,
  DatabaseViewFilters,
  DatabaseViewSorting,
  DatabaseViewTimelineSettings,
  DatabaseViewType,
  RecordPropertyKey,
  TimelineDateField,
  TimelineScale,
} from './types'
import { t, collator, getActiveLocale, type Locale, type MessageKey } from '../../i18n'
import { setIfChanged } from '../yjs/setIfChanged'

export const ALL_DATABASES_ID = '__all__'

/**
 * Record properties offered by the view settings panel. Labels are message
 * keys so the panel, the table headers, and the sort menu all relabel together
 * when the language changes.
 */
export const RECORD_PROPERTIES: Array<{ id: RecordPropertyKey; labelKey: MessageKey }> = [
  { id: 'identifier', labelKey: 'table.column.id' },
  { id: 'status', labelKey: 'table.column.status' },
  { id: 'priority', labelKey: 'table.column.priority' },
  { id: 'title', labelKey: 'table.column.title' },
  { id: 'assignee', labelKey: 'table.column.assignee' },
  { id: 'labels', labelKey: 'table.column.labels' },
  { id: 'project', labelKey: 'table.column.repository' },
  { id: 'updatedAt', labelKey: 'table.column.updated' },
]

export const DEFAULT_VISIBLE_PROPERTIES: RecordPropertyKey[] = RECORD_PROPERTIES.map(
  (property) => property.id
)

export const DEFAULT_BOARD_VISIBLE_PROPERTIES: RecordPropertyKey[] = [
  'identifier',
  'priority',
  'title',
  'assignee',
  'labels',
]

/**
 * The timeline spends its width on the bars, so the row label only carries
 * what identifies a record at a glance. Dates are read off the axis instead of
 * repeated in the label.
 */
export const DEFAULT_TIMELINE_VISIBLE_PROPERTIES: RecordPropertyKey[] = [
  'identifier',
  'status',
  'priority',
  'title',
  'assignee',
]

const DEFAULT_FILTERS: DatabaseViewFilters = {
  search: '',
  labels: [],
}

const DEFAULT_BOARD: DatabaseViewBoardSettings = {
  compact: false,
}

const DEFAULT_TIMELINE: DatabaseViewTimelineSettings = {
  startField: 'createdAt',
  scale: 'day',
}

const TIMELINE_DATE_FIELDS: TimelineDateField[] = ['createdAt', 'updatedAt']
const TIMELINE_SCALES: TimelineScale[] = ['day', 'week', 'month']

export function isTimelineDateField(value: unknown): value is TimelineDateField {
  return TIMELINE_DATE_FIELDS.includes(value as TimelineDateField)
}

export function isTimelineScale(value: unknown): value is TimelineScale {
  return TIMELINE_SCALES.includes(value as TimelineScale)
}

const PROPERTY_SET = new Set(RECORD_PROPERTIES.map((property) => property.id))

export function getDatabaseViewScopeId(databaseId: string | undefined): string {
  return databaseId || ALL_DATABASES_ID
}

export function isRecordPropertyKey(value: string | undefined): value is RecordPropertyKey {
  return Boolean(value && PROPERTY_SET.has(value as RecordPropertyKey))
}

export function getDefaultDatabaseViewId(
  databaseId: string,
  type: DatabaseViewType
): string {
  return `${databaseId}:${type}`
}

export function getDefaultWorkflowCanvasKey(databaseId: string): string {
  return databaseId === ALL_DATABASES_ID ? 'all' : databaseId
}

/**
 * The views a database starts with. Only the table is seeded: a board, a
 * workflow or a timeline is a choice about how to read the data, so the user
 * adds the ones they want from the view tabs instead of finding four half-used
 * views waiting for them.
 */
export function getDefaultDatabaseViews(databaseId: string): DatabaseViewDefinition[] {
  const now = '2026-01-01T00:00:00.000Z'
  return [
    {
      id: getDefaultDatabaseViewId(databaseId, 'table'),
      databaseId,
      name: 'Table',
      type: 'table',
      filters: { ...DEFAULT_FILTERS },
      sorting: null,
      visibleProperties: DEFAULT_VISIBLE_PROPERTIES,
      board: { ...DEFAULT_BOARD },
      timeline: { ...DEFAULT_TIMELINE },
      workflowCanvasKey: getDefaultWorkflowCanvasKey(databaseId),
      order: 0,
      createdAt: now,
      updatedAt: now,
    },
  ]
}

function parseJson<T>(value: string | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

function normalizeFilters(value: Partial<DatabaseViewFilters> | undefined): DatabaseViewFilters {
  const conditions = normalizeConditions(value?.conditions)
  const entries = Object.entries(value?.options ?? {})
    .filter(([, id]) => typeof id === 'string' && id)
    .sort(([a], [b]) => a.localeCompare(b))
  return {
    search: typeof value?.search === 'string' ? value.search : '',
    ...(entries.length ? { options: Object.fromEntries(entries) } : {}),
    ...(conditions.length ? { conditions } : {}),
    ...(conditions.length > 1 && value?.matchAny ? { matchAny: true } : {}),
    status: value?.status,
    priority: value?.priority,
    assignee: value?.assignee,
    labels: Array.isArray(value?.labels)
      ? value.labels.filter((label): label is string => typeof label === 'string')
      : [],
    project: value?.project,
  }
}

function normalizeSorting(value: DatabaseViewSorting | null | undefined): DatabaseViewSorting | null {
  if (!value || !isRecordPropertyKey(value.id)) return null
  return { id: value.id, desc: Boolean(value.desc) }
}

function defaultVisibleProperties(type: DatabaseViewType): RecordPropertyKey[] {
  if (type === 'board') return DEFAULT_BOARD_VISIBLE_PROPERTIES
  if (type === 'timeline') return DEFAULT_TIMELINE_VISIBLE_PROPERTIES
  return DEFAULT_VISIBLE_PROPERTIES
}

function normalizeTimeline(
  value: Partial<DatabaseViewTimelineSettings> | undefined
): DatabaseViewTimelineSettings {
  const start = typeof value?.startPropertyId === 'string' && value.startPropertyId
  const end = typeof value?.endPropertyId === 'string' && value.endPropertyId
  return {
    ...(start ? { startPropertyId: start } : {}),
    ...(start && end && end !== start ? { endPropertyId: end } : {}),
    startField: isTimelineDateField(value?.startField)
      ? value.startField
      : DEFAULT_TIMELINE.startField,
    scale: isTimelineScale(value?.scale) ? value.scale : DEFAULT_TIMELINE.scale,
  }
}

function normalizeVisibleProperties(value: unknown, type: DatabaseViewType): RecordPropertyKey[] {
  const fallback = defaultVisibleProperties(type)
  if (!Array.isArray(value)) return fallback
  const normalized = value.filter(
    (property): property is RecordPropertyKey =>
      typeof property === 'string' && isRecordPropertyKey(property)
  )
  return normalized.length > 0 ? normalized : fallback
}

type DatabaseViewInput = Omit<Partial<DatabaseViewDefinition>, 'filters' | 'timeline'> &
  Pick<DatabaseViewDefinition, 'id' | 'databaseId'> & {
    filters?: Partial<DatabaseViewFilters>
    timeline?: Partial<DatabaseViewTimelineSettings>
  }

export function normalizeDatabaseView(input: DatabaseViewInput): DatabaseViewDefinition {
  const type: DatabaseViewType = isDatabaseViewType(input.type) ? input.type : 'table'
  const now = new Date().toISOString()
  const name = input.name?.trim()
  const legacyNodeName = !input.shared && type === 'workflow' && (name === 'Workflow' || name === 'New Workflow')

  return {
    ...(input.shared ? { shared: input.shared } : input.layout ? { layout: input.layout } : {}),
    id: input.id,
    databaseId: input.databaseId,
    name: legacyNodeName ? t('viewTabs.workflow') : name || (type === 'workflow' ? t('viewTabs.workflow') : type[0].toUpperCase() + type.slice(1)),
    type,
    filters: normalizeFilters(input.filters),
    sorting: normalizeSorting(input.sorting),
    visibleProperties: normalizeVisibleProperties(input.visibleProperties, type),
    board: {
      compact: Boolean(input.board?.compact),
      ...(typeof input.board?.showEmpty === 'boolean' ? { showEmpty: input.board.showEmpty } : {}),
      ...(typeof input.board?.groupPropertyId === 'string' && input.board.groupPropertyId
        ? { groupPropertyId: input.board.groupPropertyId }
        : {}),
    },
    timeline: normalizeTimeline(input.timeline),
    workflowCanvasKey:
      input.workflowCanvasKey ||
      (type === 'workflow'
        ? `view:${input.databaseId}:${input.id}`
        : getDefaultWorkflowCanvasKey(input.databaseId)),
    order: typeof input.order === 'number' ? input.order : 0,
    createdAt: input.createdAt || now,
    updatedAt: input.updatedAt || now,
  }
}

export function ymapToDatabaseView(ymap: Y.Map<string>): DatabaseViewDefinition {
  const type = ymap.get('type') as DatabaseViewType | undefined
  return normalizeDatabaseView({
    id: (ymap.get('id') as string) ?? '',
    databaseId: (ymap.get('databaseId') as string) ?? ALL_DATABASES_ID,
    name: ymap.get('name') as string | undefined,
    type,
    filters: parseJson<Partial<DatabaseViewFilters>>(
      ymap.get('filters') as string | undefined,
      {}
    ),
    sorting: parseJson<DatabaseViewSorting | null>(
      ymap.get('sorting') as string | undefined,
      null
    ),
    visibleProperties: parseJson<RecordPropertyKey[]>(
      ymap.get('visibleProperties') as string | undefined,
      defaultVisibleProperties(type ?? 'table')
    ),
    board: parseJson<DatabaseViewBoardSettings>(ymap.get('board') as string | undefined, DEFAULT_BOARD),
    timeline: parseJson<Partial<DatabaseViewTimelineSettings>>(
      ymap.get('timeline') as string | undefined,
      DEFAULT_TIMELINE
    ),
    workflowCanvasKey: ymap.get('workflowCanvasKey') as string | undefined,
    order: Number(ymap.get('order') ?? 0),
    createdAt: ymap.get('createdAt') as string | undefined,
    updatedAt: ymap.get('updatedAt') as string | undefined,
  })
}

export function writeDatabaseViewToYMap(ymap: Y.Map<string>, view: DatabaseViewDefinition) {
  const normalized = normalizeDatabaseView(view)
  setIfChanged(ymap, 'id', normalized.id)
  setIfChanged(ymap, 'databaseId', normalized.databaseId)
  setIfChanged(ymap, 'name', normalized.name)
  setIfChanged(ymap, 'type', normalized.type)
  setIfChanged(ymap, 'filters', JSON.stringify(normalized.filters))
  setIfChanged(ymap, 'sorting', JSON.stringify(normalized.sorting))
  setIfChanged(ymap, 'visibleProperties', JSON.stringify(normalized.visibleProperties))
  setIfChanged(ymap, 'board', JSON.stringify(normalized.board))
  setIfChanged(ymap, 'timeline', JSON.stringify(normalized.timeline))
  setIfChanged(ymap, 'workflowCanvasKey', normalized.workflowCanvasKey)
  setIfChanged(ymap, 'order', String(normalized.order))
  setIfChanged(ymap, 'createdAt', normalized.createdAt)
  setIfChanged(ymap, 'updatedAt', normalized.updatedAt)
}

function includesText(value: string, search: string) {
  return value.toLowerCase().includes(search)
}

export function recordFilterCount(filters: DatabaseViewFilters) {
  return [filters.status, filters.priority, filters.assignee, filters.project].filter(Boolean).length +
    filters.labels.length
}

export function filterRecordsForDatabaseView(
  records: DatabaseRecord[],
  view: DatabaseViewDefinition
): DatabaseRecord[] {
  const filters = view.filters
  const search = filters.search.trim().toLowerCase()

  return records.filter((record) => {
    if (filters.status && record.status !== filters.status) return false
    if (filters.priority && record.priority !== filters.priority) return false
    if (filters.assignee && (record.assignee ?? '') !== filters.assignee) return false
    if (filters.project && record.project !== filters.project) return false
    if (
      filters.labels.length > 0 &&
      !filters.labels.every((label) => record.labels.includes(label))
    ) {
      return false
    }
    if (!search) return true

    return (
      includesText(record.identifier, search) ||
      includesText(record.title, search) ||
      includesText(record.description, search) ||
      includesText(record.project, search) ||
      includesText(record.assignee ?? '', search) ||
      record.labels.some((label) => includesText(label, search))
    )
  })
}

function getRecordPropertyValue(record: DatabaseRecord, property: RecordPropertyKey): string {
  const value = record[property]
  if (Array.isArray(value)) return value.join(', ')
  return value ?? ''
}

/**
 * Sorting what the reader sees, so it follows the reading language rather than
 * a fixed one: kana, accents, and digit runs all order differently. `locale`
 * is a parameter rather than read from the module so callers that memoize the
 * result have it in their dependency list and re-sort when the language
 * changes.
 */
export function sortRecordsForDatabaseView(
  records: DatabaseRecord[],
  view: DatabaseViewDefinition,
  locale: Locale = getActiveLocale()
): DatabaseRecord[] {
  if (!view.sorting) return records
  const { id, desc } = view.sorting
  const compare = collator(locale)
  return [...records].sort((a, b) => {
    const result = compare.compare(getRecordPropertyValue(a, id), getRecordPropertyValue(b, id))
    return desc ? -result : result
  })
}

const DATABASE_VIEW_TYPES: DatabaseViewType[] = ['table', 'list', 'board', 'workflow', 'timeline']

export function isDatabaseViewType(value: string | undefined): value is DatabaseViewType {
  return DATABASE_VIEW_TYPES.includes(value as DatabaseViewType)
}

export function resolveDatabaseViewFromParam(
  views: DatabaseViewDefinition[],
  scopeId: string,
  param: string | undefined
): DatabaseViewDefinition | undefined {
  if (!param) {
    return views.find((view) => view.id === getDefaultDatabaseViewId(scopeId, 'table'))
  }
  if (isDatabaseViewType(param)) {
    // Only the table view is seeded, so a ?view=board link — a shortcut, a
    // legacy URL, a bookmark — has to reach the board the user added rather
    // than a canonical id that no longer exists.
    return (
      views.find((view) => view.id === getDefaultDatabaseViewId(scopeId, param)) ??
      views.find((view) => !view.shared && view.type === param)
    )
  }
  return (
    views.find((view) => view.id === param) ??
    views.find((view) => view.id.endsWith(`:${param}`))
  )
}

export function databaseViewUrlParam(view: DatabaseViewDefinition): string | undefined {
  for (const type of DATABASE_VIEW_TYPES) {
    if (view.id === getDefaultDatabaseViewId(view.databaseId, type)) {
      return type === 'table' ? undefined : type
    }
  }
  const suffix = view.id.split(':').at(-1)
  return suffix || view.id
}

export function createDatabaseViewId(databaseId: string, type: DatabaseViewType): string {
  const suffix =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${databaseId}:${type}:${suffix}`
}

export function createNewDatabaseView(
  databaseId: string,
  type: DatabaseViewType,
  order: number,
  name?: string
): DatabaseViewDefinition {
  const id = createDatabaseViewId(databaseId, type)
  const now = new Date().toISOString()
  return normalizeDatabaseView({
    id,
    databaseId,
    name: name || (type === 'workflow' || type === 'list'
      ? t(`viewTabs.${type}`)
      : t('viewTabs.newNamed', { type: t(`viewTabs.${type}`) })),
    type,
    filters: { ...DEFAULT_FILTERS },
    sorting: null,
    visibleProperties: defaultVisibleProperties(type),
    board: { ...DEFAULT_BOARD },
    timeline: { ...DEFAULT_TIMELINE },
    workflowCanvasKey:
      type === 'workflow' ? `view:${databaseId}:${id}` : getDefaultWorkflowCanvasKey(databaseId),
    order,
    createdAt: now,
    updatedAt: now,
  })
}

export function createViewFromLegacySearch(
  view: DatabaseViewDefinition,
  legacy: { status?: Status; sort?: string; desc?: boolean }
): DatabaseViewDefinition {
  const next = normalizeDatabaseView(view)
  if (legacy.status) {
    next.filters = { ...next.filters, status: legacy.status }
  }
  if (isRecordPropertyKey(legacy.sort)) {
    next.sorting = { id: legacy.sort, desc: legacy.desc ?? false }
  }
  return next
}

export type { Priority, Status }
