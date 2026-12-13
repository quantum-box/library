import type { LibraryDataItem, LibraryProperty } from '../recordsApi'
import { dateTimeLocalInputValue, isDateTimeValue } from '../propertyDateFormat'
import { getLibraryDataPropertyValue } from '../libraryTable/libraryPropertyFormat'
import { mergeLibraryDataProperty } from '../libraryTable/libraryPropertyInput'
import type { DatabaseViewTimelineSettings } from './types'
import type { TimelineRange } from './timelineLayout'

export type ScheduleFields = { start: LibraryProperty; end?: LibraryProperty }

export function scheduleFields(properties: LibraryProperty[], settings: DatabaseViewTimelineSettings): ScheduleFields | null {
  const start = properties.find((p) => p.typ === 'Date' && p.id === settings.startPropertyId)
  const end = properties.find((p) => p.typ === 'Date' && p.id === settings.endPropertyId)
  if (!start || (settings.endPropertyId && !end)) return null
  return { start, end: end !== start ? end : undefined }
}

export function isoDay(day: number) {
  return new Date(day).toISOString().slice(0, 10)
}

/** Calendar dates need no timezone conversion. For instants, match the date
 * displayed in the table, then use whole UTC days for the grid arithmetic. */
export function calendarDay(value: string | undefined): number | null {
  if (!value) return null
  const date = isDateTimeValue(value) ? dateTimeLocalInputValue(value).split('T')[0] : value
  if (date.startsWith('0000-') || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const day = Date.parse(date)
  return Number.isFinite(day) && isoDay(day) === date ? day : null
}

export function readSchedule(item: LibraryDataItem, fields: ScheduleFields) {
  const start = calendarDay(getLibraryDataPropertyValue(item, fields.start.id)?.date)
  const end = fields.end ? calendarDay(getLibraryDataPropertyValue(item, fields.end.id)?.date) : null
  return { start, end }
}

export function scheduleDates(items: LibraryDataItem[], fields: ScheduleFields) {
  const dates = new Map<string, TimelineRange>()
  for (const item of items) {
    const { start, end } = readSchedule(item, fields)
    if (start !== null && (end === null || end >= start)) {
      dates.set(item.id, { start, end: end ?? start })
    }
  }
  return dates
}

function changeDay(item: LibraryDataItem, property: LibraryProperty, day: number | null) {
  const current = getLibraryDataPropertyValue(item, property.id)?.date
  if (calendarDay(current) === day) return item
  let date = day === null ? '' : isoDay(day)
  if (day !== null && isDateTimeValue(current) && current && calendarDay(current) !== null) {
    // Keep the existing wall time, including seconds, across DST changes.
    const instant = new Date(current)
    const next = new Date(day)
    instant.setFullYear(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate())
    date = instant.toISOString()
  }
  return mergeLibraryDataProperty(item, property.id, { date })
}

export function setSchedule(
  item: LibraryDataItem,
  fields: ScheduleFields,
  start: number | null,
  end: number | null,
): LibraryDataItem {
  const next = changeDay(item, fields.start, start)
  return fields.end ? changeDay(next, fields.end, end) : next
}
