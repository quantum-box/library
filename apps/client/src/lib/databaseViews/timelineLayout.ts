import type { DatabaseRecord } from '../../data/mock'
import type { DatabaseViewTimelineSettings, TimelineScale } from './types'

export const DAY_MS = 86_400_000
export const MIN_DAY = Date.parse('0001-01-01')
export const MAX_DAY = Date.parse('9999-12-31')

export function clampDay(day: number) {
  return Math.max(MIN_DAY, Math.min(day, MAX_DAY))
}

/**
 * Widths for the three preset buttons. Pinching can stop between presets.
 */
export const PX_PER_DAY: Record<TimelineScale, number> = {
  day: 64,
  week: 17,
  month: 5,
}

/** Overlap adjacent intervals slightly so finger jitter doesn't flicker the
 * labels back and forth. The bars always use the exact continuous width. */
export function scaleForWidth(pxPerDay: number, current: TimelineScale): TimelineScale {
  if (pxPerDay >= (current === 'day' ? 39 : 41)) return 'day'
  return pxPerDay >= (current === 'month' ? 9 : 8.5) ? 'week' : 'month'
}

export interface TimelinePosition {
  day: number
  top: number
  pxPerDay: number
}

/** Narrowest a bar may draw, so a same-day record stays clickable at any zoom. */
export const MIN_BAR_WIDTH = 8

export interface TimelineBucket {
  /** UTC midnight the bucket starts at. */
  start: number
  /** Days the bucket spans — variable for months, fixed otherwise. */
  days: number
}

export interface TimelineRange {
  /** UTC midnight of the day the bar starts on. */
  start: number
  /** UTC midnight of the last day the bar covers. */
  end: number
}

export interface TimelineRow extends TimelineRange {
  record: DatabaseRecord
}

export type TimelineAction = 'move' | 'start' | 'end'

/** Same-day bars are valid. A handle may meet but never cross the other end. */
export function moveTimelineRange(range: TimelineRange, action: TimelineAction, days: number): TimelineRange {
  const { start, end } = range
  const delta = Math.max(
    MIN_DAY - (action === 'end' ? end : start),
    Math.min(MAX_DAY - (action === 'start' ? start : end), days * DAY_MS),
  )
  if (action === 'start') return { start: Math.min(end, start + delta), end }
  if (action === 'end') return { start, end: Math.max(start, end + delta) }
  return { start: start + delta, end: end + delta }
}

export interface TimelineLayout {
  rows: TimelineRow[]
  /** Records dropped because their timestamps do not parse. */
  undated: DatabaseRecord[]
  buckets: TimelineBucket[]
  rangeStart: number
  /** Exclusive: the UTC midnight after the last covered day. */
  rangeEnd: number
  pxPerDay: number
  width: number
}

/**
 * Days are counted in UTC rather than the reader's zone so a bar lands on the
 * same column for everyone looking at the same synced view, and so tests do
 * not shift with the machine's timezone.
 */
export function toUtcDayStart(value: string | number | undefined): number | null {
  if (value === undefined) return null
  const time = typeof value === 'number' ? value : new Date(value).getTime()
  if (!Number.isFinite(time)) return null
  return Math.floor(time / DAY_MS) * DAY_MS
}

export function bucketStartFor(dayStart: number, scale: TimelineScale): number {
  if (scale === 'day') return dayStart
  const date = new Date(dayStart)
  if (scale === 'week') {
    // Monday-first, matching the week the axis labels imply.
    const weekday = (date.getUTCDay() + 6) % 7
    return dayStart - weekday * DAY_MS
  }
  return date.setUTCDate(1)
}

export function nextBucketStart(bucketStart: number, scale: TimelineScale): number {
  if (scale === 'day') return bucketStart + DAY_MS
  if (scale === 'week') return bucketStart + 7 * DAY_MS
  const date = new Date(bucketStart)
  return date.setUTCMonth(date.getUTCMonth() + 1, 1)
}

function compareRows(a: TimelineRow, b: TimelineRow): number {
  if (a.start !== b.start) return a.start - b.start
  if (a.end !== b.end) return a.end - b.end
  return a.record.identifier.localeCompare(b.record.identifier)
}

/**
 * Turn records into bars on a shared day axis. `chronological` orders rows by
 * when they start — what a timeline is for — and is skipped when the view
 * carries an explicit sort the reader chose.
 */
export function buildTimelineLayout(
  records: DatabaseRecord[],
  settings: DatabaseViewTimelineSettings,
  options: {
    chronological?: boolean
    /** Missing dates in a schedule never fall back to modification times. */
    dates?: ReadonlyMap<string, TimelineRange>
    /** Limit the axis around the focus day, even for very distant records. */
    focusDay?: number
  } = {}
): TimelineLayout {
  const pxPerDay = PX_PER_DAY[settings.scale] ?? PX_PER_DAY.day
  const rows: TimelineRow[] = []
  const undated: DatabaseRecord[] = []

  for (const record of records) {
    if (options.dates) {
      const dates = options.dates.get(record.id)
      if (dates) rows.push({ record, ...dates })
      else undated.push(record)
      continue
    }
    const start = toUtcDayStart(record[settings.startField])
    const updated = toUtcDayStart(record.updatedAt)
    if (start === null) {
      undated.push(record)
      continue
    }
    rows.push({ record, start, end: Math.max(start, updated ?? start) })
  }

  if (options.chronological) rows.sort(compareRows)

  // A new schedule still needs a usable time axis for its first entry.
  const focus = options.focusDay
  if (rows.length === 0 && !(options.dates && focus !== undefined)) {
    return {
      rows,
      undated,
      buckets: [],
      rangeStart: 0,
      rangeEnd: 0,
      pxPerDay,
      width: 0,
    }
  }

  const firstDay = Math.min(...rows.map((row) => row.start))
  const lastDay = Math.max(...rows.map((row) => row.end))
  // Keep the track bounded. Outliers remain reachable via the row's jump
  // control without materialising thousands of columns between two dates.
  const radius = { day: 100, week: 365, month: 1460 }[settings.scale] * DAY_MS
  const rangeStart = bucketStartFor(clampDay(focus === undefined ? firstDay : focus - radius), settings.scale)
  const until = clampDay(focus === undefined ? Math.min(lastDay, firstDay + 2 * radius) : focus + radius)

  const buckets: TimelineBucket[] = []
  let cursor = rangeStart
  while (cursor <= until) {
    const next = Math.min(MAX_DAY + DAY_MS, nextBucketStart(cursor, settings.scale))
    buckets.push({ start: cursor, days: (next - cursor) / DAY_MS })
    if (!(next > cursor)) break
    cursor = next
  }

  return {
    rows,
    undated,
    buckets,
    rangeStart,
    rangeEnd: cursor,
    pxPerDay,
    width: ((cursor - rangeStart) / DAY_MS) * pxPerDay,
  }
}

/** Left offset of a bar within the track, in pixels. */
export function barOffset(row: TimelineRow, layout: TimelineLayout): number {
  return ((row.start - layout.rangeStart) / DAY_MS) * layout.pxPerDay
}

/** Bar width in pixels — inclusive of the end day, never below `MIN_BAR_WIDTH`. */
export function barWidth(row: TimelineRow, layout: TimelineLayout): number {
  const days = (row.end - row.start) / DAY_MS + 1
  return Math.max(MIN_BAR_WIDTH, days * layout.pxPerDay)
}

/** Relative geometry lets every range follow one change of canvas width. */
export function timelineRangeStyle(range: TimelineRange, layout: TimelineLayout) {
  const span = layout.rangeEnd - layout.rangeStart
  return {
    left: `${(range.start - layout.rangeStart) / span * 100}%`,
    width: `${(range.end - range.start + DAY_MS) / span * 100}%`,
    minWidth: MIN_BAR_WIDTH,
  }
}

/**
 * Where "now" sits on the track, or `null` when today falls outside the range
 * the records cover.
 */
export function todayOffset(layout: TimelineLayout, now: number): number | null {
  if (layout.buckets.length === 0) return null
  const today = toUtcDayStart(now)
  if (today === null || today < layout.rangeStart || today >= layout.rangeEnd) return null
  return ((today - layout.rangeStart) / DAY_MS) * layout.pxPerDay
}
