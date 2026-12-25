import { dateTimeFormatter, formatDateTime, type Locale } from '../../i18n'
import type { Status } from '../../data/mock'
import { getLibraryDataPropertyValue, propertyValueDisplayText } from '../libraryTable/libraryPropertyFormat'
import type { LibraryDataItem, LibraryProperty, LibrarySelectOption } from '../recordsApi'

const tones = ['#64748b', '#2563eb', '#b77909', '#128458', '#8b5cf6', '#cf4141', '#0d8797']

export const statusTone: Record<Status, string> = {
  backlog: tones[0], todo: tones[0], in_progress: tones[1],
  in_review: tones[2], done: tones[3], cancelled: tones[5],
}

function matches(property: LibraryProperty, names: RegExp) {
  return names.test(property.name.trim()) || names.test(property.displayName?.trim() ?? '')
}

export function isStatusField(property: LibraryProperty) {
  return matches(property, /^(status|state|状態|ステータス)$/i)
}

export function isOwnerField(property: LibraryProperty) {
  return matches(property, /^(assignee|owner|担当者?)$/i)
}

export function displayValue(item: LibraryDataItem, field?: LibraryProperty) {
  const value = field && getLibraryDataPropertyValue(item, field.id)
  return field && value ? propertyValueDisplayText(field, value) : undefined
}

/** Repository options are user-defined. Keep their actual names and colors
 * even when there is no equivalent status in the shared record model. */
export function statusOption(item: LibraryDataItem, field?: LibraryProperty) {
  const value = field && getLibraryDataPropertyValue(item, field.id)
  if (!field || !value) return null
  const option = field.meta?.options?.find((candidate) => candidate.id === value.optionId)
  const name = option?.name || option?.key || propertyValueDisplayText(field, value)
  if (!name) return null
  return { name, tone: option ? optionTone(field, option) : undefined }
}

export function optionTone(property: LibraryProperty, option: LibrarySelectOption) {
  const index = property.meta?.options?.findIndex((candidate) => candidate.id === option.id) ?? 0
  return toneFor(option.key || option.name || option.id, index)
}

/** The color of an option named `label` at `index` among its siblings. */
export function toneFor(label: string, index: number) {
  const key = label.toLowerCase().replace(/[ -]/g, '_')
  if (Object.hasOwn(statusTone, key)) return statusTone[key as Status]
  if (key === 'urgent' || key === 'high') return tones[5]
  if (key === 'medium') return tones[1]
  if (key === 'low') return tones[0]
  return tones[Math.max(0, index) % tones.length]
}

export function tint(color: string, percent: number) {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`
}

export function dateLabel(locale: Locale, value: number) {
  return formatDateTime(locale, value, {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
  }) ?? ''
}

export function shortRangeLabel(locale: Locale, start: number, end: number) {
  const crossesYear = new Date(start).getUTCFullYear() !== new Date(end).getUTCFullYear()
  const formatter = dateTimeFormatter(locale, {
    ...(crossesYear ? { year: 'numeric' } : {}),
    month: 'numeric', day: 'numeric', timeZone: 'UTC',
  })
  return start === end ? formatter.format(start) : formatter.formatRange(start, end)
}
