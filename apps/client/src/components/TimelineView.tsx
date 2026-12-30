import {
  memo, useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, FileText, LocateFixed, RefreshCw } from 'lucide-react'
import type { DatabaseRecord } from '../data/mock'
import {
  DAY_MS, PX_PER_DAY, buildTimelineLayout, clampDay, scaleForWidth, todayOffset,
  type TimelineBucket, type TimelinePosition, type TimelineRow,
} from '../lib/databaseViews/timelineLayout'
import {
  calendarDay, readSchedule, scheduleDates, scheduleFields, setSchedule,
} from '../lib/databaseViews/timelineProperties'
import type {
  DatabaseViewTimelineSettings, RecordPropertyKey, TimelineScale,
} from '../lib/databaseViews/types'
import { formatDateTime, useI18n } from '../i18n'
import { useIsMobileViewport } from '../lib/ui/useIsMobileViewport'
import { useTimelineColumns, type TimelineColumnOptions } from '../lib/databaseViews/useTimelineColumns'
import { useTimelinePointer } from '../lib/databaseViews/useTimelinePointer'
import { useTimelineZoom, type TimelineAnchor } from '../lib/databaseViews/useTimelineZoom'
import { TimelineBar } from './TimelineBar'
import { TimelineColumnHeaders, TimelineFields } from './TimelineColumns'
import { dateLabel, displayValue, isOwnerField, isStatusField, statusOption } from '../lib/databaseViews/presentation'
import { AddSchedule, DateJump, EditSchedule, TimelineDates, type RepositorySchedule } from './TimelineDates'

export { TimelineBar } from './TimelineBar'

const HEADER_HEIGHT = 42
const ROW_HEIGHT = 44
const scales: TimelineScale[] = ['day', 'week', 'month']
const focusOffset = (days: number) => Math.floor(days * 0.4)
const arrowStyle = 'inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

function alignZoom(element: HTMLElement, anchor: TimelineAnchor, rangeStart: number, dayWidth: number) {
  const start = rangeStart / DAY_MS
  element.scrollLeft = (anchor.day - start) * dayWidth - anchor.offset
  // Rounded scroll positions at midnight can put the cursor on the previous
  // date. Prefer the adjacent pixel on the day of the original hit.
  const actual = start + (element.scrollLeft + anchor.offset) / dayWidth
  const difference = Math.floor(anchor.day) - Math.floor(actual)
  if (Math.abs(difference) === 1) element.scrollLeft += difference
}

function subscribeToClock(refresh: () => void) {
  const timer = window.setInterval(refresh, 60_000)
  return () => window.clearInterval(timer)
}
const utcToday = () => Math.floor(Date.now() / DAY_MS) * DAY_MS
const localToday = () => calendarDay(new Date().toISOString()) ?? utcToday()

interface TimelineViewProps {
  records: DatabaseRecord[]
  selectedRecordId: string | null
  onSelectRecord: (record: DatabaseRecord) => void
  settings: DatabaseViewTimelineSettings
  onSettingsChange?: (settings: DatabaseViewTimelineSettings) => void
  visibleProperties?: RecordPropertyKey[]
  preserveOrder?: boolean
  schedule?: RepositorySchedule
  columns?: TimelineColumnOptions
  viewId?: string
  positions?: Map<string, TimelinePosition>
}

function initialFocus(rows: TimelineRow[], today: number, days: number) {
  if (!rows.length) return today
  const first = Math.min(...rows.map((row) => row.start))
  const last = Math.max(...rows.map((row) => row.end))
  const offset = focusOffset(days)
  if (last - first < (days - 2) * DAY_MS) return first + Math.max(0, offset - 1) * DAY_MS
  return today >= first && today <= last + DAY_MS ? today : first + offset * DAY_MS
}

export function TimelineView({
  records, selectedRecordId, onSelectRecord, settings, onSettingsChange,
  visibleProperties, preserveOrder, schedule, columns: columnOptions, viewId, positions,
}: TimelineViewProps) {
  const { t, locale } = useI18n()
  const isMobile = useIsMobileViewport()
  const fields = useMemo(
    () => scheduleFields(schedule?.properties ?? [], settings),
    [schedule?.properties, settings],
  )
  const missingField = !!schedule && !!settings.startPropertyId && !fields
  const items = useMemo(() => new Map(schedule?.items.map((item) => [item.id, item])), [schedule?.items])
  const status = schedule?.properties.find(isStatusField)
  const owner = schedule?.properties.find(isOwnerField)
  const dates = useMemo(() => {
    if (missingField) return new Map()
    return schedule && fields ? scheduleDates(schedule.items, fields) : undefined
  }, [fields, missingField, schedule])
  const today = useSyncExternalStore(subscribeToClock, fields ? localToday : utcToday)
  const track = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const previewWidth = useRef<number | null>(null)
  const zoomAnchor = useRef<TimelineAnchor | null>(null)
  const revealId = useRef<string | null>(null)
  const [viewport, setViewport] = useState(0)
  const columns = useTimelineColumns(viewport, isMobile, columnOptions)
  const { labelWidth } = columns
  const width = Math.max(0, viewport - labelWidth)
  const source = JSON.stringify([viewId, settings.startField, settings.startPropertyId, settings.endPropertyId])
  const [position, setPosition] = useState<{ source: string; day: number } | null>(null)
  const [reading, setReading] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(true)
  // The shared setting describes the tick interval. Like the scroll position,
  // the precise magnification belongs to this reader and viewport.
  const [zoom, setZoom] = useState(() => {
    const saved = positions?.get(source)?.pxPerDay
    const width = saved && scaleForWidth(saved, settings.scale) === settings.scale ? saved : PX_PER_DAY[settings.scale]
    return { source, savedScale: settings.scale, scale: settings.scale, width }
  })
  if (zoom.source !== source || zoom.savedScale !== settings.scale) {
    setZoom({ source, savedScale: settings.scale, scale: settings.scale, width: PX_PER_DAY[settings.scale] })
  }
  const { scale, width: dayWidth } = zoom
  const days = Math.max(1, Math.floor(width / dayWidth))

  const axis = useMemo(() => buildTimelineLayout(records, { ...settings, scale }, {
    chronological: !preserveOrder, dates, focusDay: position?.day ?? (fields ? today : undefined),
  }), [dates, fields, position, preserveOrder, records, scale, settings, today])
  const layout = useMemo(() => ({
    ...axis, pxPerDay: dayWidth, width: (axis.rangeEnd - axis.rangeStart) / DAY_MS * dayWidth,
  }), [axis, dayWidth])
  const rows = useMemo(() => layout.rows.map((row) => {
    const item = items.get(row.record.id)
    const assignee = item && owner ? displayValue(item, owner) : undefined
    return {
      row, item,
      record: assignee ? { ...row.record, assignee } : row.record,
      option: item ? statusOption(item, status) : undefined,
      label: row.start === row.end ? dateLabel(locale, row.start)
        : [dateLabel(locale, row.start), dateLabel(locale, row.end)].join(' – '),
    }
  }), [items, layout.rows, locale, owner, status])
  const todayLeft = todayOffset(layout, today)
  const pointer = useTimelinePointer(track, labelWidth, layout, previewWidth)
  const hasAxis = layout.buckets.length > 0
  const isVisible = (key: RecordPropertyKey) => !visibleProperties || visibleProperties.includes(key)
  const currentDay = reading ?? position?.day ?? layout.rows[0]?.start ?? today
  const monthTitle = formatDateTime(locale, currentDay, {
    year: 'numeric', month: 'long', timeZone: 'UTC',
  }) ?? ''

  useLayoutEffect(() => {
    const element = track.current
    if (!element) return
    const measure = () => setViewport(element.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasAxis])

  // Reset only the axis when changing date fields. In particular, keep the
  // field picker mounted so start and end can be chosen in one interaction.
  if ((position && position.source !== source) || (!position && width && hasAxis)) {
    setPosition(width && hasAxis ? {
      source, day: positions?.get(source)?.day ?? initialFocus(layout.rows, today, days),
    } : null)
    setReading(null)
  }

  function go(day: number) {
    setReading(null)
    setPosition({ source, day: clampDay(day) })
  }

  const canZoom = hasAxis && !missingField && !!onSettingsChange
  useTimelineZoom(track, canZoom, source, pointer, (nextWidth, anchor, finished) => {
    const next = scaleForWidth(nextWidth, scale)
    const commit = finished && next !== settings.scale
    if (finished && nextWidth === dayWidth && previewWidth.current === null && !commit) return
    const left = anchor.day - anchor.offset / nextWidth
    const visible = width / nextWidth
    const rebase = next !== scale || left < layout.rangeStart / DAY_MS + 2 ||
      left + visible > layout.rangeEnd / DAY_MS - 2

    // The grid and bars are proportional to the canvas. Between tick changes
    // resize it directly, without rendering all rows and editors on each frame.
    if (!finished && !rebase && canvas.current && track.current && width) {
      previewWidth.current = nextWidth
      canvas.current.style.width = `${labelWidth + (layout.rangeEnd - layout.rangeStart) / DAY_MS * nextWidth}px`
      alignZoom(track.current, anchor, layout.rangeStart, nextWidth)
      return
    }

    setZoom({ source, savedScale: finished ? next : settings.scale, scale: next, width: nextWidth })
    if (width) {
      zoomAnchor.current = anchor
      const focus = clampDay((Math.round(left) + focusOffset(Math.floor(visible))) * DAY_MS)
      if (rebase) go(focus)
      else setReading(focus)
    }
    // A single pinch can cross several intervals and reverse direction.
    // Only the interval where it settles belongs in the shared view.
    if (commit) onSettingsChange?.({ ...settings, scale: next })
  })

  useLayoutEffect(() => {
    const element = track.current
    if (element && hasAxis) element.scrollTop = positions?.get(source)?.top ?? 0
  }, [hasAxis, positions, source])

  // Apply a pinch anchor once. Buttons, resizes and explicit jumps retain
  // the usual reading position, and free scrolling never snaps back.
  const alignTrack = useEffectEvent(() => {
    const anchor = zoomAnchor.current
    zoomAnchor.current = null
    const element = track.current
    if (!element) return
    previewWidth.current = null
    if (canvas.current) canvas.current.style.width = `${labelWidth + layout.width}px`
    if (anchor) {
      alignZoom(element, anchor, layout.rangeStart, dayWidth)
    } else {
      element.scrollLeft = ((currentDay - layout.rangeStart) / DAY_MS - focusOffset(days)) * dayWidth
    }
    positions?.set(source, { day: currentDay, top: element.scrollTop, pxPerDay: dayWidth })
  })
  useLayoutEffect(() => {
    if (position && viewport && hasAxis) alignTrack()
  }, [zoom, layout.rangeStart, position, viewport, columns.fields.length, hasAxis, canZoom])

  function readTrack(element: HTMLDivElement) {
    if (previewWidth.current !== null || !width || !hasAxis || !position) return
    const day = clampDay(layout.rangeStart + (Math.round(element.scrollLeft / dayWidth) + focusOffset(days)) * DAY_MS)
    positions?.set(source, { day, top: element.scrollTop, pxPerDay: dayWidth })
    if (currentDay === day) return
    setReading(day)
    if (element.scrollLeft < dayWidth * 2 || element.scrollLeft + width > layout.width - dayWidth * 2) go(day)
  }

  // Moving the divider should expose or cover dates smoothly. Re-read
  // the existing scroll position instead of snapping by a whole day.
  const readVisibleDays = useEffectEvent(() => {
    if (track.current) readTrack(track.current)
  })
  useLayoutEffect(() => { readVisibleDays() }, [days])

  const leftDay = currentDay - focusOffset(days) * DAY_MS
  const rightDay = leftDay + Math.ceil(width / dayWidth) * DAY_MS
  function reveal(start: number | null) {
    if (start !== null && (start < leftDay || start >= rightDay)) go(start)
  }

  const revealEdited = useEffectEvent((start: number) => reveal(start))
  useLayoutEffect(() => {
    const element = track.current
    if (!element || !revealId.current) return
    const index = layout.rows.findIndex((row) => row.record.id === revealId.current)
    if (index < 0) return
    revealId.current = null
    revealEdited(layout.rows[index].start)
    const top = index * ROW_HEIGHT
    const bottom = top + ROW_HEIGHT + HEADER_HEIGHT
    if (top < element.scrollTop) element.scrollTop = top
    else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight
  }, [layout.rows])

  function shift(direction: number) {
    const step = scale === 'day' ? 7 : scale === 'week' ? 28 : 90
    go(currentDay + direction * Math.min(days, step) * DAY_MS)
  }

  const editDates = useCallback<NonNullable<RepositorySchedule['onEdit']>>((previous, next) => {
    if (fields && readSchedule(next, fields).start !== null) revealId.current = previous.id
    schedule?.onEdit?.(previous, next)
  }, [fields, schedule])

  function editAction(record: DatabaseRecord, showLabel = false) {
    const item = items.get(record.id)
    if (!item || !fields || !schedule?.onEdit || schedule.creating?.(item.id)) return null
    return <EditSchedule item={item} fields={fields} showLabel={showLabel} onEdit={editDates} />
  }

  return (
    <div data-testid="timeline-view" className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2.5 md:px-5 md:py-3.5">
        <div className="flex items-center gap-1">
          <h2 className="mr-2 min-w-24 whitespace-nowrap text-lg font-semibold md:text-xl tabular-nums tracking-tight">
            {hasAxis ? <DateJump day={currentDay} title={monthTitle} onGo={go} /> : monthTitle}
          </h2>
          {hasAxis && <>
            <button type="button" aria-label={t('common.previous')} className={arrowStyle + ' border border-border'} onClick={() => shift(-1)}>
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <button type="button" aria-label={t('common.next')} className={arrowStyle + ' border border-border'} onClick={() => shift(1)}>
              <ChevronRight className="size-4" aria-hidden />
            </button>
            <button type="button" className="h-8 rounded-md border border-border px-3 text-xs font-medium hover:bg-muted"
              data-testid="timeline-today-button" onClick={() => go(today)}>{t('timeline.today')}</button>
          </>}
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-2 max-md:w-full">
          {schedule && onSettingsChange && (
            <TimelineDates properties={schedule.properties} fields={fields} settings={settings}
              addField={schedule.addField} onChange={onSettingsChange} />
          )}
          <div role="group" aria-label={t('timeline.scaleLabel')}
            className="ml-auto inline-flex h-8 shrink-0 items-center gap-0.5 rounded-md border border-border bg-surface p-0.5">
            {scales.map((value) => (
              <button key={value} type="button" data-testid={`timeline-scale-${value}`} aria-pressed={value === scale}
                disabled={!onSettingsChange}
                className={`h-full min-w-9 rounded px-2.5 text-xs font-medium transition-colors disabled:opacity-60 ${value === scale
                  ? 'bg-selected text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
                onClick={() => {
                  setZoom({ source, savedScale: value, scale: value, width: PX_PER_DAY[value] })
                  if (settings.scale !== value) onSettingsChange?.({ ...settings, scale: value })
                }}>
                {t(`timeline.scale.${value}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div ref={track} className="min-h-0 flex-1 overflow-auto overscroll-contain" data-testid="timeline-scroller"
        style={{ touchAction: canZoom ? 'pan-x pan-y' : undefined }}
        onScroll={(event) => readTrack(event.currentTarget)}>
        {missingField ? (
          <p className="px-5 py-6 text-sm text-muted-foreground" role="status">{t('timeline.missingField')}</p>
        ) : !hasAxis ? (
          <div className="flex items-center justify-center gap-2 px-5 py-8 text-sm text-muted-foreground">
            <CalendarDays className="size-4" aria-hidden />{t('timeline.empty')}
          </div>
        ) : (
          <div ref={canvas} style={{ width: labelWidth + layout.width }}>
            <div className="relative isolate">
              <div className="sticky top-0 z-30 flex border-b border-border bg-background" style={{ height: HEADER_HEIGHT }}>
                <TimelineColumnHeaders columns={columns} pointer={pointer} />
                <TimelineTicks buckets={layout.buckets} scale={scale} compact={dayWidth < 54} today={today} />
              </div>
              <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 flex" style={{ left: labelWidth, top: HEADER_HEIGHT }}>
                <TimelineGrid buckets={layout.buckets} scale={scale} />
              </div>
              {todayLeft !== null && (
                <div data-testid="timeline-today" aria-hidden className="pointer-events-none absolute bottom-0 w-px bg-primary"
                  style={{ left: `calc(${labelWidth}px + (100% - ${labelWidth}px) * ${(todayLeft + dayWidth / 2) / layout.width})`, top: HEADER_HEIGHT }} />
              )}
              {rows.map(({ row, item, record: barRecord, label, option }) => {
                const { record } = row
                const selected = record.id === selectedRecordId
                const offscreen = width > 0 && position !== null &&
                  (row.end < leftDay || row.start >= rightDay)
                const creating = schedule?.creating?.(record.id)
                const saving = creating || schedule?.pending?.has(record.id)
                return (
                  <div key={record.id} aria-busy={saving || undefined} data-testid={`timeline-row-${record.id}`}
                    className={`group/row relative flex border-b border-border/70 hover:bg-muted/25 ${selected ? 'bg-selected' : ''}`}
                    style={{ height: ROW_HEIGHT }}>
                    <div className="sticky left-0 z-20 flex h-full shrink-0 bg-background group-hover/row:bg-surface-hover"
                      style={{ width: labelWidth }}>
                      <div className="flex shrink-0 items-center gap-1 border-r border-border pl-3 pr-1"
                        style={{ width: columns.nameWidth }}>
                        <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium hover:underline" title={record.title}
                          onClick={() => onSelectRecord(record)}>
                          {saving
                            ? <RefreshCw className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
                            : columns.nameWidth >= 160 && <FileText className="size-4 shrink-0 text-subtle-foreground max-md:hidden" aria-hidden />}
                          <span className="truncate">{isVisible('title') ? record.title : record.identifier}</span>
                        </button>
                        {offscreen && <button type="button" aria-label={t('timeline.jump')} title={label} className={arrowStyle} onClick={() => go(row.start)}>
                          <LocateFixed className="size-3.5" aria-hidden />
                        </button>}
                        {editAction(record)}
                      </div>
                      {item && <TimelineFields columns={columns} item={item} relationLoader={columnOptions?.relationLoader} />}
                    </div>
                    <div className="relative h-full flex-1 overflow-clip">
                      {row.end >= layout.rangeStart && row.start < layout.rangeEnd && (
                        <TimelineBar record={barRecord} row={row} pointer={pointer}
                          leftDay={leftDay} viewportWidth={width}
                          statusOption={option} layout={layout} labelWidth={labelWidth} label={label} selected={selected}
                          showAssignee={isVisible('assignee')} showTitle={isVisible('title')} showStatus={isVisible('status')}
                          onSelect={() => onSelectRecord(record)}
                          resizable={Boolean(fields?.end)}
                          onMove={!creating && item && fields && schedule?.onEdit ? (next) => {
                            const singleDay = readSchedule(item, fields).end === null && next.start === next.end
                            if (next.end < leftDay || next.start >= rightDay) go(next.start)
                            schedule.onEdit?.(item, setSchedule(item, fields, next.start, singleDay ? null : next.end))
                          } : undefined} />
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            {fields && schedule?.onAdd && (
              <AddSchedule adding={schedule.adding} fields={fields} layout={layout} defaultDay={currentDay} labelWidth={labelWidth} pointer={pointer}
                onAdd={(name, values) => {
                  reveal(calendarDay(values[0]?.value.date))
                  return schedule.onAdd!(name, values)
                }} />
            )}
          </div>
        )}
        {!missingField && layout.undated.length > 0 && (
          <div className="sticky left-0 w-full border-b border-border">
            <button type="button" className="flex h-10 w-full items-center gap-2 bg-surface px-4 text-xs font-medium text-muted-foreground hover:bg-muted"
              aria-expanded={expanded} data-testid="timeline-undated" onClick={() => setExpanded(!expanded)}>
              <ChevronRight className={`size-4 ${expanded ? 'rotate-90' : ''}`} aria-hidden />
              {t('timeline.undated', { count: layout.undated.length })}
            </button>
            {expanded && layout.undated.map((record) => {
              const item = items.get(record.id)
              const showFields = item && columns.fields.length > 0
              return (
                <div key={record.id} className="group/row flex h-11 items-stretch border-t border-border/60">
                  <div className={showFields ? 'flex shrink-0' : 'flex min-w-0 flex-1'} style={{ width: showFields ? labelWidth : undefined }}>
                    <button type="button" title={record.title} onClick={() => onSelectRecord(record)}
                      className={`shrink-0 truncate px-4 text-left text-sm hover:underline ${showFields ? 'border-r border-border' : ''}`}
                      style={{ width: showFields ? columns.nameWidth : '100%' }}>{record.title}</button>
                    {showFields && <TimelineFields columns={columns} item={item} relationLoader={columnOptions?.relationLoader} />}
                  </div>
                  <div className="ml-auto flex shrink-0 items-center px-2">{editAction(record, !showFields || width >= 160)}</div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

// Flex the existing cells with the track. Formatting hundreds of dates on
// every pinch frame is expensive, and rounded pixel widths drift apart.
const TimelineGrid = memo(function TimelineGrid({ buckets, scale }: { buckets: TimelineBucket[]; scale: TimelineScale }) {
  return buckets.map((bucket) => (
    <div key={bucket.start} className={`border-r border-border/50 ${scale === 'day' && [0, 6].includes(new Date(bucket.start).getUTCDay()) ? 'bg-muted/40' : ''}`}
      style={{ flex: bucket.days }} />
  ))
})

const TimelineTicks = memo(function TimelineTicks({ buckets, scale, compact, today }: {
  buckets: TimelineBucket[]
  scale: TimelineScale
  compact: boolean
  today: number
}) {
  const { locale } = useI18n()
  return buckets.map((bucket, index) => {
    const date = new Date(bucket.start)
    const daily = scale === 'day'
    const containsToday = bucket.start <= today && today < bucket.start + bucket.days * DAY_MS
    const first = index === 0 || date.getUTCDate() === 1
    const label = formatDateTime(locale, date, {
      timeZone: 'UTC', ...(scale === 'month' ? { year: 'numeric', month: 'short' } : {
        day: 'numeric', ...(!daily || (first && !compact) ? { month: 'short' } : {}),
      }),
    })
    return (
      <div key={bucket.start} className={`flex min-w-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap border-r border-border/60 text-xs tabular-nums ${containsToday ? 'font-semibold text-primary' : 'text-muted-foreground'}`}
        style={{ flex: bucket.days }} title={dateLabel(locale, bucket.start)}>
        <span className={containsToday && daily ? 'inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1 text-primary-foreground' : ''}>{label}</span>
        {daily && !first && !compact && <span className="text-2xs">{formatDateTime(locale, date, { weekday: 'narrow', timeZone: 'UTC' })}</span>}
      </div>
    )
  })
})
