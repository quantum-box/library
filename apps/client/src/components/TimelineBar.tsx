import { useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Circle } from 'lucide-react'
import { statusConfig, type DatabaseRecord } from '../data/mock'
import { useI18n } from '../i18n'
import { shortRangeLabel, statusTone } from '../lib/databaseViews/presentation'
import type { TimelinePointer } from '../lib/databaseViews/useTimelinePointer'
import {
  DAY_MS, barWidth, moveTimelineRange, timelineRangeStyle,
  type TimelineAction, type TimelineLayout, type TimelineRange, type TimelineRow,
} from '../lib/databaseViews/timelineLayout'

interface Drag {
  origin: number
  day: number
  mode: TimelineAction
  pointerId: number
  original: TimelineRow
  days: number
}

export function TimelineBar({
  record, layout, row, pointer, selected, onSelect, label, onMove, resizable, labelWidth = 0,
  leftDay = layout.rangeStart, viewportWidth = layout.width,
  showAssignee, showTitle = true, showStatus = true, statusOption,
}: {
  record: DatabaseRecord
  layout: TimelineLayout
  pointer: TimelinePointer
  row: TimelineRow
  selected: boolean
  onSelect: () => void
  label: string
  onMove?: (range: TimelineRange) => void
  resizable?: boolean
  labelWidth?: number
  leftDay?: number
  viewportWidth?: number
  showAssignee?: boolean
  showTitle?: boolean
  showStatus?: boolean
  statusOption?: { name: string; tone?: string } | null
}) {
  const { t, locale } = useI18n()
  const drag = useRef<Drag | null>(null)
  const suppressClick = useRef(false)
  const [preview, setPreview] = useState<{ range: TimelineRange; x: number; y: number } | null>(null)
  const display = preview ? { ...row, ...preview.range } : row
  const width = barWidth(display, layout)
  const tone = showStatus ? statusOption?.tone ?? statusTone[record.status] : statusTone.backlog
  const text = (showAssignee && record.assignee) || (showTitle ? record.title : '')
  const status = showStatus
    ? statusOption === undefined ? t(statusConfig[record.status].labelKey) : statusOption?.name ?? ''
    : ''
  const caption = [record.title, showAssignee && record.assignee, status, label].filter(Boolean).join(' · ')
  const before = (display.start - leftDay) / DAY_MS * layout.pxPerDay
  const after = viewportWidth - before - width
  const compact = width < 84
  const labelOnLeft = after < 190 && before > after
  const available = Math.max(0, (labelOnLeft ? before : after) - 12)

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary) return
    suppressClick.current = false
    if (!onMove || event.button !== 0) return
    const edge = (event.target as HTMLElement).dataset.edge
    const mode = edge === 'start' || edge === 'end' ? edge : 'move'
    drag.current = {
      pointerId: event.pointerId, origin: event.clientX, day: pointer.point(event.clientX).day,
      mode, original: row, days: 0,
    }
    event.currentTarget.focus({ preventScroll: true })
    pointer.capture(event, () => {
      suppressClick.current = true
      release(false)
    })
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    const distance = event.clientX - current.origin
    if (Math.abs(distance) < 4 && !suppressClick.current) return
    suppressClick.current = true
    const { clientX: x, clientY: y } = event
    pointer.follow(event.currentTarget, x, (day) => {
      current.days = Math.round(day - current.day)
      setPreview({ range: moveTimelineRange(current.original, current.mode, current.days), x, y })
    })
  }

  function release(commit: boolean, pointerId?: number) {
    const current = drag.current
    if (!current || (pointerId !== undefined && current.pointerId !== pointerId)) return
    pointer.stop()
    drag.current = null
    setPreview(null)
    if (!commit || !current.days) return
    const next = moveTimelineRange(current.original, current.mode, current.days)
    if (next.start !== row.start || next.end !== row.end) onMove?.(next)
  }

  return (
    <>
      <button
        type="button"
        data-testid={`timeline-bar-${record.id}`}
        title={preview ? undefined : caption}
        aria-label={caption}
        aria-keyshortcuts={!onMove ? undefined : resizable
          ? 'Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight' : 'Alt+ArrowLeft Alt+ArrowRight'}
        className={`group/bar absolute top-2 flex h-7 items-center rounded-md border text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary dark:[--bar-fill:25%] dark:[--bar-border:80%] ${compact ? 'overflow-visible' : 'overflow-clip'} ${selected || preview ? 'z-10 ring-1 ring-primary' : 'hover:brightness-95'} ${onMove ? 'cursor-grab touch-pan-y active:cursor-grabbing hover:ring-1 hover:ring-primary' : 'cursor-pointer'}`}
        style={{
          ...timelineRangeStyle(display, layout),
          borderColor: `color-mix(in srgb, ${tone} var(--bar-border, 42%), transparent)`,
          backgroundColor: `color-mix(in srgb, ${tone} var(--bar-fill, 14%), hsl(var(--nui-background)))`,
        }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={(event) => release(true, event.pointerId)}
        onPointerCancel={(event) => release(false, event.pointerId)}
        onLostPointerCapture={(event) => release(false, event.pointerId)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && drag.current) {
            suppressClick.current = true
            release(false)
          }
          if (!onMove || !event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
          event.preventDefault()
          event.stopPropagation()
          onMove(moveTimelineRange(row, resizable && event.shiftKey ? 'end' : 'move', event.key === 'ArrowRight' ? 1 : -1))
        }}
        onClick={(event) => {
          if (!suppressClick.current || event.detail === 0) onSelect()
          suppressClick.current = false
        }}
      >
        <span className={`pointer-events-none sticky flex min-w-0 items-center gap-1.5 truncate text-foreground ${compact ? 'w-full justify-center' : 'px-2.5'}`} style={{ left: labelWidth }}>
          {status && width >= 20 && <Circle className="size-2 shrink-0" color={tone} fill={tone} aria-hidden />}
          {!compact && <span className="truncate">{text}</span>}
        </span>
        {onMove && resizable && width >= 26 && (['start', 'end'] as const).map((edge) => (
          <span key={edge} data-edge={edge} aria-hidden
            className={`absolute inset-y-0 w-2.5 cursor-ew-resize opacity-0 group-hover/bar:opacity-100 group-focus-visible/bar:opacity-100 ${edge === 'start' ? 'left-0 border-l-[3px]' : 'right-0 border-r-[3px]'} border-primary`} />
        ))}
        {compact && !preview && before + width > 0 && after + width > 0 && available >= 40 && (
          <span aria-hidden className="absolute top-[-1px] flex h-7 w-max items-center gap-2 whitespace-nowrap rounded bg-background/80 px-1 text-xs"
            style={{ maxWidth: available, ...(labelOnLeft
              ? { right: 'calc(100% + 5px)' } : { left: 'calc(100% + 5px)' }) }}>
            {text && <span className="max-w-40 truncate font-medium">{text}</span>}
            {layout.pxPerDay < 32 && available >= 150 && (
              <span className="shrink-0 font-normal tabular-nums text-muted-foreground">{shortRangeLabel(locale, display.start, display.end)}</span>
            )}
          </span>
        )}
      </button>
      {preview && createPortal(
        <span role="status" className="pointer-events-none fixed z-50 -translate-x-1/2 whitespace-nowrap rounded bg-foreground px-2 py-1 text-xs tabular-nums text-background shadow-sm"
          style={{ left: `clamp(104px, ${preview.x}px, 100vw - 104px)`, top: Math.max(8, preview.y - 42) }}>
          {shortRangeLabel(locale, display.start, display.end)}
        </span>, document.body,
      )}
    </>
  )
}
