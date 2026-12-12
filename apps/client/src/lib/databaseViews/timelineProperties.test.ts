import { describe, expect, it } from 'vitest'
import type { LibraryDataItem, LibraryProperty } from '../recordsApi'
import { normalizeDatabaseView } from './databaseViews'
import { DAY_MS, MAX_DAY, MIN_DAY, bucketStartFor, moveTimelineRange, nextBucketStart } from './timelineLayout'
import { calendarDay, readSchedule, scheduleDates, scheduleFields, setSchedule } from './timelineProperties'

const [start, end]: LibraryProperty[] = [
  { id: 'a', name: 'From', typ: 'Date' },
  { id: 'b', name: 'To', typ: 'Date' },
]
const fields = { start, end }
const today = Date.UTC(2026, 11, 12)
const tomorrow = today + DAY_MS
const item: LibraryDataItem = { id: 'r', name: 'Release', updatedAt: '2026-12-11', propertyData: [] }
describe('timeline schedules', () => {
  it('preserves stable property ids but never writes a missing, duplicate or changed-type column', () => {
    const view = normalizeDatabaseView({
      id: 'timeline', databaseId: 'repo', type: 'timeline',
      timeline: { startPropertyId: 'a', endPropertyId: 'b' },
    })
    expect(scheduleFields([start, end], view.timeline)).toEqual(fields)
    expect(scheduleFields([start], view.timeline)).toBeNull()
    expect(scheduleFields([start, { ...end, typ: 'String' }], view.timeline)).toBeNull()
    expect(scheduleFields([start], { ...view.timeline, endPropertyId: 'a' })?.end).toBeUndefined()
  })

  it('keeps records without schedule dates out of the activity track', () => {
    expect(scheduleDates([item], fields).size).toBe(0)
    const next = setSchedule(item, fields, today, null)
    expect(scheduleDates([next], fields).get('r')).toEqual({ start: today, end: today })
    expect(readSchedule(setSchedule(next, fields, null, null), fields)).toEqual({ start: null, end: null })
    expect(scheduleDates([setSchedule(next, fields, tomorrow, today)], fields).size).toBe(0)
    expect(calendarDay('2026-02-29')).toBeNull()
    expect(calendarDay('2028-02-29')).toBe(Date.UTC(2028, 1, 29))
  })

  it('preserves local time and sub-second precision on date edits', () => {
    const date = new Date(2026, 11, 12, 15, 27, 4, 123)
    const next = setSchedule({ ...item, propertyData: [{ propertyId: 'a', value: { date: date.toISOString() } }] },
      fields, tomorrow, null)
    expect(next.propertyData[0].value.date).toBe(new Date(2026, 11, 13, 15, 27, 4, 123).toISOString())
    expect(readSchedule(next, fields).start).toBe(tomorrow)
  })

  it('keeps early years and boundary drags within four-digit date inputs', () => {
    expect(calendarDay('0000-12-31')).toBeNull()
    expect(calendarDay('0001-01-01')).toBe(MIN_DAY)
    expect(bucketStartFor(MIN_DAY + 5 * DAY_MS, 'month')).toBe(MIN_DAY)
    expect(nextBucketStart(MIN_DAY, 'month')).toBe(MIN_DAY + 31 * DAY_MS)
    const first = { start: MIN_DAY, end: MIN_DAY + 2 * DAY_MS }
    expect(moveTimelineRange(first, 'move', -4)).toEqual(first)
    expect(moveTimelineRange(first, 'start', -2)).toEqual(first)
    const last = { start: MAX_DAY - 2 * DAY_MS, end: MAX_DAY }
    expect(moveTimelineRange(last, 'end', 10)).toEqual(last)
    expect(moveTimelineRange(last, 'move', 1)).toEqual(last)
  })

  it('moves both dates together and clamps crossing handles to one day', () => {
    const range = { start: today, end: tomorrow }
    expect(moveTimelineRange(range, 'move', -1)).toEqual({ start: today - DAY_MS, end: today })
    expect(moveTimelineRange(range, 'start', 5)).toEqual({ start: tomorrow, end: tomorrow })
    expect(moveTimelineRange(range, 'end', -5)).toEqual({ start: today, end: today })
  })
})
