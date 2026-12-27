import { filterOperators, type ViewCondition } from './types'
import type { LibraryDataItem, LibraryListFilter, LibraryProperty, LibraryPropertyDataValue } from '../recordsApi'

type Operator = ViewCondition['op']
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\p{Cc}/u.test(value)
export const isPeriod = (op: Operator) => op === 'currentPeriod' || op === 'nextPeriod'
export const takesValues = (op: Operator) => op === 'is' || op === 'isNot'
export const isRelative = ({ op }: ViewCondition) =>
  isPeriod(op) || ['today', 'overdue', 'thisWeek', 'nextWeek'].includes(op)
export const supportsListing = ({ typ }: LibraryProperty) =>
  !['Html', 'Markdown', 'RichText', 'Formula', 'Rollup'].includes(typ)

export function operatorsFor(property: LibraryProperty): Operator[] {
  const operators: Operator[] = []
  switch (property.typ) {
    case 'Member': operators.push('me', 'is', 'isNot'); break
    case 'Relation': operators.push('is', 'isNot', 'currentPeriod', 'nextPeriod'); break
    case 'Select': case 'Boolean': case 'MultiSelect': operators.push('is', 'isNot'); break
    case 'Date': operators.push('today', 'thisWeek', 'nextWeek', 'overdue'); break
  }
  if (supportsListing(property)) operators.push('empty', 'notEmpty')
  return operators
}

/** Keep ids only. Presets must never contain a resolved reader, date, relation title or search term. */
export function normalizeConditions(input?: ViewCondition[]): ViewCondition[] {
  if (!Array.isArray(input)) return []
  const result: ViewCondition[] = []
  let periods = 0
  for (const item of input) {
    if (!item || !isId(item.propertyId) || !filterOperators.includes(item.op)) continue
    const { propertyId, op, startId, endId } = item
    if (takesValues(op)) {
      const values = Array.isArray(item.values) ? [...new Set(item.values.filter(isId))].slice(0, 64) : []
      if (values.length) result.push({ propertyId, op, values })
    } else if (isPeriod(op)) {
      if (isId(startId) && isId(endId) && periods++ < 4) result.push({ propertyId, op, startId, endId })
    } else {
      result.push({ propertyId, op })
    }
    if (result.length === 32) break
  }
  return result
}

export function propertyDefault(field: LibraryProperty, id: string): LibraryPropertyDataValue | undefined {
  switch (field.typ) {
    case 'Select': return field.meta?.options?.some((o) => o.id === id) ? { optionId: id } : undefined
    case 'MultiSelect': return field.meta?.options?.some((o) => o.id === id) ? { optionIds: [id] } : undefined
    case 'Member': return id === 'unassigned' ? undefined : { member: id }
    case 'Boolean': return id === 'true' || id === 'false' ? { boolean: id === 'true' } : undefined
    case 'Relation': return { dataIds: [id], databaseId: field.meta?.databaseId }
    case 'Date': return { date: id }
  }
}

/** Explicit values (e.g. a board lane) win. Do not guess between alternatives or empty periods. */
export function inheritConditions(
  properties: LibraryProperty[],
  options: readonly LibraryListFilter[],
  conditions: readonly ViewCondition[],
  matchAny: boolean,
  resolved: string[][] | undefined,
  explicit: LibraryDataItem['propertyData'],
): LibraryDataItem['propertyData'] {
  const defaults = new Map<string, string | null>()
  const put = (propertyId: string, value: string | null) => {
    if (defaults.has(propertyId) && defaults.get(propertyId) !== value) defaults.set(propertyId, null)
    else defaults.set(propertyId, value)
  }
  for (const { propertyId, value } of options) put(propertyId, value)
  if (!matchAny || conditions.length === 1) {
    conditions.forEach(({ propertyId, op, values }, i) => {
      if (op === 'empty') put(propertyId, null)
      if (!isPeriod(op) && !['is', 'today', 'me'].includes(op)) return
      const ids = op === 'is' ? values : resolved?.[i]
      if (ids?.length === 1) put(propertyId, ids[0])
    })
  }
  const result = [...explicit]
  for (const [propertyId, id] of defaults) {
    if (!id || result.some((p) => p.propertyId === propertyId)) continue
    const field = properties.find((p) => p.id === propertyId)
    const value = field && propertyDefault(field, id)
    if (value) result.push({ propertyId, value })
  }
  return result
}
