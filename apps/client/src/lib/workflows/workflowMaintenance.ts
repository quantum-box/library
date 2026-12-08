import type { LibraryDataItem, LibraryProperty, LibrarySelectOption } from '../recordsApi'

/**
 * How a node view checks that a set of linked records (decision records,
 * specs, policies) is still consistent. Every field names a property or option
 * of the repository; nothing here knows any domain vocabulary.
 */
export interface WorkflowMaintenanceSettings {
  /** Select property that carries each record's state. */
  statusPropertyId: string
  /** Relation whose source replaces its target (newer → older). */
  replacesPropertyId: string
  /** States that mean "replaced by a newer record". */
  replacedOptionIds: string[]
  /** States that mean "not decided yet". */
  draftOptionIds: string[]
  /** Days a draft may stay untouched before it is reported. */
  staleDays: number
}

export const DEFAULT_STALE_DAYS = 30

export type MaintenanceIssueKind =
  | 'replacedStatusMissing'
  | 'replacedWithoutSuccessor'
  | 'replaceCycle'
  | 'brokenReference'
  | 'isolated'
  | 'staleDraft'

export interface MaintenanceIssue {
  kind: MaintenanceIssueKind
  /** The record the issue is reported on. */
  recordId: string
  /** Other records involved: the successor, the missing target, the cycle. */
  relatedIds: string[]
}

export const maintenanceIssueKinds: MaintenanceIssueKind[] = [
  'replacedStatusMissing',
  'replaceCycle',
  'brokenReference',
  'replacedWithoutSuccessor',
  'staleDraft',
  'isolated',
]

const matches = (pattern: RegExp, ...values: (string | null | undefined)[]) =>
  values.some((value) => value && pattern.test(value))

const STATUS_NAME = /^(status|state|ステータス|状態|状況)$/i
const REPLACES_NAME = /supersed|replac|置き換|置換|後継/i
const REPLACED_OPTION = /supersed|replaced|deprecated|obsolete|置き換|廃止|非推奨/i
const DRAFT_OPTION = /propos|draft|review|提案|下書き|検討/i

function selectOptions(property: LibraryProperty | undefined): LibrarySelectOption[] {
  return property?.meta?.options ?? []
}

/**
 * Settings with unset fields filled from the repository's own names, so a
 * repository that already says "Status" and "Supersedes" works without setup.
 */
export function resolveMaintenanceSettings(
  value: Partial<WorkflowMaintenanceSettings> | null | undefined,
  properties: LibraryProperty[],
  relationProperties: LibraryProperty[],
): WorkflowMaintenanceSettings {
  const selects = properties.filter((property) => property.typ === 'Select')
  const statusPropertyId = selects.some((property) => property.id === value?.statusPropertyId)
    ? value!.statusPropertyId!
    : selects.find((property) => matches(STATUS_NAME, property.name, property.displayName))?.id ?? ''
  const replacesPropertyId = relationProperties.some((property) => property.id === value?.replacesPropertyId && property.typ === 'Relation')
    ? value!.replacesPropertyId!
    : relationProperties.find((property) => property.typ === 'Relation' && matches(REPLACES_NAME, property.name, property.displayName))?.id ?? ''
  const options = selectOptions(properties.find((property) => property.id === statusPropertyId))
  const known = (ids: string[] | undefined, fallback: RegExp) => {
    const valid = (ids ?? []).filter((id) => options.some((option) => option.id === id))
    return ids && ids.length > 0 && statusPropertyId === value?.statusPropertyId
      ? valid
      : options.filter((option) => matches(fallback, option.key, option.name)).map((option) => option.id)
  }
  return {
    statusPropertyId,
    replacesPropertyId,
    replacedOptionIds: known(value?.replacedOptionIds, REPLACED_OPTION),
    draftOptionIds: known(value?.draftOptionIds, DRAFT_OPTION),
    staleDays: typeof value?.staleDays === 'number' && value.staleDays > 0 ? value.staleDays : DEFAULT_STALE_DAYS,
  }
}

export function normalizeMaintenanceSettings(value: unknown): Partial<WorkflowMaintenanceSettings> {
  if (!value || typeof value !== 'object') return {}
  const input = value as Record<string, unknown>
  const strings = (entry: unknown) => Array.isArray(entry)
    ? [...new Set(entry.filter((item): item is string => typeof item === 'string'))] : undefined
  const result: Partial<WorkflowMaintenanceSettings> = {}
  if (typeof input.statusPropertyId === 'string') result.statusPropertyId = input.statusPropertyId
  if (typeof input.replacesPropertyId === 'string') result.replacesPropertyId = input.replacesPropertyId
  const replaced = strings(input.replacedOptionIds)
  if (replaced) result.replacedOptionIds = replaced
  const draft = strings(input.draftOptionIds)
  if (draft) result.draftOptionIds = draft
  if (typeof input.staleDays === 'number' && input.staleDays > 0) result.staleDays = input.staleDays
  return result
}

export function itemOptionId(item: LibraryDataItem | undefined, propertyId: string): string | undefined {
  if (!item || !propertyId) return undefined
  return item.propertyData.find((entry) => entry.propertyId === propertyId)?.value.optionId ?? undefined
}

function itemDataIds(item: LibraryDataItem, propertyId: string): string[] {
  return [...new Set(item.propertyData.find((entry) => entry.propertyId === propertyId)?.value.dataIds ?? [])]
}

/**
 * Inconsistencies across all loaded records, not only the ones on the canvas.
 * `complete` says every record of the repository is loaded; without it a
 * reference to an unloaded record cannot be told from a broken one.
 */
export function findMaintenanceIssues({
  items, relationProperties, settings, complete, now = Date.now(),
}: {
  items: LibraryDataItem[]
  relationProperties: LibraryProperty[]
  settings: WorkflowMaintenanceSettings
  complete: boolean
  now?: number
}): MaintenanceIssue[] {
  const issues: MaintenanceIssue[] = []
  const ids = new Set(items.map((item) => item.id))
  const replaced = new Set(settings.replacedOptionIds)
  const draft = new Set(settings.draftOptionIds)
  const status = (item: LibraryDataItem) => itemOptionId(item, settings.statusPropertyId)

  // successors.get(old) = the records that replace it.
  const successors = new Map<string, string[]>()
  const replacesOf = new Map<string, string[]>()
  if (settings.replacesPropertyId) {
    for (const item of items) {
      const targets = itemDataIds(item, settings.replacesPropertyId).filter((id) => ids.has(id) && id !== item.id)
      replacesOf.set(item.id, targets)
      for (const target of targets) successors.set(target, [...(successors.get(target) ?? []), item.id])
    }
  }

  if (settings.statusPropertyId && settings.replacesPropertyId && replaced.size > 0) {
    for (const item of items) {
      const by = successors.get(item.id)
      const state = status(item)
      if (by?.length && !(state && replaced.has(state))) {
        issues.push({ kind: 'replacedStatusMissing', recordId: item.id, relatedIds: by })
      }
      if (!by?.length && state && replaced.has(state)) {
        issues.push({ kind: 'replacedWithoutSuccessor', recordId: item.id, relatedIds: [] })
      }
    }
  }

  for (const cycle of findCycles(replacesOf)) {
    issues.push({ kind: 'replaceCycle', recordId: cycle[0], relatedIds: cycle.slice(1) })
  }

  const linked = new Set<string>()
  for (const item of items) {
    for (const property of relationProperties) {
      const targets = itemDataIds(item, property.id).filter((id) => id !== item.id)
      if (targets.length) linked.add(item.id)
      for (const target of targets) {
        if (ids.has(target)) linked.add(target)
        else if (complete) issues.push({ kind: 'brokenReference', recordId: item.id, relatedIds: [target] })
      }
    }
  }

  const staleBefore = now - settings.staleDays * 24 * 60 * 60 * 1000
  for (const item of items) {
    const state = status(item)
    const updated = item.updatedAt ? Date.parse(item.updatedAt) : NaN
    if (state && draft.has(state) && Number.isFinite(updated) && updated < staleBefore) {
      issues.push({ kind: 'staleDraft', recordId: item.id, relatedIds: [] })
    }
    if (relationProperties.length > 0 && !linked.has(item.id)) {
      issues.push({ kind: 'isolated', recordId: item.id, relatedIds: [] })
    }
  }

  const order = new Map(maintenanceIssueKinds.map((kind, index) => [kind, index]))
  return issues.sort((a, b) => order.get(a.kind)! - order.get(b.kind)!)
}

/** Each strongly connected component with more than one record, once. */
function findCycles(graph: Map<string, string[]>): string[][] {
  let index = 0
  const indices = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const cycles: string[][] = []
  const visit = (node: string) => {
    indices.set(node, index)
    low.set(node, index)
    index += 1
    stack.push(node)
    onStack.add(node)
    for (const next of graph.get(node) ?? []) {
      if (!indices.has(next)) {
        visit(next)
        low.set(node, Math.min(low.get(node)!, low.get(next)!))
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node)!, indices.get(next)!))
      }
    }
    if (low.get(node) === indices.get(node)) {
      const component: string[] = []
      let member: string
      do {
        member = stack.pop()!
        onStack.delete(member)
        component.push(member)
      } while (member !== node)
      if (component.length > 1) cycles.push(component.reverse())
    }
  }
  for (const node of graph.keys()) if (!indices.has(node)) visit(node)
  return cycles
}

/** A stable color per option, from the order the property lists them. */
const optionPalette = ['#2563eb', '#16a34a', '#ca8a04', '#9333ea', '#0891b2', '#db2777', '#ea580c', '#4d7c0f']

export function optionColor(options: LibrarySelectOption[], optionId: string | undefined): string | undefined {
  const index = options.findIndex((option) => option.id === optionId)
  return index < 0 ? undefined : optionPalette[index % optionPalette.length]
}
