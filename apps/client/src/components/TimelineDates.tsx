import { useRef, useState, type ComponentProps } from 'react'
import { Button, Input, Popover, PopoverContent, PopoverTrigger } from '@tachyon-sdk/native-ui'
import { CalendarDays, CalendarRange, ChevronDown, Plus } from 'lucide-react'
import { useI18n } from '../i18n'
import { retainNewFocus } from '../lib/ui/retainNewFocus'
import { validPropertyKey, validPropertyLabel } from '../lib/libraryTable/propertyDrafts'
import { dateLabel, shortRangeLabel } from '../lib/databaseViews/presentation'
import { clampDay, DAY_MS, type TimelineLayout, type TimelineRange } from '../lib/databaseViews/timelineLayout'
import type { DatabaseViewTimelineSettings } from '../lib/databaseViews/types'
import type { TimelinePointer } from '../lib/databaseViews/useTimelinePointer'
import {
  calendarDay,
  isoDay,
  readSchedule,
  setSchedule,
  type ScheduleFields,
} from '../lib/databaseViews/timelineProperties'
import type { LibraryDataItem, LibraryProperty } from '../lib/recordsApi'

// Popover keeps its content mounted during the exit animation. A quick
// reopen would reuse the previous range, or a form still marked as saving.
// End the form's lifetime when it closes, even with slow animations.
function DateContent({ open, ...props }: ComponentProps<typeof PopoverContent> & { open: boolean }) {
  return open ? <PopoverContent {...props} onCloseAutoFocus={retainNewFocus} /> : null
}

export interface RepositorySchedule {
  items: LibraryDataItem[]
  properties: LibraryProperty[]
  addField?: {
    busy: boolean
    error: string | null
    create?: (key: string, label: string) => Promise<string | null>
  }
  adding?: boolean
  creating?: (id: string) => boolean
  onAdd?: (name: string, properties: LibraryDataItem['propertyData']) => Promise<boolean>
  pending?: ReadonlySet<string>
  onEdit?: (previous: LibraryDataItem, next: LibraryDataItem) => void
}

const label = (property: LibraryProperty) => property.displayName || property.name
const selectClass = 'h-8 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring'

function NewDateProperty({ addField, properties, end, onCreated }: {
  addField: NonNullable<RepositorySchedule['addField']>
  properties: LibraryProperty[]
  end: boolean
  onCreated: (id: string) => void
}) {
  const { t } = useI18n()
  const { create, busy, error } = addField
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(() => t(end ? 'timeline.end' : 'timeline.start'))
  const [key, setKey] = useState(() => {
    const base = end ? 'end_date' : 'start_date'
    const used = new Set(properties.map((property) => property.name.toLowerCase()))
    let candidate = base
    for (let suffix = 2; used.has(candidate); suffix++) candidate = `${base}_${suffix}`
    return candidate
  })
  const taken = properties.some((property) => property.name.toLowerCase() === key.trim().toLowerCase())
  const validKey = !taken && validPropertyKey(key)
  const validName = validPropertyLabel(name)
  if (!open) return create && (
    <button type="button" data-testid="timeline-add-field" disabled={busy} onClick={() => setOpen(true)}
      className="flex h-8 w-full items-center gap-1.5 rounded-md px-1 text-left text-sm hover:bg-muted">
      <Plus className="size-4 shrink-0" aria-hidden />{t('timeline.addField')}
    </button>
  )
  const disabled = !create || busy || !validName || !validKey
  return (
    <form className="grid gap-2 border-t border-border pt-3" onSubmit={async (event) => {
      event.preventDefault()
      if (disabled) return
      const form = event.currentTarget
      const id = await create(key, name)
      // A completed schema change must never retarget a different view.
      if (id && form.isConnected) onCreated(id)
    }}>
      <p className="text-xs text-muted-foreground">{t('timeline.fieldScope')}</p>
      <label className="grid gap-1 text-xs text-muted-foreground">
        {t('repoSettings.propertyDisplayName')}
        <Input autoFocus required value={name} disabled={busy} aria-invalid={!validName}
          data-testid="timeline-field-label" onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
          }}
          onChange={(event) => setName(event.currentTarget.value)} />
      </label>
      {!validName && name && <p className="text-xs text-destructive">{t('repoSettings.propertyDisplayNameInvalid')}</p>}
      <label className="grid gap-1 text-xs text-muted-foreground">
        {t('repoSettings.propertyKey')}
        <Input required value={key} disabled={busy} aria-invalid={!validKey} data-testid="timeline-field-key"
          onChange={(event) => setKey(event.currentTarget.value)} />
      </label>
      {!validKey && key && <p className="text-xs text-destructive">{t(taken ? 'timeline.keyTaken' : 'repoSettings.propertyKeyInvalid')}</p>}
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <div className="flex justify-end gap-1">
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
        <Button type="submit" size="sm" variant="primary" disabled={disabled} aria-busy={busy}>
          {t(busy ? 'common.loading' : 'common.create')}
        </Button>
      </div>
    </form>
  )
}

export function TimelineDates({
  properties, settings, fields, onChange, addField,
}: {
  properties: LibraryProperty[]
  addField?: RepositorySchedule['addField']
  settings: DatabaseViewTimelineSettings
  fields: ScheduleFields | null
  onChange: (settings: DatabaseViewTimelineSettings) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const dates = properties.filter((property) => property.typ === 'Date')
  const { startField, scale, startPropertyId, endPropertyId } = settings
  const title = fields
    ? [label(fields.start), fields.end && label(fields.end)].filter(Boolean).join(' → ')
    : startPropertyId ? t('timeline.missingField')
      : startField === 'createdAt' ? t('timeline.activity') : t('viewSettings.timelineStart.updatedAt')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" data-testid="timeline-dates" aria-label={t('timeline.dates')} title={title}
          className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-border px-2.5 text-sm hover:bg-muted md:min-w-48">
          <CalendarRange className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="max-w-52 flex-1 truncate text-left">{title}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <DateContent open={open} align="end" aria-label={t('timeline.dates')}
        className="max-h-[min(70dvh,32rem)] w-[min(19rem,94vw)] space-y-3 overflow-y-auto p-3 text-sm">
        <p className="font-medium">{t('timeline.dates')}</p>
        <label className="grid gap-1.5 text-xs text-muted-foreground">
          {t('timeline.start')}
          <select className={selectClass} data-testid="timeline-start-property" disabled={addField?.busy}
            value={startPropertyId ? `property:${startPropertyId}` : startField}
            onChange={(event) => {
              const value = event.currentTarget.value
              if (value === 'createdAt' || value === 'updatedAt') {
                onChange({ scale, startField: value })
                return
              }
              const id = value.slice('property:'.length)
              onChange({ startField, scale, startPropertyId: id,
                ...(endPropertyId && id !== endPropertyId ? { endPropertyId } : {}) })
            }}>
            <option value="createdAt">{t('timeline.activity')}</option>
            <option value="updatedAt">{t('viewSettings.timelineStart.updatedAt')}</option>
            {startPropertyId && !dates.some((p) => p.id === startPropertyId) && (
              <option disabled value={`property:${startPropertyId}`}>{t('timeline.missingField')}</option>
            )}
            {dates.map((p) => <option key={p.id} value={`property:${p.id}`}>{label(p)}</option>)}
          </select>
        </label>
        {startPropertyId && (
          <label className="grid gap-1.5 text-xs text-muted-foreground">
            {t('timeline.end')}
            <select data-testid="timeline-end-property" className={selectClass} value={endPropertyId ?? ''} disabled={addField?.busy}
              onChange={(event) => onChange({ ...settings, endPropertyId: event.currentTarget.value || undefined })}>
              <option value="">{t('common.none')}</option>
              {endPropertyId && !dates.some((p) => p.id === endPropertyId) && (
                <option disabled value={endPropertyId}>{t('timeline.missingField')}</option>
              )}
              {dates.filter((p) => p.id !== startPropertyId).map((p) =>
                <option key={p.id} value={p.id}>{label(p)}</option>)}
            </select>
          </label>
        )}
        <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
          {!dates.length ? <p>{t('timeline.noDateField')}</p> : !fields ? <p>{t('timeline.readOnly')}</p> : <>
            <p>{t('timeline.moveHint')}</p>
            {fields.end && <p>{t('timeline.resizeHint')}</p>}
          </>}
        </div>
        {addField && !fields?.end && (
          <NewDateProperty key={startPropertyId ?? startField} properties={properties}
            addField={addField} end={Boolean(fields)}
            onCreated={(id) => onChange(fields
              ? { ...settings, endPropertyId: id }
              : { startField, scale, startPropertyId: id })} />
        )}
      </DateContent>
    </Popover>
  )
}

type SaveDates = (start: number | null, end: number | null, name: string) => Promise<boolean>

function ScheduleForm({ item, fields, selection, adding, onSave, onClose }: {
  adding?: boolean
  item?: LibraryDataItem
  fields: ScheduleFields
  selection?: TimelineRange | null
  onSave: SaveDates
  onClose: () => void
}) {
  const { t } = useI18n()
  const { start, end } = item ? readSchedule(item, fields) : {
    start: selection?.start ?? null,
    end: selection && selection.end !== selection.start ? selection.end : null,
  }
  const [name, setName] = useState(item?.name ?? '')
  const [from, setFrom] = useState(start === null ? '' : isoDay(start))
  const [to, setTo] = useState(end === null ? '' : isoDay(end))
  const [busy, setBusy] = useState(false)
  const invalid = Boolean(to && (!from || to < from))
  const disabled = busy || adding || invalid || !from || (!item && !name.trim())
  async function save(first: number | null, last: number | null) {
    setBusy(true)
    if (await onSave(first, last, name.trim())) onClose()
    else setBusy(false)
  }
  return (
    <form className="grid gap-3" aria-busy={busy} onSubmit={(event) => {
      event.preventDefault()
      if (!disabled) void save(calendarDay(from), calendarDay(to))
    }}>
      {item ? <p className="truncate text-sm font-medium">{item.name}</p> : (
        <Input required value={name} placeholder={t('apiKeys.nameLabel')} aria-label={t('apiKeys.nameLabel')}
          onChange={(event) => setName(event.currentTarget.value)} disabled={busy}
          onKeyDown={(event) => {
            if ((event.nativeEvent.isComposing || event.keyCode === 229) && event.key === 'Enter') event.preventDefault()
          }} />
      )}
      <label className="grid gap-1.5 text-xs text-muted-foreground">
        {label(fields.start)}
        <Input required type="date" min="0001-01-01" max="9999-12-31" aria-label={t('timeline.start')}
          value={from} disabled={busy} onChange={(event) => setFrom(event.currentTarget.value)} />
      </label>
      {fields.end && (
        <label className="grid gap-1.5 text-xs text-muted-foreground">
          {label(fields.end)}
          <Input type="date" min={from || '0001-01-01'} max="9999-12-31" aria-label={t('timeline.end')}
            value={to} aria-invalid={invalid} disabled={busy} onChange={(event) => setTo(event.currentTarget.value)} />
        </label>
      )}
      {invalid && <p className="text-xs text-destructive" role="alert">{t('timeline.invalid')}</p>}
      <div className="flex flex-wrap justify-end gap-1">
        {item && (start !== null || end !== null) && (
          <Button type="button" size="sm" variant="ghost" className="mr-auto px-1.5 text-xs text-muted-foreground"
            disabled={busy} onClick={() => void save(null, null)}>{t('timeline.clear')}</Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" size="sm" variant="primary" disabled={disabled} aria-busy={busy || adding}>
          {t(item ? 'common.save' : 'common.create')}
        </Button>
      </div>
    </form>
  )
}

export function EditSchedule({ item, fields, onEdit, showLabel = false }: {
  item: LibraryDataItem
  fields: ScheduleFields
  onEdit: NonNullable<RepositorySchedule['onEdit']>
  showLabel?: boolean
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const name = t('timeline.setDates', { name: item.name })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={name} title={name} data-testid={`timeline-edit-${item.id}`}
          className={`flex h-8 shrink-0 items-center justify-center gap-1.5 rounded text-xs text-muted-foreground hover:bg-muted hover:text-foreground ${showLabel ? 'border border-border px-2' : 'w-7 focus-visible:opacity-100 md:opacity-0 md:group-hover/row:opacity-100 md:data-[state=open]:opacity-100'}`}>
          <CalendarDays className="size-3.5" aria-hidden />
          {showLabel && t('timeline.assign')}
        </button>
      </PopoverTrigger>
      <DateContent open={open} align="start" aria-label={name} className="w-[min(20rem,94vw)] p-3">
        <ScheduleForm item={item} fields={fields} onClose={() => setOpen(false)}
          onSave={async (start, end) => {
            onEdit(item, setSchedule(item, fields, start, end))
            return true
          }} />
      </DateContent>
    </Popover>
  )
}

export function AddSchedule({ fields, layout, defaultDay, labelWidth, pointer, onAdd, adding }: {
  adding?: boolean
  fields: ScheduleFields
  layout: TimelineLayout
  pointer: TimelinePointer
  defaultDay: number
  labelWidth: number
  onAdd: NonNullable<RepositorySchedule['onAdd']>
}) {
  const { locale, t } = useI18n()
  const [selection, setSelection] = useState<TimelineRange | null>(null)
  const [hover, setHover] = useState<TimelineRange | null>(null)
  const drag = useRef<{ id: number; start: number } | null>(null)
  // A late creation must not close the next range being drafted.
  const closeSelection = () => setSelection((current) => current === selection ? null : current)
  const preview = selection ?? hover
  const { rangeStart, pxPerDay } = layout
  const wholeDay = (day: number) => clampDay(Math.floor(day) * DAY_MS)
  function range(day: number): TimelineRange {
    const origin = fields.end ? drag.current?.start ?? day : day
    return { start: Math.min(origin, day), end: Math.max(origin, day) }
  }
  function cancelDrag() {
    if (drag.current) pointer.stop()
    drag.current = null
    setHover(null)
  }
  return (
    <div className="flex h-11 min-w-full border-b border-border/70" style={{ width: labelWidth + layout.width }}>
      <Popover open={selection !== null} onOpenChange={(open) => setSelection(open ? range(defaultDay) : null)}>
        <PopoverTrigger asChild>
          <button type="button" data-testid="timeline-add" style={{ width: labelWidth }}
            className="sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-border bg-background px-3 text-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground">
            <Plus className="size-4" aria-hidden />{t('timeline.new')}
          </button>
        </PopoverTrigger>
        <DateContent open={selection !== null} align="start" aria-label={t('timeline.new')} className="w-[min(20rem,94vw)] p-3">
          <ScheduleForm fields={fields} selection={selection} adding={adding}
            onClose={closeSelection}
            onSave={async (start, end, name) => {
              if (start === null) return false
              const values = [{ propertyId: fields.start.id, value: { date: isoDay(start) } }]
              if (end !== null && fields.end) values.push({ propertyId: fields.end.id, value: { date: isoDay(end) } })
              return onAdd(name, values)
            }} />
        </DateContent>
      </Popover>
      {layout.width > 0 && (
        <button type="button" data-testid="timeline-add-track" tabIndex={-1}
          aria-label={t('timeline.new') + ' · ' + dateLabel(locale, preview?.start ?? defaultDay)}
          className="relative min-w-0 flex-1 cursor-crosshair touch-pan-y select-none overflow-clip"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return
            const start = wholeDay(pointer.point(event.clientX).day)
            drag.current = { id: event.pointerId, start }
            event.currentTarget.setPointerCapture(event.pointerId)
            event.currentTarget.focus({ preventScroll: true })
            setHover(range(start))
          }}
          onPointerMove={(event) => {
            if (!event.isPrimary) return
            if (drag.current?.id === event.pointerId) {
              pointer.follow(event.currentTarget, event.clientX, (day) => setHover(range(wholeDay(day))))
            } else {
              setHover(range(wholeDay(pointer.point(event.clientX).day)))
            }
          }}
          onPointerUp={(event) => {
            if (drag.current?.id !== event.pointerId) return
            setSelection(range(wholeDay(pointer.point(event.clientX).day)))
            cancelDrag()
          }}
          onPointerLeave={() => { if (!drag.current) setHover(null) }}
          onPointerCancel={cancelDrag}
          onLostPointerCapture={cancelDrag}
          onKeyDown={(event) => { if (event.key === 'Escape') cancelDrag() }}
          onClick={(event) => { if (event.detail === 0) setSelection(range(defaultDay)) }}>
          {preview && (
            <span className="pointer-events-none absolute inset-y-2 flex items-center gap-1 whitespace-nowrap rounded border border-dashed border-indigo-500/60 bg-selected text-xs"
              style={{
                left: (preview.start - rangeStart) / DAY_MS * pxPerDay,
                width: Math.max(8, ((preview.end - preview.start) / DAY_MS + 1) * pxPerDay),
              }}>
              <span className="flex shrink-0 items-center gap-1 rounded bg-selected px-1.5 py-0.5">
                <Plus className="size-3.5" aria-hidden />{shortRangeLabel(locale, preview.start, preview.end)}
              </span>
            </span>
          )}
        </button>
      )}
    </div>
  )
}

export function DateJump({ title, day, onGo }: { title: string; day: number; onGo: (day: number) => void }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="-ml-1 flex items-center gap-1 rounded-md px-1 hover:bg-muted"
          title={t('timeline.goTo')} data-testid="timeline-date-jump">
          {title}<ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <DateContent open={open} align="start" aria-label={t('timeline.goTo')} className="w-64 space-y-2 p-3">
        <form className="grid gap-2" onSubmit={(event) => {
          event.preventDefault()
          const date = calendarDay(String(new FormData(event.currentTarget).get('date')))
          if (date === null) return
          onGo(date)
          setOpen(false)
        }}>
          <Input required name="date" aria-label={t('timeline.goTo')} type="date" min="0001-01-01" max="9999-12-31" defaultValue={isoDay(day)} />
          <Button variant="primary" size="sm" type="submit">{t('timeline.goTo')}</Button>
        </form>
      </DateContent>
    </Popover>
  )
}
