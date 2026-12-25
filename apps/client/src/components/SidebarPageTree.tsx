import { Link } from '@tanstack/react-router'
import { DndContext, DragOverlay, useDndContext, useDraggable, useDroppable, type DragEndEvent, type Modifier } from '@dnd-kit/core'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@tachyon-sdk/native-ui'
import { ChevronRight, FileText, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { appendLibraryChildPageBlock, moveLibraryDataToParent } from '../lib/libraryTable/childData'
import { fetchLibraryDataTree, type LibraryDataTreeEntry } from '../lib/recordsApi'
import {
  canDropOn, pageCollisions, pageDrop, useSidebarPageSensors, type PageDrop, type PageReference,
} from '../lib/ui/sidebarPageDrag'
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

interface TreeInteraction {
  opened: ReadonlySet<string>
  toggle: (id: string) => void
  moving: boolean
  moveSource: PageReference | null
  startMove: (source: PageReference) => void
  moveToRoot: (source: PageReference) => void
  chooseDestination: (parent: PageReference) => void
  sortPages: (parentId: string | undefined, items: LibraryDataTreeEntry[]) => LibraryDataTreeEntry[]
}

const keepPreviewBesideTree: Modifier = ({ transform }) => ({ ...transform, x: Math.max(0, transform.x) })

// Subscribe to pointer movement only on the current target, not every page in the tree.
export function PageDropIndicator({ pageId }: { pageId: string }) {
  const drop = pageDrop(useDndContext().collisions)
  if (drop?.id !== pageId) return null
  const under = drop.position === 'under'
  return (
    <span
      aria-hidden="true"
      data-drop-position={drop.position}
      className={`pointer-events-none absolute inset-x-0 z-10 ${under
        ? 'inset-y-0 rounded-md bg-primary/10 ring-1 ring-inset ring-primary'
        : `flex h-0.5 items-center rounded-full bg-primary ${drop.position === 'before' ? '-top-px' : '-bottom-px'}`}`}
    >
      {!under && <span className="size-1.5 rounded-full bg-primary" />}
    </span>
  )
}

export function PageDragFeedback({ mobile, onExpand, onDraggingChange }: {
  mobile?: boolean
  onExpand: (id: string) => void
  onDraggingChange?: (dragging: boolean) => void
}) {
  const { t } = useI18n()
  const { active, activatorEvent, collisions } = useDndContext()
  const dragging = Boolean(active)
  const drop = pageDrop(collisions)
  const expandId = activatorEvent?.type !== 'keydown' && drop?.position === 'under' && drop.collapsed
    ? drop.id : undefined

  useEffect(() => {
    if (!expandId) return
    const timer = window.setTimeout(() => onExpand(expandId), 650)
    return () => window.clearTimeout(timer)
  }, [expandId, onExpand])

  useEffect(() => {
    if (!dragging || !onDraggingChange) return
    onDraggingChange(true)
    return () => onDraggingChange(false)
  }, [dragging, onDraggingChange])

  return (
    <>
      <span role="status" className="sr-only">
        {drop && (drop.position === 'under'
          ? t('sidebar.tree.dropUnder', { parent: drop.name })
          : t(drop.position === 'before' ? 'sidebar.tree.dropBefore' : 'sidebar.tree.dropAfter', { name: drop.name }))}
      </span>
      {typeof document !== 'undefined' && createPortal(
        <DragOverlay className="pointer-events-none" dropAnimation={null} modifiers={mobile ? undefined : [keepPreviewBesideTree]}>
          {active && (
            <div
              aria-hidden="true"
              className={`absolute w-max max-w-56 truncate rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground shadow-md ${mobile ? 'bottom-full mb-5' : 'left-full ml-2'}`}
            >
              {active.data.current?.name}
            </div>
          )}
        </DragOverlay>, document.body,
      )}
    </>
  )
}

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
      <ChevronRight className={`size-3.5 motion-safe:transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
    </button>
  )
}

export function SidebarRepositoryTree({ name, visible, children, viewerId, onDraggingChange, ...tree }: TreeProps & {
  name: string
  visible: boolean
  children: ReactNode
  viewerId?: string
  onDraggingChange?: (dragging: boolean) => void
}) {
  const { t } = useI18n()
  const { open, opened, toggleRepository, togglePage, openPages } = useSidebarTreeExpansion({ ...tree, viewerId })
  const { sortPages, reorderPages } = useSidebarTreeOrder(tree, visible && !!open)
  const [revision, setRevision] = useState(0)
  const [previewBranches, setPreviewBranches] = useState<readonly string[]>([])
  const expandOnHover = useCallback((pageId: string) => {
    setPreviewBranches((ids) => ids.includes(pageId) ? ids : [...ids, pageId])
  }, [])
  const [reorderFeedback, setReorderFeedback] = useState<string | null>(null)
  const [reorderFailed, setReorderFailed] = useState(false)
  const [moveSource, setMoveSource] = useState<PageReference | null>(null)
  const [moveFeedback, setMoveFeedback] = useState<{
    status: 'moving' | 'moved' | 'failed' | 'linkFailed'
    source: PageReference
    destination: PageReference | null
  } | null>(null)
  const moving = useRef(false)
  const movePrompt = useRef<HTMLDivElement>(null)
  const id = useId()
  const { org, repo, operatorId, databaseId } = tree
  const sensors = useSidebarPageSensors()

  const placeBeside = (source: PageReference, drop: PageDrop) =>
    reorderPages(drop.parent?.id, source.id, drop.id, drop.position === 'after', drop.siblingIds)

  const movePage = async (
    source: PageReference,
    destination: PageReference | null,
    { retry = false, drop }: { retry?: boolean; drop?: PageDrop } = {},
  ) => {
    if (moving.current) return
    const target = { org, repo, operatorId, databaseId }
    let moved = retry
    moving.current = true
    setMoveSource(null)
    setReorderFailed(false)
    setReorderFeedback(null)
    setMoveFeedback({ status: 'moving', source, destination })
    try {
      const child = retry ? source : await moveLibraryDataToParent(target, source.id, destination?.id ?? null)
      moved = true
      if (destination) openPages([...(drop?.ancestors ?? []), destination.id])
      if (drop && drop.position !== 'under') {
        // The parent change already succeeded even if saving its order fails.
        await placeBeside(source, drop).catch(() => setReorderFailed(true))
      }
      if (destination) await appendLibraryChildPageBlock(target, destination.id, child, { retry })
      setMoveFeedback({ status: 'moved', source, destination })
    } catch {
      setMoveFeedback({ status: moved ? 'linkFailed' : 'failed', source, destination })
    } finally {
      moving.current = false
      setPreviewBranches([])
    }
  }

  const handleDrop = ({ active, collisions }: DragEndEvent) => {
    setPreviewBranches([])
    const drop = pageDrop(collisions)
    const data = active.data.current
    if (!data || !drop) return
    const source = { id: String(active.id), name: String(data.name) }
    const destination = drop.position === 'under' ? drop : drop.parent
    if (data.parentId !== destination?.id) {
      setPreviewBranches(drop.ancestors)
      void movePage(source, destination, { drop })
      return
    }
    if (drop.position === 'under') return
    const offset = drop.position === 'after' ? 1 : -1
    if (drop.siblingIds.indexOf(source.id) === drop.siblingIds.indexOf(drop.id) + offset) return
    void placeBeside(source, drop)
      .then(() => setReorderFeedback(source.name))
      .catch(() => setReorderFailed(true))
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
          autoScroll={{ acceleration: 5, interval: 10, threshold: { x: 0.01, y: 0.08 } }}
          onDragStart={() => {
            setMoveFeedback(null)
            setReorderFeedback(null)
            setReorderFailed(false)
          }}
          onDragCancel={() => setPreviewBranches([])}
          onDragEnd={handleDrop}
          accessibility={{
            screenReaderInstructions: { draggable: t('sidebar.tree.moveInstructions') },
            announcements: {
              onDragStart: ({ active }) => t('sidebar.tree.pickedUp', { name: String(active.data.current?.name ?? '') }),
              onDragOver: () => undefined,
              onDragEnd: () => undefined,
              onDragCancel: () => t('sidebar.tree.moveCancelled'),
            },
          }}
        >
          <SidebarPageBranch
            {...tree} id={id} active={visible && open} revision={revision} depth={0} ancestors={[]}
            interaction={{
              opened: previewBranches.length ? new Set([...opened, ...previewBranches]) : opened,
              toggle: togglePage, moving: moveFeedback?.status === 'moving', moveSource, sortPages,
              startMove: (source) => {
                setMoveFeedback(null)
                setMoveSource(source)
              },
              moveToRoot: (source) => void movePage(source, null),
              chooseDestination: (parent) => {
                if (moveSource) void movePage(moveSource, parent)
              },
            }}
          />
          {visible && open && (
            <PageDragFeedback mobile={tree.mobile} onExpand={expandOnHover} onDraggingChange={onDraggingChange} />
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
          <button type="button" className="underline" onClick={() => void movePage(moveFeedback.source, moveFeedback.destination, { retry: true })}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {moveFeedback?.status === 'moved' && (
        <p role="status" className="sr-only">
          {moveFeedback.destination
            ? t('sidebar.tree.moved', { name: moveFeedback.source.name, parent: moveFeedback.destination.name })
            : t('sidebar.tree.movedToRoot', { name: moveFeedback.source.name })}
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
  parent?: PageReference
  active: boolean
  revision: number
  depth: number
  ancestors: readonly string[]
  interaction: TreeInteraction
}

interface BranchContents {
  items: LibraryDataTreeEntry[]
  revision?: number
  loadedThrough?: number
  nextPage?: number
  failedPage?: number
}

function SidebarPageBranch({ id, parent, active, revision, depth, ancestors, interaction, ...tree }: BranchProps) {
  const { t } = useI18n()
  const { org, repo, operatorId } = tree
  const parentId = parent?.id
  const target = useMemo(() => ({ org, repo, operatorId }), [org, repo, operatorId])
  const [contents, setContents] = useState<BranchContents>({ items: [] })
  const [manualLoading, setManualLoading] = useState(false)
  const request = useRef<AbortController>(null)
  const needsLoad = contents.revision !== revision
  const loading = needsLoad || manualLoading
  const { items, nextPage, loadedThrough = 1 } = contents
  const failedPage = loading ? undefined : contents.failedPage
  const orderedItems = interaction.sortPages(parentId, items)
  const siblingIds = orderedItems.map(({ id: pageId }) => pageId)

  const load = useCallback(async (page: number) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      // A move can shift page boundaries. Refresh the whole visible range
      // together so a destination beyond the first page stays on screen.
      let last = page
      let result = await fetchLibraryDataTree(target, parentId, last, controller.signal)
      const refreshed = [...result.items]
      while (result.nextPage && result.nextPage <= loadedThrough) {
        last = result.nextPage
        result = await fetchLibraryDataTree(target, parentId, last, controller.signal)
        refreshed.push(...result.items)
      }
      if (controller.signal.aborted) return
      const nextPage = result.nextPage
      setContents((current) => {
        const listed = new Map((page === 1 ? [] : current.items).map((item) => [item.id, item]))
        for (const item of refreshed) listed.set(item.id, item)
        return { items: [...listed.values()], revision, loadedThrough: last, nextPage }
      })
    } catch {
      if (controller.signal.aborted) return
      setContents((current) => ({ ...current, revision, failedPage: page }))
    } finally {
      if (!controller.signal.aborted) setManualLoading(false)
    }
  }, [target, parentId, revision, loadedThrough])

  useEffect(() => {
    if (active && needsLoad) void load(1)
  }, [active, load, needsLoad])

  useEffect(() => () => request.current?.abort(), [])

  const requestPage = (page: number) => {
    setManualLoading(true)
    void load(page)
  }

  const rowClass = tree.mobile ? 'min-h-10 text-sm' : 'min-h-7 text-xs'
  return (
    <div id={id} hidden={!active}>
      <ul role="list" className={depth < 6 ? 'ml-2.5 border-l border-border pl-1' : undefined}>
        {orderedItems.map((item) => (
          <SidebarPageItem
            key={item.id} {...tree} item={item} parent={parent} siblingIds={siblingIds} active={active} revision={revision} depth={depth}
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

function SidebarPageItem({ item, parent, siblingIds, active, revision, depth, ancestors, interaction, ...tree }: TreeProps & {
  item: LibraryDataTreeEntry
  parent?: PageReference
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
    data: { name, parentId: parent?.id },
    disabled: disabled || Boolean(moveSource),
  })
  const { active: dragging, isOver, setNodeRef: setDropRef } = useDroppable({
    id: item.id,
    data: {
      name, ancestors, parent: parent ?? null, siblingIds, collapsed: item.hasChildren && !open,
    } satisfies Omit<PageDrop, 'id' | 'position'>,
    disabled: disabled || Boolean(moveSource),
  })
  const setRowRef = useCallback((node: HTMLDivElement | null) => {
    setDragRef(node)
    setDropRef(node)
  }, [setDragRef, setDropRef])
  const pageIcon = <FileText className="size-3.5 shrink-0" aria-hidden="true" />
  const pageLabel = <span className="truncate">{name}</span>
  const pageActionsLabel = t('sidebar.tree.pageActions', { name })
  const pageStyle = current
    ? 'bg-selected font-medium text-foreground'
    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  const linkClass = `flex min-w-0 flex-1 items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${tree.mobile ? 'h-10 text-sm' : 'h-7 text-xs'}`
  return (
    <li className={isDragging ? 'opacity-40' : undefined}>
      <div ref={setRowRef} className="relative flex min-w-0 items-center">
        {isOver && <PageDropIndicator pageId={item.id} />}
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
          <div className={`flex min-w-0 flex-1 items-center rounded-md ${pageStyle} ${dragging ? 'pointer-events-none' : ''}`}>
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
                {parent && (
                  <DropdownMenuItem onSelect={() => interaction.moveToRoot({ id: item.id, name })}>
                    {t('sidebar.tree.moveToRoot')}
                  </DropdownMenuItem>
                )}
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
              className={`${linkClass} cursor-pointer select-none pl-0.5 pr-1.5 [-webkit-touch-callout:none]`}
            >
              {pageLabel}
            </Link>
          </div>
        )}
      </div>
      {item.hasChildren && (
        <SidebarPageBranch
          {...tree} id={id} parent={{ id: item.id, name }} active={active && open} revision={revision} depth={depth + 1}
          ancestors={[...ancestors, item.id]} interaction={interaction}
        />
      )}
    </li>
  )
}
