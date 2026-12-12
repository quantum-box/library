import {
  useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, FileText, LocateFixed, RefreshCw } from 'lucide-react'
import type { DatabaseRecord } from '../data/mock'
import {
  DAY_MS, PX_PER_DAY, buildTimelineLayout, clampDay, todayOffset, type TimelineRow,
} from '../lib/databaseViews/timelineLayout'
import {
  calendarDay, readSchedule, scheduleDates, scheduleFields, setSchedule,
} from '../lib/databaseViews/timelineProperties'
import type {
  DatabaseViewTimelineSettings, RecordPropertyKey, TimelineScale,
} from '../lib/databaseViews/types'
import { formatDateTime, useI18n } from '../i18n'
import { useIsMobileViewport } from '../lib/ui/useIsMobileViewport'
import { useTimelinePointer } from '../lib/databaseViews/useTimelinePointer'
import { TimelineBar } from './TimelineBar'
import { dateLabel, displayValue, isOwnerField, isStatusField, statusOption } from '../lib/databaseViews/presentation'
import { AddSchedule, DateJump, EditSchedule, TimelineDates, type RepositorySchedule } from './TimelineDates'

export { TimelineBar } from './TimelineBar'

const HEADER_HEIGHT = 42
const ROW_HEIGHT = 44
const scales: TimelineScale[] = ['day', 'week', 'month']
const arrowStyle = 'inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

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
  viewId?: string
  positions?: Map<string, { day: number; top: number }>
}

function initialFocus(rows: TimelineRow[], today: number, days: number) {
  if (!rows.length) return today
  const first = Math.min(...rows.map((row) => row.start))
  const last = Math.max(...rows.map((row) => row.end))
  const offset = Math.floor(days * 0.4)
  if (last - first < (days - 2) * DAY_MS) return first + Math.max(0, offset - 1) * DAY_MS
  return today >= first && today <= last + DAY_MS ? today : first + offset * DAY_MS
}

export function TimelineView({
  records, selectedRecordId, onSelectRecord, settings, onSettingsChange,
  visibleProperties, preserveOrder, schedule, viewId, positions,
}: TimelineViewProps) {
  const { t, locale } = useI18n()
  const isMobile = useIsMobileViewport()
  const labelWidth = isMobile ? 144 : 252
  const { scale } = settings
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
  const revealId = useRef<string | null>(null)
  const [width, setWidth] = useState(0)
  const source = JSON.stringify([viewId, settings.startField, settings.startPropertyId, settings.endPropertyId])
  const [position, setPosition] = useState<{ source: string; day: number } | null>(null)
  const [reading, setReading] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(true)
  const dayWidth = PX_PER_DAY[scale]
  const days = Math.max(1, Math.floor(width / dayWidth))

  const layout = useMemo(() => buildTimelineLayout(records, settings, {
    chronological: !preserveOrder, dates, focusDay: position?.day ?? (fields ? today : undefined),
  }), [dates, fields, position, preserveOrder, records, settings, today])
  const todayLeft = todayOffset(layout, today)
  const pointer = useTimelinePointer(track, labelWidth, layout)
  const hasAxis = layout.buckets.length > 0
  const isVisible = (key: RecordPropertyKey) => !visibleProperties || visibleProperties.includes(key)
  const currentDay = reading ?? position?.day ?? layout.rows[0]?.start ?? today
  const monthTitle = formatDateTime(locale, currentDay, {
    year: 'numeric', month: 'long', timeZone: 'UTC',
  }) ?? ''

  useLayoutEffect(() => {
    const element = track.current
    if (!element) return
    const measure = () => setWidth(Math.max(0, element.clientWidth - labelWidth))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [labelWidth, hasAxis])

  // Reset only the axis when changing date fields. In particular, keep the
  // field picker mounted so start and end can be chosen in one interaction.
  if ((position && position.source !== source) || (!position && width && hasAxis)) {
    setPosition(width && hasAxis ? {
      source, day: positions?.get(source)?.day ?? initialFocus(layout.rows, today, days),
    } : null)
    setReading(null)
  }

  // Recenter on zoom, resize and explicit jumps. Free scrolling updates the
  // heading but must never snap the reader back to the initial position.
  const alignTrack = useEffectEvent(() => {
    if (track.current) {
      track.current.scrollLeft = ((currentDay - layout.rangeStart) / DAY_MS - Math.floor(days * 0.4)) * dayWidth
    }
  })
  useLayoutEffect(() => {
    if (position && width && hasAxis) alignTrack()
  }, [dayWidth, days, layout.rangeStart, position, width, hasAxis])

  useLayoutEffect(() => {
    const element = track.current
    if (element && hasAxis) element.scrollTop = positions?.get(source)?.top ?? 0
  }, [hasAxis, positions, source])

  useLayoutEffect(() => {
    const element = track.current
    if (!element || !revealId.current) return
    const index = layout.rows.findIndex((row) => row.record.id === revealId.current)
    if (index < 0) return
    revealId.current = null
    const top = index * ROW_HEIGHT
    const bottom = top + ROW_HEIGHT + HEADER_HEIGHT
    if (top < element.scrollTop) element.scrollTop = top
    else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight
  }, [layout.rows])

  function go(day: number) {
    setReading(null)
    setPosition({ source, day: clampDay(day) })
  }

  function shift(direction: number) {
    const step = scale === 'day' ? 7 : scale === 'week' ? 28 : 90
    go(currentDay + direction * Math.min(days, step) * DAY_MS)
  }

  const leftDay = currentDay - Math.floor(days * 0.4) * DAY_MS
  const rightDay = leftDay + Math.ceil(width / dayWidth) * DAY_MS
  function reveal(start: number | null) {
    if (start !== null && (start < leftDay || start >= rightDay)) go(start)
  }

  function editAction(record: DatabaseRecord, showLabel = false) {
    const item = items.get(record.id)
    if (!item || !fields || !schedule?.onEdit || schedule.creating?.(item.id)) return null
    return <EditSchedule item={item} fields={fields} showLabel={showLabel} onEdit={(previous, next) => {
      const { start } = readSchedule(next, fields)
      if (showLabel && start !== null) revealId.current = record.id
      reveal(start)
      schedule.onEdit?.(previous, next)
    }} />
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
                onClick={() => { if (scale !== value) onSettingsChange?.({ ...settings, scale: value }) }}>
                {t(`timeline.scale.${value}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div ref={track} className="min-h-0 flex-1 overflow-auto overscroll-contain" data-testid="timeline-scroller"
        onScroll={(event) => {
          const element = event.currentTarget
          if (!width || !hasAxis || !position) return
          const day = clampDay(layout.rangeStart + (Math.round(element.scrollLeft / dayWidth) + Math.floor(days * 0.4)) * DAY_MS)
          positions?.set(source, { day, top: element.scrollTop })
          if (currentDay === day) return
          setReading(day)
          if (element.scrollLeft < dayWidth * 2 || element.scrollLeft + width > layout.width - dayWidth * 2) go(day)
        }}>
        {missingField ? (
          <p className="px-5 py-6 text-sm text-muted-foreground" role="status">{t('timeline.missingField')}</p>
        ) : !hasAxis ? (
          <div className="flex items-center justify-center gap-2 px-5 py-8 text-sm text-muted-foreground">
            <CalendarDays className="size-4" aria-hidden />{t('timeline.empty')}
          </div>
        ) : (
          <div className="relative isolate" style={{ width: labelWidth + layout.width }}>
            <div className="sticky top-0 z-30 flex border-b border-border bg-background" style={{ height: HEADER_HEIGHT }}>
              <div className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-border bg-background px-4 text-xs font-medium text-muted-foreground"
                style={{ width: labelWidth }}>
                <FileText className="size-4" aria-hidden />{t('apiKeys.nameLabel')}
              </div>
              {layout.buckets.map((bucket, index) => {
                const date = new Date(bucket.start)
                const daily = scale === 'day'
                const containsToday = bucket.start <= today && today < bucket.start + bucket.days * DAY_MS
                const first = index === 0 || date.getUTCDate() === 1
                const label = formatDateTime(locale, date, {
                  timeZone: 'UTC', ...(scale === 'month' ? { year: 'numeric', month: 'short' } : {
                    day: 'numeric', ...(!daily || first ? { month: 'short' } : {}),
                  }),
                })
                return (
                  <div key={bucket.start} className={`flex shrink-0 items-center justify-center gap-1 border-r border-border/60 text-xs tabular-nums ${containsToday ? 'font-semibold text-indigo-600 dark:text-indigo-300' : 'text-muted-foreground'}`}
                    style={{ width: bucket.days * layout.pxPerDay }} title={dateLabel(locale, bucket.start)}>
                    <span className={containsToday && daily ? 'inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-indigo-600 px-1 text-white' : ''}>{label}</span>
                    {daily && !first && <span className="text-2xs">{formatDateTime(locale, date, { weekday: 'narrow', timeZone: 'UTC' })}</span>}
                  </div>
                )
              })}
            </div>
            <div aria-hidden className="pointer-events-none absolute inset-y-0 flex" style={{ left: labelWidth, top: HEADER_HEIGHT }}>
              {layout.buckets.map((bucket) => (
                <div key={bucket.start} className={`border-r border-border/50 ${scale === 'day' && [0, 6].includes(new Date(bucket.start).getUTCDay()) ? 'bg-muted/40' : ''}`}
                  style={{ width: bucket.days * dayWidth }} />
              ))}
            </div>
            {todayLeft !== null && (
              <div data-testid="timeline-today" aria-hidden className="pointer-events-none absolute bottom-0 w-px bg-indigo-500/80"
                style={{ left: labelWidth + todayLeft + dayWidth / 2, top: HEADER_HEIGHT }} />
            )}
            {layout.rows.map((row) => {
              const { record } = row
              const item = items.get(record.id)
              const selected = record.id === selectedRecordId
              const label = row.start === row.end ? dateLabel(locale, row.start)
                : [dateLabel(locale, row.start), dateLabel(locale, row.end)].join(' – ')
              const offscreen = width > 0 && position !== null &&
                (row.end < leftDay || row.start >= rightDay)
              const creating = schedule?.creating?.(record.id)
              const saving = creating || schedule?.pending?.has(record.id)
              const assignee = item && owner ? displayValue(item, owner) : undefined
              return (
                <div key={record.id} aria-busy={saving || undefined} data-testid={`timeline-row-${record.id}`}
                  className={`group/row relative flex border-b border-border/70 hover:bg-muted/25 ${selected ? 'bg-selected' : ''}`}
                  style={{ height: ROW_HEIGHT }}>
                  <div className="sticky left-0 z-20 flex h-full shrink-0 items-center gap-1 border-r border-border bg-background pl-3 pr-1 group-hover/row:bg-surface-hover"
                    style={{ width: labelWidth }}>
                    <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium hover:underline" title={record.title}
                      onClick={() => onSelectRecord(record)}>
                      {saving
                        ? <RefreshCw className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
                        : <FileText className="size-4 shrink-0 text-subtle-foreground max-md:hidden" aria-hidden />}
                      <span className="truncate">{isVisible('title') ? record.title : record.identifier}</span>
                    </button>
                    {offscreen && <button type="button" aria-label={t('timeline.jump')} title={label} className={arrowStyle} onClick={() => go(row.start)}>
                      <LocateFixed className="size-3.5" aria-hidden />
                    </button>}
                    {editAction(record)}
                  </div>
                  <div className="relative h-full shrink-0 overflow-clip" style={{ width: layout.width }}>
                    {row.end >= layout.rangeStart && row.start < layout.rangeEnd && (
                      <TimelineBar record={assignee ? { ...record, assignee } : record} row={row} pointer={pointer}
                        leftDay={leftDay} viewportWidth={width}
                        statusOption={item ? statusOption(item, status) : undefined} layout={layout} labelWidth={labelWidth} label={label} selected={selected}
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
        )}
        {fields && schedule?.onAdd && (
          <AddSchedule adding={schedule.adding} fields={fields} layout={layout} defaultDay={currentDay} labelWidth={labelWidth} pointer={pointer}
            onAdd={(name, values) => {
              reveal(calendarDay(values[0]?.value.date))
              return schedule.onAdd!(name, values)
            }} />
        )}
        {!missingField && layout.undated.length > 0 && (
          <div className="sticky left-0 w-full border-b border-border">
            <button type="button" className="flex h-10 w-full items-center gap-2 bg-surface px-4 text-xs font-medium text-muted-foreground hover:bg-muted"
              aria-expanded={expanded} data-testid="timeline-undated" onClick={() => setExpanded(!expanded)}>
              <ChevronRight className={`size-4 ${expanded ? 'rotate-90' : ''}`} aria-hidden />
              {t('timeline.undated', { count: layout.undated.length })}
            </button>
            {expanded && layout.undated.map((record) => (
              <div key={record.id} className="flex items-center gap-3 border-t border-border/60 px-4 py-1.5">
                <button type="button" className="min-w-0 flex-1 truncate text-left text-sm hover:underline"
                  onClick={() => onSelectRecord(record)}>{record.title}</button>
                {editAction(record, true)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
