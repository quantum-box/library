import { Link } from '@tanstack/react-router'
import {
  DndContext, DragOverlay, KeyboardCode, KeyboardSensor, MouseSensor, TouchSensor,
  pointerWithin, rectIntersection, useDraggable, useDroppable, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragOverEvent, type KeyboardCoordinateGetter, type UniqueIdentifier,
} from '@dnd-kit/core'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@tachyon-sdk/native-ui'
import { ChevronRight, FileText, GripVertical, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { appendLibraryChildPageBlock, moveLibraryDataToParent } from '../lib/libraryTable/childData'
import { fetchLibraryDataTree, type LibraryDataTreeEntry } from '../lib/recordsApi'
import { useSidebarTreeExpansion, useSidebarTreeOrder } from '../lib/ui/useSidebarPreferences'
import { DATA_TREE_CHANGED_EVENT } from '../lib/ui/workspaceEvents'

interface TreeProps {
  org: string
  repo: string
  operatorId?: string
  databaseId?: string
  currentPageId?: string
  mobile?: boolean
  onNavigate?: () => void
}

const canDropOn = (source: UniqueIdentifier, target: UniqueIdentifier, ancestors: readonly string[]) =>
  source !== target && !ancestors.includes(String(source))

type SidebarDropPosition = 'before' | 'after' | 'under'

function getSameParentDropPosition(
  active: DragEndEvent['active'],
  over: NonNullable<DragEndEvent['over']>,
  deltaY: number,
  pointerDrag: boolean,
): SidebarDropPosition {
  if (!pointerDrag) return deltaY < 0 ? 'before' : 'after'
  const dragged = active.rect.current.translated
  if (!dragged || over.rect.height <= 0) return deltaY < 0 ? 'before' : 'after'
  const offset = dragged.top + dragged.height / 2 - over.rect.top
  const edge = over.rect.height * 0.25
  if (offset < edge) return 'before'
  if (offset > over.rect.height - edge) return 'after'
  return 'under'
}

const pageCollisions: CollisionDetection = (args) => {
  const candidates = args.droppableContainers.filter(({ id, data }) =>
    canDropOn(args.active.id, id, data.current?.ancestors ?? []),
  )
  const detect = args.pointerCoordinates ? pointerWithin : rectIntersection
  return detect({ ...args, droppableContainers: candidates })
}

const getPageDragCoordinates: KeyboardCoordinateGetter = (event, { active, context }) => {
  if (event.code !== 'ArrowUp' && event.code !== 'ArrowDown') return
  event.preventDefault()
  const current = context.over?.rect ?? context.collisionRect
  if (!current) return
  const direction = event.code === 'ArrowDown' ? 1 : -1
  const next = context.droppableContainers.getEnabled()
    .filter(({ id, data }) => canDropOn(active, id, data.current?.ancestors ?? []))
    .flatMap(({ id }) => {
      const rect = context.droppableRects.get(id)
      return rect && direction * (rect.top - current.top) > 0 ? [rect] : []
    })
    .sort((first, second) => direction * (first.top - second.top))[0]
  if (next) return { x: next.left, y: next.top }
}

interface TreeInteraction {
  opened: ReadonlySet<string>
  toggle: (id: string) => void
  moving: boolean
  moveSource: PageReference | null
  startMove: (source: PageReference) => void
  chooseDestination: (parent: PageReference) => void
  sortPages: (parentId: string | undefined, items: LibraryDataTreeEntry[]) => LibraryDataTreeEntry[]
  reorderPages: (parentId: string | undefined, sourceId: string, targetId: string, after: boolean, siblingIds: string[]) => Promise<void>
  dropIndicator: { pageId: string; position: 'before' | 'after' | 'under' } | null
}

type PageReference = Pick<LibraryDataTreeEntry, 'id' | 'name'>

function BranchToggle({ name, open, controls, onClick }: {
  name: string
  open: boolean
  controls: string
  onClick: () => void
}) {
  const { t } = useI18n()
  return (
    <button
      type="button"
      aria-label={t('sidebar.tree.toggle', { name })}
      aria-expanded={open}
      aria-controls={controls}
      className="flex h-7 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-md:h-10 max-md:w-8"
      onClick={onClick}
    >
      <ChevronRight className={`size-3.5 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
    </button>
  )
}

export function SidebarRepositoryTree({ name, visible, children, viewerId, ...tree }: TreeProps & {
  name: string
  visible: boolean
  children: ReactNode
  viewerId?: string
}) {
  const { t } = useI18n()
  const { open, opened, toggleRepository, updatePage } = useSidebarTreeExpansion({ ...tree, viewerId })
  const { sortPages, reorderPages } = useSidebarTreeOrder(tree)
  const [revision, setRevision] = useState(0)
  const [dragName, setDragName] = useState<string | null>(null)
  const [dropIndicator, setDropIndicator] = useState<TreeInteraction['dropIndicator']>(null)
  const [reorderFeedback, setReorderFeedback] = useState<string | null>(null)
  const [reorderFailed, setReorderFailed] = useState(false)
  const [moveSource, setMoveSource] = useState<PageReference | null>(null)
  const [moveFeedback, setMoveFeedback] = useState<{
    status: 'moving' | 'moved' | 'failed' | 'linkFailed'
    source: PageReference
    destination: PageReference
  } | null>(null)
  const moving = useRef(false)
  const pointerDrag = useRef(true)
  const movePrompt = useRef<HTMLDivElement>(null)
  const id = useId()
  const { org, repo, operatorId, databaseId } = tree
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: getPageDragCoordinates,
      keyboardCodes: {
        start: [KeyboardCode.Space],
        cancel: [KeyboardCode.Esc],
        end: [KeyboardCode.Space, KeyboardCode.Enter, KeyboardCode.Tab],
      },
    }),
  )

  const movePage = async (source: PageReference, destination: PageReference, retry = false) => {
    if (moving.current) return
    const target = { org, repo, operatorId, databaseId }
    let moved = retry
    moving.current = true
    setMoveSource(null)
    setMoveFeedback({ status: 'moving', source, destination })
    try {
      const child = retry ? source : await moveLibraryDataToParent(target, source.id, destination.id)
      moved = true
      updatePage(destination.id, 'open')
      await appendLibraryChildPageBlock(target, destination.id, child, { retry })
      setMoveFeedback({ status: 'moved', source, destination })
    } catch {
      setMoveFeedback({ status: moved ? 'linkFailed' : 'failed', source, destination })
    } finally {
      moving.current = false
    }
  }

  const handleDrop = ({ active, over, delta }: DragEndEvent) => {
    setDragName(null)
    setDropIndicator(null)
    if (!over || active.id === over.id) return
    const sourceParentId = active.data.current?.parentId as string | null | undefined
    const targetParentId = over.data.current?.parentId as string | null | undefined
    const sameParent = (sourceParentId ?? null) === (targetParentId ?? null)
    const position = sameParent
      ? getSameParentDropPosition(active, over, delta.y, pointerDrag.current)
      : 'under'
    if (sameParent && position !== 'under') {
      const siblingIds = Array.isArray(active.data.current?.siblingIds)
        ? active.data.current.siblingIds as string[]
        : []
      const pageName = String(active.data.current?.name ?? t('common.untitled'))
      setReorderFeedback(null)
      setReorderFailed(false)
      void reorderPages(sourceParentId, String(active.id), String(over.id), position === 'after', siblingIds)
        .then(() => setReorderFeedback(pageName))
        .catch(() => setReorderFailed(true))
      return
    }
    if (!canDropOn(active.id, over.id, over.data.current?.ancestors ?? [])) return
    setReorderFeedback(null)
    void movePage(
      { id: String(active.id), name: String(active.data.current?.name ?? t('common.untitled')) },
      { id: String(over.id), name: String(over.data.current?.name ?? t('common.untitled')) },
    )
  }

  const handleDragOver = ({ active, over, delta }: DragOverEvent) => {
    if (!over || active.id === over.id) {
      setDropIndicator(null)
      return
    }
    const sourceParentId = active.data.current?.parentId as string | null | undefined
    const targetParentId = over.data.current?.parentId as string | null | undefined
    const sameParent = (sourceParentId ?? null) === (targetParentId ?? null)
    setDropIndicator({
      pageId: String(over.id),
      position: sameParent
        ? getSameParentDropPosition(active, over, delta.y, pointerDrag.current)
        : 'under',
    })
  }

  useEffect(() => {
    if (visible && open && moveSource) movePrompt.current?.focus()
  }, [visible, open, moveSource])

  useEffect(() => {
    const refresh = (event: Event) => {
      const { detail } = event as CustomEvent<{ org: string; repo: string }>
      if (detail.org === org && detail.repo === repo) setRevision((value) => value + 1)
    }
    window.addEventListener(DATA_TREE_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(DATA_TREE_CHANGED_EVENT, refresh)
  }, [org, repo])

  return (
    <div onKeyDown={(event) => {
      if (event.key === 'Escape' && moveSource) {
        event.stopPropagation()
        setMoveSource(null)
      }
    }}>
      <div className="flex min-w-0 items-center">
        {visible && <BranchToggle name={name} open={Boolean(open)} controls={id} onClick={() => {
          setMoveSource(null)
          toggleRepository()
        }} />}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {visible && open && moveSource && (
        <div
          ref={movePrompt}
          tabIndex={-1}
          className="my-1 flex items-center justify-between gap-1.5 rounded-md bg-muted px-2 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span role="status">{t('sidebar.tree.selectDestination', { name: moveSource.name })}</span>
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-1 hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setMoveSource(null)}
          >
            {t('common.cancel')}
          </button>
        </div>
      )}
      {open === undefined ? <div id={id} hidden /> : (
        <DndContext
          sensors={sensors}
          collisionDetection={pageCollisions}
          onDragOver={handleDragOver}
          onDragStart={({ active, activatorEvent }) => {
            pointerDrag.current = activatorEvent.type !== 'keydown'
            setMoveFeedback(null)
            setReorderFeedback(null)
            setReorderFailed(false)
            setDragName(String(active.data.current?.name ?? t('common.untitled')))
          }}
          onDragCancel={() => {
            setDragName(null)
            setDropIndicator(null)
          }}
          onDragEnd={handleDrop}
          accessibility={{
            screenReaderInstructions: { draggable: t('sidebar.tree.moveInstructions') },
            announcements: {
              onDragStart: ({ active }) => t('sidebar.tree.pickedUp', { name: String(active.data.current?.name ?? '') }),
              onDragOver: ({ active, over }) => {
                if (!over || active.id === over.id) return undefined
                const sourceParentId = active.data.current?.parentId as string | null | undefined
                const targetParentId = over.data.current?.parentId as string | null | undefined
                if ((sourceParentId ?? null) === (targetParentId ?? null)) {
                  const position = getSameParentDropPosition(active, over, 0, pointerDrag.current)
                  return position === 'under'
                    ? t('sidebar.tree.dropUnder', { parent: String(over.data.current?.name ?? '') })
                    : t('sidebar.tree.dropReorder', { name: String(over.data.current?.name ?? '') })
                }
                return t('sidebar.tree.dropUnder', { parent: String(over.data.current?.name ?? '') })
              },
              onDragEnd: () => undefined,
              onDragCancel: () => t('sidebar.tree.moveCancelled'),
            },
          }}
        >
          <SidebarPageBranch
            {...tree} id={id} active={visible && open} revision={revision} depth={0} ancestors={[]}
            interaction={{
              opened, toggle: (pageId) => updatePage(pageId, 'toggle'), moving: moveFeedback?.status === 'moving', moveSource,
              sortPages, reorderPages, dropIndicator,
              startMove: (source) => {
                setMoveFeedback(null)
                setMoveSource(source)
              },
              chooseDestination: (parent) => {
                if (moveSource) void movePage(moveSource, parent)
              },
            }}
          />
          {typeof document !== 'undefined' && createPortal(
            <DragOverlay dropAnimation={null}>
              {dragName !== null && (
                <div className="inline-flex max-w-56 items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground shadow-md">
                  <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{dragName}</span>
                </div>
              )}
            </DragOverlay>, document.body,
          )}
        </DndContext>
      )}
      {visible && open && moveFeedback?.status === 'moving' && (
        <p role="status" className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {t('common.saving')}
        </p>
      )}
      {visible && open && moveFeedback?.status === 'failed' && (
        <p role="alert" className="px-2 py-1 text-xs text-destructive">
          {t('sidebar.tree.moveFailed', { name: moveFeedback.source.name })}
        </p>
      )}
      {visible && open && moveFeedback?.status === 'linkFailed' && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 px-2 py-1 text-xs text-destructive">
          <span>{t('sidebar.tree.moveLinkFailed')}</span>
          <button type="button" className="underline" onClick={() => void movePage(moveFeedback.source, moveFeedback.destination, true)}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {moveFeedback?.status === 'moved' && (
        <p role="status" className="sr-only">
          {t('sidebar.tree.moved', { name: moveFeedback.source.name, parent: moveFeedback.destination.name })}
        </p>
      )}
      {reorderFeedback !== null && (
        <p role="status" className="sr-only">{t('sidebar.tree.reordered', { name: reorderFeedback })}</p>
      )}
      {reorderFailed && (
        <p role="alert" className="px-2 py-1 text-xs text-destructive">{t('sidebar.tree.reorderFailed')}</p>
      )}
    </div>
  )
}

interface BranchProps extends TreeProps {
  id: string
  parentId?: string
  active: boolean
  revision: number
  depth: number
  ancestors: readonly string[]
  interaction: TreeInteraction
}

interface BranchContents {
  items: LibraryDataTreeEntry[]
  revision?: number
  nextPage?: number
  failedPage?: number
}

function SidebarPageBranch({ id, parentId, active, revision, depth, ancestors, interaction, ...tree }: BranchProps) {
  const { t } = useI18n()
  const { org, repo, operatorId } = tree
  const target = useMemo(() => ({ org, repo, operatorId }), [org, repo, operatorId])
  const [contents, setContents] = useState<BranchContents>({ items: [] })
  const [manualLoading, setManualLoading] = useState(false)
  const request = useRef<AbortController>(null)
  const needsLoad = contents.revision !== revision
  const loading = needsLoad || manualLoading
  const { items, nextPage } = contents
  const failedPage = loading ? undefined : contents.failedPage
  const orderedItems = interaction.sortPages(parentId, items)
  const siblingIds = orderedItems.map(({ id: pageId }) => pageId)

  const load = useCallback((page: number) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    void fetchLibraryDataTree(target, parentId, page, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setContents((current) => {
        if (page === 1) return { ...result, revision }
        const listed = new Set(current.items.map((item) => item.id))
        return {
          revision,
          nextPage: result.nextPage,
          items: [...current.items, ...result.items.filter((item) => !listed.has(item.id))],
        }
      })
      setManualLoading(false)
    }).catch(() => {
      if (controller.signal.aborted) return
      setContents((current) => ({ ...current, revision, failedPage: page }))
      setManualLoading(false)
    })
  }, [target, parentId, revision])

  useEffect(() => {
    if (active && needsLoad) load(1)
  }, [active, load, needsLoad])

  useEffect(() => () => request.current?.abort(), [])

  const requestPage = (page: number) => {
    setManualLoading(true)
    load(page)
  }

  const rowClass = tree.mobile ? 'min-h-10 text-sm' : 'min-h-7 text-xs'
  return (
    <div id={id} hidden={!active}>
      <ul role="list" className={depth < 6 ? 'ml-2.5 border-l border-border pl-1' : undefined}>
        {orderedItems.map((item) => (
          <SidebarPageItem
            key={item.id} {...tree} item={item} parentId={parentId} siblingIds={siblingIds} active={active} revision={revision} depth={depth}
            ancestors={ancestors} interaction={interaction}
          />
        ))}
        {loading && (
          <li>
            <span role="status" className={`flex items-center gap-1.5 px-2 text-muted-foreground ${rowClass}`}>
              <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {t('common.loading')}
            </span>
          </li>
        )}
        {failedPage !== undefined && (
          <li className={`flex flex-wrap items-center gap-x-2 px-2 ${rowClass}`}>
            <span role="alert" className="text-destructive">{t('route.recordLoadFailed')}</span>
            <button type="button" className="underline" onClick={() => requestPage(failedPage)}>{t('common.retry')}</button>
          </li>
        )}
        {!loading && failedPage === undefined && (nextPage !== undefined ? (
          <li>
            <button type="button" className={`px-2 text-muted-foreground hover:text-foreground ${rowClass}`} onClick={() => requestPage(nextPage)}>
              {t('libraryTable.loadMore')}
            </button>
          </li>
        ) : items.length === 0 && (
          <li className={`flex items-center px-2 text-muted-foreground ${rowClass}`}>{t('sidebar.tree.empty')}</li>
        ))}
      </ul>
    </div>
  )
}

function SidebarPageItem({ item, parentId, siblingIds, active, revision, depth, ancestors, interaction, ...tree }: TreeProps & {
  item: LibraryDataTreeEntry
  parentId?: string
  siblingIds: string[]
  active: boolean
  revision: number
  depth: number
  ancestors: readonly string[]
  interaction: TreeInteraction
}) {
  const { t } = useI18n()
  const id = useId()
  const name = item.name || t('common.untitled')
  const open = interaction.opened.has(item.id)
  const current = tree.currentPageId === item.id
  const disabled = !active || interaction.moving
  const [menuOpen, setMenuOpen] = useState(false)
  const { moveSource } = interaction
  const { attributes, listeners, isDragging, setNodeRef: setDragRef, setActivatorNodeRef } = useDraggable({
    id: item.id,
    data: { name, parentId: parentId ?? null, siblingIds },
    disabled: disabled || Boolean(moveSource),
  })
  const { isOver, setNodeRef: setDropRef } = useDroppable({
    id: item.id, data: { name, ancestors, parentId: parentId ?? null, siblingIds }, disabled: disabled || Boolean(moveSource),
  })
  const setRowRef = useCallback((node: HTMLDivElement | null) => {
    setDragRef(node)
    setDropRef(node)
  }, [setDragRef, setDropRef])
  const pageIcon = <FileText className="size-3.5 shrink-0" aria-hidden="true" />
  const pageLabel = <span className="truncate">{name}</span>
  const pageActionsLabel = t('sidebar.tree.pageActions', { name })
  const dropPosition = interaction.dropIndicator?.pageId === item.id ? interaction.dropIndicator.position : null
  const linkClass = `flex min-w-0 flex-1 items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${tree.mobile ? 'h-10 text-sm' : 'h-7 text-xs'}`
  return (
    <li>
      <div
        ref={setRowRef}
        className={`relative flex min-w-0 items-center rounded-md ${isOver && dropPosition === 'under' ? 'bg-primary/10 ring-2 ring-inset ring-primary' : ''} ${isDragging ? 'opacity-40' : ''}`}
      >
        {dropPosition === 'before' && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 -top-px z-10 h-0.5 bg-primary" />}
        {dropPosition === 'after' && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 -bottom-px z-10 h-0.5 bg-primary" />}
        {item.hasChildren ? (
          <BranchToggle name={name} open={open} controls={id} onClick={() => interaction.toggle(item.id)} />
        ) : (
          <span className="w-5 shrink-0 max-md:w-8" aria-hidden="true" />
        )}
        {moveSource ? (
          <button
            type="button"
            disabled={disabled || !canDropOn(moveSource.id, item.id, ancestors)}
            title={name}
            className={`${linkClass} gap-1.5 px-1.5 text-muted-foreground enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-50`}
            onClick={() => interaction.chooseDestination({ id: item.id, name })}
          >
            {pageIcon}
            {pageLabel}
          </button>
        ) : (
          <div className={`flex min-w-0 flex-1 items-center rounded-md ${current ? 'bg-selected font-medium text-foreground' : 'text-muted-foreground'}`}>
            <DropdownMenu open={active && menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={pageActionsLabel}
                  title={pageActionsLabel}
                  disabled={disabled}
                  className={`flex shrink-0 items-center justify-center rounded-md enabled:hover:bg-muted enabled:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[state=open]:bg-muted ${tree.mobile ? 'size-10' : 'h-7 w-6'}`}
                >
                  {pageIcon}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" sideOffset={4}>
                <DropdownMenuItem onSelect={() => interaction.startMove({ id: item.id, name })}>
                  {t('sidebar.tree.chooseDestination')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Link
              ref={setActivatorNodeRef}
              to="/$organization/$repository/data/$recordId"
              params={{ organization: tree.org, repository: tree.repo, recordId: item.id }}
              aria-current={current ? 'page' : undefined}
              aria-describedby={disabled ? undefined : attributes['aria-describedby']}
              aria-keyshortcuts={disabled ? undefined : 'Space'}
              title={name}
              draggable={false}
              {...listeners}
              onContextMenu={(event) => {
                if (!disabled && !isDragging) {
                  event.preventDefault()
                  setMenuOpen(true)
                }
              }}
              onClick={(event) => {
                if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) tree.onNavigate?.()
              }}
              className={`${linkClass} group cursor-grab pl-0.5 pr-1.5 [-webkit-touch-callout:none] hover:bg-muted hover:text-foreground active:cursor-grabbing`}
            >
              <GripVertical className="size-3.5 shrink-0 opacity-0 group-hover:opacity-50 group-focus-visible:opacity-50" aria-hidden="true" />
              {pageLabel}
            </Link>
          </div>
        )}
      </div>
      {item.hasChildren && (
        <SidebarPageBranch
          {...tree} id={id} parentId={item.id} active={active && open} revision={revision} depth={depth + 1}
          ancestors={[...ancestors, item.id]} interaction={interaction}
        />
      )}
    </li>
  )
}
