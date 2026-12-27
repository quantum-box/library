import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, useDraggable, useDroppable,
  useSensor, useSensors,
} from '@dnd-kit/core'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
  Popover, PopoverContent, PopoverTrigger,
} from '@tachyon-sdk/native-ui'
import { Check, Circle, FileText, Folder, MoreHorizontal, Plus, RefreshCw, SquareKanban } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { LibraryDataItem, LibraryProperty, LibrarySelectOption } from '../../lib/recordsApi'
import type { DatabaseViewBoardSettings } from '../../lib/databaseViews/types'
import { displayValue, isStatusField, isOwnerField, optionTone, tint } from '../../lib/databaseViews/presentation'
import { getLibraryDataPropertyValue } from '../../lib/libraryTable/libraryPropertyFormat'
import { LibraryPropertyCell } from '../../lib/libraryTable/libraryPropertyCells'
import { mergeLibraryDataProperty } from '../../lib/libraryTable/libraryPropertyInput'
import { selectLibraryDataParent } from '../../lib/libraryTable/childData'

type Item = LibraryDataItem
interface Group {
  id: string
  title: string
  color: string
  items: Item[]
}

interface BoardProps {
  items: Item[]
  allItems: Item[]
  repoName: string
  saving: ReadonlySet<string>
  /** The properties on each card, in order. */
  cardProperties: LibraryProperty[]
  showUpdatedAt: boolean
  positions: Map<string, number>
  viewKey: string
  properties: LibraryProperty[]
  settings: DatabaseViewBoardSettings
  onSelect: (item: Item) => void
  onMove?: (item: Item, next: Item) => void
  onAdd?: (data: Item['propertyData']) => void
  isPending: (item: Item) => boolean
}

/** Without a chosen property, a board groups by status, then by the first single choice. */
function boardFields(properties: LibraryProperty[], settings: DatabaseViewBoardSettings) {
  const options = properties.filter((p) => p.typ === 'Select' && p.meta?.options?.length)
  const field = settings.groupPropertyId
    ? options.find((p) => p.id === settings.groupPropertyId)
    : options.find(isStatusField) ?? options[0]
  return { options, field, showEmpty: settings.showEmpty ?? (field?.meta?.options?.length ?? 0) <= 5 }
}

function Card({ item, compact, groups, parent, owner, fields, showUpdatedAt, canMove, busy, saving, onSelect, onChange }: {
  item: Item
  compact: boolean
  groups: Group[]
  parent?: string
  owner?: string
  fields: LibraryProperty[]
  showUpdatedAt: boolean
  canMove: boolean
  busy: boolean
  saving: boolean
  onSelect: () => void
  onChange: (id: string) => void
}) {
  const { t, formatDate } = useI18n()
  const updatedAt = showUpdatedAt && item.updatedAt
  const values = compact ? [] : fields.flatMap((property) => {
    const text = displayValue(item, property)?.trim()
    return text ? [{ property, text }] : []
  })
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: item.id, disabled: !canMove })
  return (
    <div ref={setNodeRef} className={`group/card relative mb-2 rounded-lg border border-border bg-background shadow-sm transition-colors hover:border-border-strong focus-within:border-ring ${isDragging ? 'opacity-30' : ''}`}
      data-testid={`board-card-${item.id}`} aria-busy={busy || saving}>
      <button type="button" disabled={busy} onClick={onSelect} {...listeners}
        className={`block w-full rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? 'p-2' : 'p-3.5'} ${canMove ? 'cursor-grab active:cursor-grabbing' : ''}`}>
        <span className="flex min-w-0 items-start gap-2 pr-6">
          {saving || busy
            ? <RefreshCw className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
            : <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
          <span className="line-clamp-2 break-words text-sm font-semibold">{item.name}</span>
        </span>
        {!compact && parent && (
          <span className="mt-1.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
            <Folder className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{parent}</span>
          </span>
        )}
        {values.length > 0 && (
          <span className="mt-2.5 block space-y-1.5">
            {values.map(({ property, text }) => (
              <span key={property.id} data-testid={`board-card-property-${property.id}`} className="flex min-w-0 items-center justify-between gap-3 text-xs">
                <span className="max-w-1/2 shrink-0 truncate text-muted-foreground">{property.displayName || property.name}</span>
                <span className="min-w-0 truncate text-right">
                  {['Member', 'Select', 'MultiSelect'].includes(property.typ)
                    ? <LibraryPropertyCell property={property} item={item} compact /> : text}
                </span>
              </span>
            ))}
          </span>
        )}
        {!compact && (owner || updatedAt) && (
          <span className="mt-4 flex items-center gap-2 text-xs">
            {owner && <>
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs">{Array.from(owner)[0]}</span>
              <span className="truncate">{owner}</span>
            </>}
            {updatedAt && <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
              {formatDate(updatedAt, { month: 'short', day: 'numeric' })}
            </span>}
          </span>
        )}
      </button>
      {canMove && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={t('common.editNamed', { name: item.name })}
              className="absolute right-1 top-1.5 flex size-8 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:opacity-100 md:opacity-0 md:group-hover/card:opacity-100 md:data-[state=open]:opacity-100">
              <MoreHorizontal className="size-4" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-72 min-w-48 overflow-auto">
            <DropdownMenuLabel>{t('common.edit')}</DropdownMenuLabel>
            {groups.map((group) => (
              <DropdownMenuItem key={group.id} onSelect={() => onChange(group.id)}>
                <Circle className="size-2.5" fill={group.color} color={group.color} aria-hidden />
                {group.title}
                {group.items.includes(item) && <Check className="ml-auto size-3.5" aria-hidden />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

function Column({ group, children, onAdd, positions, positionKey }: {
  group: Group
  children: ReactNode
  positions: Map<string, number>
  positionKey: string
  onAdd?: () => void
}) {
  const { t, formatCount } = useI18n()
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = positions.get(positionKey) ?? 0
  }, [positionKey, positions])
  const { isOver, setNodeRef } = useDroppable({ id: `column-${group.id}`, data: { optionId: group.id } })
  return (
    <section ref={setNodeRef} data-testid={`board-group-${group.id}`} aria-label={group.title}
      className={`flex min-h-0 w-[80vw] min-w-[232px] max-w-[322px] shrink-0 flex-col rounded-lg sm:w-auto sm:flex-1 ${isOver ? 'bg-selected ring-2 ring-primary/60' : ''}`}>
      <h3 className="mb-2 flex min-h-9 items-center gap-2 rounded-md px-2.5 text-sm font-medium"
        style={{ backgroundColor: tint(group.color, 9) }}>
        <Circle className="size-2.5 shrink-0" color={group.color} fill={group.color} aria-hidden />
        <span className="truncate">{group.title}</span>
        <span className="min-w-5 rounded-full bg-background/80 px-1.5 text-center text-xs leading-5 tabular-nums text-muted-foreground">{formatCount(group.items.length)}</span>
        {onAdd && <button type="button" onClick={onAdd} title={t('data.new')} aria-label={t('data.new')}
          className="ml-auto flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background">
          <Plus className="size-4" aria-hidden />
        </button>}
      </h3>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-0.5"
        onScroll={(event) => positions.set(positionKey, event.currentTarget.scrollTop)}>
        {children}
      </div>
    </section>
  )
}

/** Grouping and card density, opened from the toolbar. */
export function BoardSettings({ properties, settings, onChange }: {
  properties: LibraryProperty[]
  settings: DatabaseViewBoardSettings
  onChange: (settings: DatabaseViewBoardSettings) => void
}) {
  const { t } = useI18n()
  const { options, field, showEmpty } = boardFields(properties, settings)
  if (!options.length) return null
  const label = t('kanban.groupBy')
  const toggle = (name: string, on: boolean, change: () => void) => (
    <button type="button" aria-pressed={on} onClick={change}
      className="flex min-h-8 w-full items-center justify-between gap-2 rounded px-2 text-left hover:bg-muted">
      {name}{on && <Check className="size-3.5 shrink-0 text-primary" aria-hidden />}
    </button>
  )
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-testid="board-settings" aria-label={label} title={label}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
          <SquareKanban className="size-4" aria-hidden />
          <span className="hidden whitespace-nowrap @min-[1100px]:inline">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={label} className="w-64 space-y-1 p-2 text-xs">
        <label className="grid gap-1.5 px-2 py-1 text-muted-foreground">
          {label}
          <select value={field?.id ?? ''} className="h-8 w-full rounded border border-border bg-background px-2 text-foreground"
            onChange={(event) => onChange({ ...settings, groupPropertyId: event.currentTarget.value })}>
            {!field && <option disabled value="">{t('common.select')}</option>}
            {options.map((p) => <option key={p.id} value={p.id}>{p.displayName || p.name}</option>)}
          </select>
        </label>
        {field && toggle(t('kanban.emptyGroups'), showEmpty, () => onChange({ ...settings, showEmpty: !showEmpty }))}
        {field && toggle(t('viewSettings.compactCards'), settings.compact, () => onChange({ ...settings, compact: !settings.compact }))}
      </PopoverContent>
    </Popover>
  )
}

export function RepositoryBoard({
  items, allItems, repoName, saving, cardProperties, showUpdatedAt, positions, viewKey,
  properties, settings, onSelect, onMove, onAdd, isPending,
}: BoardProps) {
  const { t } = useI18n()
  const board = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState<Item | null>(null)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 240, tolerance: 8 } }),
  )
  const { options, field, showEmpty } = boardFields(properties, settings)
  const owner = cardProperties.find(isOwnerField)
  const parentFields = cardProperties.filter((property) => property.typ === 'Parent')
  const fields = cardProperties.filter((property) => property !== owner && property.typ !== 'Parent')
  const titles = useMemo(() => new Map(allItems.map((item) => [item.id, item.name])), [allItems])
  const axis = JSON.stringify([viewKey, field?.id])
  useLayoutEffect(() => {
    if (board.current) board.current.scrollLeft = positions.get(axis) ?? 0
  }, [axis, positions])

  function makeGroups(): Group[] {
    if (!field) return []
    const group = (option: LibrarySelectOption): Group => ({
      id: option.id, title: option.name || option.key || option.id,
      color: optionTone(field, option), items: [],
    })
    const unassigned: Group = { id: '', title: t('common.none'), color: '#64748b', items: [] }
    const all = [...(field.meta?.options ?? []).map(group), unassigned]
    const byId = new Map(all.map((g) => [g.id, g]))
    for (const item of items) {
      const id = getLibraryDataPropertyValue(item, field.id)?.optionId
      const target = (id && byId.get(id)) || unassigned
      target.items.push(item)
    }
    return all
  }
  const groups = makeGroups()

  function move(item: Item, id: string) {
    if (!field || !onMove || !groups.some((group) => group.id === id)) return
    if ((getLibraryDataPropertyValue(item, field.id)?.optionId ?? '') === id) return
    onMove(item, mergeLibraryDataProperty(item, field.id, { optionId: id }))
  }

  const visible = groups.filter((g) => g.items.length || g.id && (showEmpty || !items.length))
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="repository-board">
      {!field ? <p className="p-8 text-sm text-muted-foreground">{t(options.length ? 'kanban.groupBy' : 'kanban.noField')}</p> :
        <div ref={board} onScroll={(event) => positions.set(axis, event.currentTarget.scrollLeft)}
          className="flex min-h-0 flex-1 gap-3 overflow-x-auto overscroll-x-contain p-4 md:px-5">
          <DndContext sensors={sensors} collisionDetection={pointerWithin}
            onDragStart={({ active }) => setDragging(items.find((item) => item.id === active.id) ?? null)}
            onDragCancel={() => setDragging(null)}
            onDragEnd={({ active, over }) => {
              const id = over?.data.current?.optionId
              const item = items.find((row) => row.id === active.id)
              if (item && typeof id === 'string') move(item, id)
              setDragging(null)
            }}>
            {visible.map((group) => (
              <Column key={group.id} group={group} positions={positions} positionKey={JSON.stringify([axis, group.id])}
                onAdd={onAdd ? () => onAdd(group.id ? [{ propertyId: field.id, value: { optionId: group.id } }] : []) : undefined}>
                {group.items.map((item) => {
                  const parent = selectLibraryDataParent(item, parentFields)
                  return <Card key={item.id} item={item} compact={settings.compact} groups={groups}
                    parent={parent ? titles.get(parent.id) : parentFields.length ? repoName : undefined}
                    owner={displayValue(item, owner)} fields={fields} showUpdatedAt={showUpdatedAt} saving={saving.has(item.id)}
                    busy={isPending(item)} canMove={Boolean(onMove) && !isPending(item)}
                    onSelect={() => onSelect(item)} onChange={(id) => move(item, id)} />
                })}
              </Column>
            ))}
            <DragOverlay dropAnimation={null}>
              {dragging && <div className="rounded-lg border border-primary bg-background p-3 text-sm font-medium shadow-md">{dragging.name}</div>}
            </DragOverlay>
          </DndContext>
        </div>}
    </div>
  )
}
