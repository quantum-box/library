import { memo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Clock3, FileText } from 'lucide-react'
import { useI18n } from '../i18n'
import type { TimelineColumns } from '../lib/databaseViews/useTimelineColumns'
import type { TimelinePointer } from '../lib/databaseViews/useTimelinePointer'
import { LibraryPropertyCell } from '../lib/libraryTable/libraryPropertyCells'
import type { LibraryRelationRecordLoader } from '../lib/libraryTable/relationRecords'
import type { LibraryDataItem } from '../lib/recordsApi'
import { PropertyTypeIcon } from './libraryTable/propertyTypeIcon'

function ColumnGrip({ columns, pointer, id, label, width }: {
  columns: TimelineColumns
  pointer: TimelinePointer
  id: string
  label: string
  width: number
}) {
  const { t } = useI18n()
  const min = id === 'name' ? columns.minName : 80
  const max = id === 'name' ? columns.maxName : columns.maxField
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)))
  const drag = useRef<{ pointerId: number; x: number; initial: number; value: number } | null>(null)
  function finish(commit: boolean, pointerId?: number) {
    const active = drag.current
    if (!active || (pointerId !== undefined && pointerId !== active.pointerId)) return
    drag.current = null
    pointer.stop()
    if (commit && active.value !== active.initial) columns.resize(id, active.value)
    else columns.setPreview(null)
  }
  const action = t('libraryTable.resizeColumn', { name: label })
  return (
    <span role="separator" aria-orientation="vertical" tabIndex={0} title={action} aria-label={action}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
      className={`group/grip absolute inset-y-0 z-10 flex w-3 touch-none cursor-col-resize select-none items-center outline-none ${id === 'name'
        ? '-right-1.5 justify-center pointer-coarse:-right-2.5 pointer-coarse:w-5'
        : '-right-px justify-end pointer-coarse:w-5'}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        drag.current = { pointerId: event.pointerId, initial: width, value: width, x: event.clientX }
        pointer.capture(event, () => finish(false))
      }}
      onPointerMove={(event) => {
        const active = drag.current
        if (!active || active.pointerId !== event.pointerId) return
        const value = clamp(active.initial + event.clientX - active.x)
        if (value === active.value) return
        active.value = value
        columns.setPreview({ id, width: value })
      }}
      onPointerUp={(event) => finish(true, event.pointerId)}
      onPointerCancel={(event) => finish(false, event.pointerId)}
      onLostPointerCapture={(event) => finish(false, event.pointerId)}
      onDoubleClick={() => columns.resize(id)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8
        if (event.key === 'Escape' && drag.current) {
          event.preventDefault()
          event.stopPropagation()
          return finish(false)
        }
        if (drag.current) return
        let next: number | undefined
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          next = clamp(width + (event.key === 'ArrowRight' ? step : -step))
        } else if (event.key === 'Home') next = min
        else if (event.key === 'End') next = max
        else if (event.key === 'Enter') next = undefined
        else return
        event.preventDefault()
        event.stopPropagation()
        if (next !== width) columns.resize(id, next)
      }}>
      <span className="h-4 w-0.5 rounded-full bg-muted-foreground/40 group-hover/grip:h-full group-hover/grip:bg-primary group-focus-visible/grip:h-full group-focus-visible/grip:bg-primary group-active/grip:h-full group-active/grip:bg-primary" />
    </span>
  )
}

export function TimelineColumnHeaders({ columns, pointer }: { columns: TimelineColumns; pointer: TimelinePointer }) {
  const { t } = useI18n()
  const name = t('apiKeys.nameLabel')
  const [left, setLeft] = useState(0)
  const { attach } = columns
  return (
    <div className="sticky left-0 z-10 flex shrink-0 bg-background text-xs font-medium text-muted-foreground"
      style={{ width: columns.labelWidth }}>
      <div style={{ width: columns.nameWidth }} className="relative flex shrink-0 items-center gap-1 border-r border-border px-3">
        {(!columns.overflow || columns.nameWidth >= 160) && <FileText className="mr-1 size-4 shrink-0" aria-hidden />}
        <span className="truncate">{name}</span>
        {columns.overflow > 0 && (
          <div className="ml-auto flex shrink-0">
            {[-1, 1].map((direction) => {
              const Icon = direction < 0 ? ChevronLeft : ChevronRight
              const label = t('viewSettings.properties') + ' · ' + t(direction < 0 ? 'common.previous' : 'common.next')
              return (
                <button key={direction} type="button" title={label} aria-label={label}
                  className="flex h-7 w-6 items-center justify-center rounded hover:bg-muted disabled:opacity-30"
                  disabled={direction < 0 ? left <= 0 : left >= columns.overflow}
                  onClick={() => columns.step(direction)}>
                  <Icon className="size-3.5" aria-hidden />
                </button>
              )
            })}
          </div>
        )}
        <ColumnGrip columns={columns} pointer={pointer} id="name" label={name} width={columns.nameWidth} />
      </div>
      {columns.overflow > 0 && <span className="pointer-events-none absolute inset-y-0 right-0 z-10 w-px bg-border" />}
      {columns.fields.length > 0 && (
        <div ref={attach} onScroll={(event) => setLeft(columns.scroll(event))}
          className="flex min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
          {columns.fields.map(({ id, property, width }) => {
            const label = property ? property.displayName || property.name : t('table.column.updated')
            return (
              <div key={id} className="relative flex shrink-0 items-center gap-1.5 border-r border-border px-2 md:px-3" style={{ width }}>
                {property ? <PropertyTypeIcon typ={property.typ} className="size-3.5 shrink-0" />
                  : <Clock3 className="size-3.5 shrink-0" aria-hidden />}
                <span className="truncate" title={label}>{label}</span>
                <ColumnGrip columns={columns} pointer={pointer} id={id} label={label} width={width} />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

const PropertyCell = memo(LibraryPropertyCell)

export function TimelineFields({ columns, item, relationLoader }: {
  columns: TimelineColumns
  item: LibraryDataItem
  relationLoader?: LibraryRelationRecordLoader
}) {
  const { formatDate } = useI18n()
  const { attach } = columns
  if (!columns.fields.length) return null
  return (
    <div ref={attach} onScroll={columns.scroll}
      className="flex min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
      {columns.fields.map(({ id, property, width }) => (
        <div key={id} style={{ width }} className="flex shrink-0 flex-col justify-center overflow-hidden border-r border-border px-2 md:px-3">
          {property ? <PropertyCell item={item} property={property} relationLoader={relationLoader} compact /> :
            <span className="truncate text-xs tabular-nums text-muted-foreground">
              {item.updatedAt ? formatDate(item.updatedAt, { month: 'short', day: 'numeric' }) ?? item.updatedAt : '—'}
            </span>}
        </div>
      ))}
      {columns.overflow > 0 && <span className="pointer-events-none sticky right-0 -ml-px w-px shrink-0 bg-border" />}
    </div>
  )
}
