import { compareDecimal, compareQuantity } from '../lib/numericPropertyConfig'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type SetStateAction } from 'react'
import { BranchDialog } from './branches/BranchDialog'
import { retainNewFocus } from '../lib/ui/retainNewFocus'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
} from '@tachyon-sdk/native-ui'
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable'
import {
  AlertCircle,
  ArrowUpRight,
  PanelRightOpen,
  FileText,
  X,
  ChevronsDown,
  ChevronRight,
  GitBranch,
  Inbox,
  ListTree,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
} from 'lucide-react'
import {
  createColumnHelper,
  type Cell,
  getCoreRowModel,
  getExpandedRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  canDeleteLibraryData,
  fetchLibraryDataDetail,
  fetchLibraryRepoProperties,
  fetchLibraryRepoTableData,
  libraryPageSize,
  libraryDataToRecord,
  normalizeLibraryPropertyType,
  RecordApiError,
  type LibraryDataItem,
  type LibraryProperty,
} from '../lib/recordsApi'
import {
  fetchRichTextTemplates,
  createRepositoryProperty,
  deleteRepositoryProperty,
  isRepositoryPermissionError,
  updateRepositoryProperty,
  type RichTextTemplate,
  type RepositoryPropertyDraft,
} from '../lib/repositorySettingsApi'
import { addLibraryData, deleteLibraryData, updateLibraryData } from '../lib/libraryTable/libraryDataCrud'
import {
  forgetData,
  forgetDataPages,
  peekRepoTable,
  readRepoTable,
  rememberRepoTable,
  warmDataDetails,
  type CachedRepoTable,
} from '../lib/libraryReadCache'
import {
  bodyPropertyValue,
  getBodyProperty,
} from '../lib/libraryTable/bodyProperty'
import {
  getLibraryDataPropertyValue,
  propertyValueDisplayText,
  propertyValueText,
} from '../lib/libraryTable/libraryPropertyFormat'
import { LibraryPropertyCell } from '../lib/libraryTable/libraryPropertyCells'
import { libraryRowSearchText } from '../lib/libraryTable/libraryRowSearchText'
import { createLibraryRelationRecordLoader, type LibraryRelationRecordLoader } from '../lib/libraryTable/relationRecords'
import {
  LibraryNameEditableCell,
  LibraryPropertyEditableCell,
} from '../lib/libraryTable/libraryPropertyEditableCell'
import {
  canRenameProperty,
  newPropertyDraft,
  propertyOptionDraft,
  propertyRenameDraft,
  type SavePropertyOption,
} from '../lib/libraryTable/propertyDrafts'
import {
  columnWidth,
  defaultListLayout,
  orderedProperties,
  reorderProperties,
  resetTableLayout,
  showsUpdatedAt,
  setColumnWidth,
  togglePropertyHidden,
  visibleProperties,
} from '../lib/libraryTable/tableLayout'
import type { DatabaseViewDefinition } from '../lib/databaseViews/types'
import type { DatabaseRecord } from '../data/mock'
import { filterRecordsForDatabaseView, recordFilterCount, sortRecordsForDatabaseView } from '../lib/databaseViews/databaseViews'
import { useRepositoryLayout } from '../lib/libraryTable/useRepositoryLayout'
import { RepositorySession, recordRevision, sameRevisions } from '../lib/libraryTable/repositorySession'
import { useRepositoryMove } from '../lib/libraryTable/useRepositoryMove'
import { appendLibraryChildPageBlock, createLibraryChildData, newLibraryChildDataId } from '../lib/libraryTable/childData'
import { RepositoryContents } from './libraryTable/RepositoryContents'
import { RepositorySidePage, type RenderSidePage } from './libraryTable/RepositorySidePage'
import { TableSelect } from './libraryTable/TableSelect'
import { BulkEditBar } from './libraryTable/BulkEdit'
import { useBulkSelection } from './libraryTable/useBulkSelection'
import { canBulkEdit } from '../lib/libraryTable/bulkEdit'
import { SummaryCell, SummarySettings } from './libraryTable/RelationSummary'
import { useRelationSummary } from './libraryTable/useRelationSummary'
import { RepositoryFilters } from './libraryTable/RepositoryFilters'
import { ColumnFilter } from './libraryTable/ViewConditions'
import { QuickRow } from './libraryTable/QuickRow'
import { BoardSettings, RepositoryBoard } from './libraryTable/RepositoryBoard'
import { TimelineView } from './TimelineView'
import { LibraryTableColumnHeader } from './libraryTable/LibraryTableColumnHeader'
import { AddPropertyMenu } from './libraryTable/AddPropertyMenu'
import { ColumnVisibilityMenu } from './libraryTable/ColumnVisibilityMenu'
import { LibraryDeleteDataDialog } from './LibraryDeleteDataDialog'
import { Kbd } from './Kbd'
import { useIsMobileViewport } from '../lib/ui/useIsMobileViewport'
import { DATA_TREE_CHANGED_EVENT } from '../lib/ui/workspaceEvents'
import { useLibraryTableTree, type LibraryTableRow } from '../lib/libraryTable/useLibraryTableTree'
import { useListingScope, type PageScope } from '../lib/libraryTable/useListingScope'
import { inheritConditions, supportsListing } from '../lib/databaseViews/conditions'
import { useLoadMoreOnScroll } from '../lib/libraryTable/useLoadMoreOnScroll'
import { useMemberProperties } from '../lib/libraryTable/useMemberProperties'
import { useI18n, t as translate, collator } from '../i18n'

const ROW_HEIGHT = 42
const ACTIONS_COLUMN_WIDTH = 40
const SUMMARY_COLUMN_WIDTH = 158
const ADD_COLUMN_WIDTH = 40
const MIN_COLUMN_WIDTH = 80

/* A card is taller than a table row and its height varies with how many
   properties carry a value, so this is only the first guess the virtualizer
   corrects by measuring. */
const MOBILE_CARD_ESTIMATED_HEIGHT = 132
const columnHelper = createColumnHelper<LibraryTableRow>()

// Our column functions are templates without hooks. Using them as component
// types remounts every editor on a new column definition, e.g. when another
// row finishes saving. Keep state in the keyed cell's child components.
function renderCell(cell: Cell<LibraryTableRow, unknown>): ReactNode {
  const template = cell.column.columnDef.cell
  return typeof template === 'function' ? template(cell.getContext()) as ReactNode : template
}

function LibraryTableBranchControls({ name, open, loading, failed, more, mobile, onToggle, onLoadMore }: {
  name: string
  open: boolean
  loading: boolean
  failed: boolean
  more: boolean
  mobile: boolean
  onToggle: () => void
  onLoadMore: () => void
}) {
  const { t } = useI18n()
  const hitArea = mobile ? 'relative z-20 size-8 -my-1' : 'size-6'
  return (
    <>
      <button
        type="button"
        className={`${hitArea} flex shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
        aria-label={t('sidebar.tree.toggle', { name })}
        aria-expanded={open}
        aria-busy={open && loading}
        onClick={(event) => { event.stopPropagation(); onToggle() }}
      >
        {open && loading
          ? <RefreshCw className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          : <ChevronRight className={`size-3.5 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />}
      </button>
      {open && !loading && (failed || more) && (
        <button
          type="button"
          title={t(failed ? 'common.retry' : 'libraryTable.loadMore')}
          aria-label={t(failed ? 'libraryTable.retryChildren' : 'libraryTable.loadMoreChildren', { name })}
          className={`${hitArea} flex shrink-0 items-center justify-center rounded hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${failed ? 'text-destructive' : 'text-muted-foreground'}`}
          onClick={(event) => { event.stopPropagation(); onLoadMore() }}
        >
          {failed ? <RefreshCw className="size-3.5" aria-hidden="true" /> : <ChevronsDown className="size-3.5" aria-hidden="true" />}
        </button>
      )}
    </>
  )
}

interface LibraryTableViewProps {
  view?: DatabaseViewDefinition
  viewTabs?: ReactNode
  onChangeView?: (next: SetStateAction<DatabaseViewDefinition>) => void
  onRecordSaved?: (record: DatabaseRecord) => void
  renderSidePage?: RenderSidePage
  session?: RepositorySession
  org: string
  repo: string
  operatorId?: string
  repoLabel?: string
  /** The repository's immutable id, which names its cached table when known. */
  databaseId?: string
  /** Changes when this repository's shared record projection changes. */
  recordsRevision?: ReadonlyMap<string, string>
  selectedDataId?: string | null
  onSelectData: (item: LibraryDataItem) => void
  /** Called with a blank record the moment "New" has created it, so the
   *  caller can open it for editing instead of leaving it in the list. */
  onDataCreated?: (item: LibraryDataItem) => void
  /** Create a record the way "New" does, as the keyboard shortcut asks. */
  createRequested?: boolean
  onCreateRequestHandled?: () => void
  onDataDeleted?: (dataId: string) => void
  globalFilter?: string
  onGlobalFilterChange?: (value: string) => void
}

function repositoryLoadErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  return translate('libraryTable.loadFailed')
}

const PENDING_DATA_ID_PREFIX = 'pending-data-'

function createPendingLibraryDataId(): string {
  const randomId = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${PENDING_DATA_ID_PREFIX}${randomId}`
}

function isPendingLibraryDataId(id: string): boolean {
  return id.startsWith(PENDING_DATA_ID_PREFIX)
}

/**
 * Phone rendering of one row. The desktop table is 900px+ wide before the
 * repository's own properties are counted, so on a phone the same data is laid
 * out as a card instead of something to be panned sideways. Values are
 * read-only here: editing happens in the detail panel a tap opens.
 */
const MOBILE_CARD_PROPERTY_LIMIT = 5

function LibraryDataCard({
  item,
  properties,
  relationLoader,
  selected,
  disabled,
  canDelete,
  saving,
  onSelect,
  onDelete,
  branchControl,
  summary,
  showUpdatedAt,
}: {
  item: LibraryDataItem
  properties: LibraryProperty[]
  relationLoader: LibraryRelationRecordLoader
  selected: boolean
  disabled: boolean
  canDelete: boolean
  saving: boolean
  onSelect: () => void
  onDelete: () => void
  branchControl?: ReactNode
  summary?: ReactNode
  showUpdatedAt: boolean
}) {
  const { t, formatDate, formatCount } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const values = properties
    .map((property) => {
      const value = getLibraryDataPropertyValue(item, property.id)
      const text = value ? propertyValueDisplayText(property, value) : undefined
      return text?.trim() ? { property, text: text.trim() } : undefined
    })
    .filter((entry): entry is { property: LibraryProperty; text: string } => Boolean(entry))
  const shownProperties = expanded ? values : values.slice(0, MOBILE_CARD_PROPERTY_LIMIT)

  return (
    <div
      data-testid="library-table-card"
      aria-busy={saving || isPendingLibraryDataId(item.id) || undefined}
      className={`relative w-full rounded-lg border p-3.5 text-left shadow-soft transition-colors ${
        selected ? 'border-primary bg-selected' : 'border-border bg-surface'
      }`}
    >
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        aria-label={t('libraryTable.openNamed', { name: item.name })}
        disabled={disabled}
        className="absolute inset-0 z-10 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onSelect}
      />
      <div className="flex items-start gap-2">
        {branchControl}
        <span className="min-w-0 flex-1 wrap-anywhere text-[15px] font-semibold leading-snug text-foreground">
          {item.name}
        </span>
        {(saving || isPendingLibraryDataId(item.id)) && (
          <RefreshCw className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
        )}
        {canDelete ? (
          <button
            type="button"
            data-testid={`library-table-delete-${item.id}`}
            className="relative z-20 -my-1 -mr-1 flex size-9 shrink-0 items-center justify-center rounded-md text-subtle-foreground hover:bg-destructive/10 hover:text-destructive"
            disabled={disabled || saving}
            aria-label={t('repoSettings.deleteNamed', { name: item.name })}
            onClick={onDelete}
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {summary}
      {shownProperties.length > 0 && (
        <dl className="mt-2 space-y-1.5">
          {shownProperties.map(({ property, text }) => (
            <div key={property.id} className="flex min-w-0 items-center justify-between gap-3 text-xs">
              <dt className="max-w-1/2 shrink-0 truncate text-muted-foreground">{property.displayName ?? property.name}</dt>
              <dd className="min-w-0 truncate text-right text-foreground">
                {property.typ === 'Relation' || property.typ === 'Parent' ? (
                  <div className="relative z-20">
                    <LibraryPropertyCell property={property} item={item} compact relationLoader={relationLoader} />
                  </div>
                ) : property.typ === 'Member' || property.typ === 'Select' || property.typ === 'MultiSelect' || property.typ === 'Id'
                  ? <LibraryPropertyCell property={property} item={item} compact />
                  : text}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {values.length > MOBILE_CARD_PROPERTY_LIMIT && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="relative z-20 mt-1 flex min-h-8 items-center gap-1.5 rounded text-xs text-muted-foreground hover:text-foreground">
          <ChevronRight className={`size-3.5 ${expanded ? '-rotate-90' : 'rotate-90'}`} aria-hidden />
          {t('viewSettings.properties')}
          <span className="tabular-nums">{formatCount(shownProperties.length)}/{formatCount(values.length)}</span>
        </button>
      )}
      {showUpdatedAt && item.updatedAt && (
        <div className="mt-2.5 border-t border-border/60 pt-2 text-2xs text-subtle-foreground">
          {t('table.column.updated')} ·{' '}
          {formatDate(item.updatedAt, { month: 'short', day: 'numeric' }) ?? item.updatedAt}
        </div>
      )}
    </div>
  )
}

/**
 * Where the table on screen came from.
 *
 * - `none`: nowhere yet. The only state that shows a spinner in its place.
 * - `cached`: what this device drew last time, while the listing is asked
 *   for again. Wait for the listing to verify the current property schema.
 * - `listed`: the Library API's answer, from this visit.
 */
type TableSource = 'none' | 'cached' | 'listed'

/**
 * One table per repository.
 *
 * Keyed, so that moving to another repository starts from that repository's
 * own remembered rows -- or from nothing -- rather than from the last one's.
 */
export function LibraryTableView(props: LibraryTableViewProps) {
  return (
    <RepositoryTable
      key={`${props.databaseId ?? ''}:${props.org}/${props.repo}:${props.operatorId ?? ''}`}
      {...props}
    />
  )
}

function RepositoryTable({
  org,
  repo,
  operatorId,
  repoLabel,
  databaseId,
  recordsRevision,
  selectedDataId,
  onSelectData: selectData,
  view, viewTabs, onChangeView, session, onRecordSaved, renderSidePage,
  onDataCreated,
  createRequested = false,
  onCreateRequestHandled,
  onDataDeleted,
  globalFilter: controlledGlobalFilter,
  onGlobalFilterChange,
}: LibraryTableViewProps) {
  const { t, tPlural, locale, formatDate } = useI18n()
  const [localSession] = useState(() => new RepositorySession())
  const repositorySession = session ?? localSession
  const { edits, positions, timelines, boards } = repositorySession
  const pending = useSyncExternalStore(edits.subscribe, edits.snapshot)
  const savingIds = useMemo(() => new Set(
    [...pending].filter(([, entry]) => !entry.error).map(([id]) => id)
  ), [pending])
  const saving = savingIds.size > 0
  const viewKey = view?.id ?? ''
  const mode = view?.type ?? 'table'
  const sideTriggers = useRef(new Map<string, HTMLButtonElement>())
  const [side, setSide] = useState<{ item: LibraryDataItem; view: string; originId: string } | null>(null)
  const isList = mode === 'list'
  const tabular = mode === 'table' || isList
  if (side && (side.view !== viewKey || !tabular)) setSide(null)
  const sideId = side?.item.id
  // A delayed create must not pull the reader away from another view or
  // from a page opened in the meantime, even if they switched back.
  const activeView = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    activeView.current = Symbol()
    return () => { activeView.current = null }
  }, [sideId, viewKey])
  function closeSide() {
    setSide(null)
    if (!side) return
    // Sorting and a completed edit may have replaced the virtualized cell.
    requestAnimationFrame(() => {
      const button = sideTriggers.current.get(side.originId) ?? sideTriggers.current.get(side.item.id)
      button?.focus({ preventScroll: true })
    })
  }
  const onSelectData = useCallback((item: LibraryDataItem) => {
    if (isPendingLibraryDataId(item.id)) return
    selectData(edits.snapshot().get(item.id)?.draft ?? item)
  }, [edits, selectData])
  const [branchesOpen, setBranchesOpen] = useState(false)
  const dataOptionsRef = useRef<HTMLButtonElement>(null)
  const openBranchesNext = useRef(false)
  const [internalGlobalFilter, setInternalGlobalFilter] = useState('')
  const globalFilter = controlledGlobalFilter ?? internalGlobalFilter
  const setGlobalFilter = onGlobalFilterChange ?? setInternalGlobalFilter
  const optionFilters = view?.filters.options
  const [pageScope, setPageScope] = useState<PageScope>({ key: '[]', localOnly: false })
  const hasRecordFilters = Boolean(view && recordFilterCount(view.filters))
  const repoTarget = useMemo(
    () => ({ org, repo, operatorId, repoName: repoLabel, ...(databaseId ? { databaseId } : {}) }),
    [databaseId, org, repo, operatorId, repoLabel]
  )
  const relationLoader = useMemo(
    () => createLibraryRelationRecordLoader(),
    [],
  )
  /** What names this repository's remembered table. */
  const cacheTarget = useMemo(() => ({ org, repo, databaseId }), [databaseId, org, repo])
  // Read once, in the render that mounts the table, so a table this device
  // has drawn before is on screen in the first frame rather than the second.
  const [cachedTable] = useState<CachedRepoTable | null>(() => peekRepoTable(cacheTarget))
  const [items, setItems] = useState<LibraryDataItem[]>(() => cachedTable?.items ?? [])
  // A filtered slice cannot seed or persist the unfiltered tree root.
  const treeFallback = useMemo(() => pageScope.key === '[]' ? items : [], [items, pageScope.key])
  const itemsRef = useRef(items)
  itemsRef.current = items
  const [properties, setProperties] = useState<LibraryProperty[]>(
    () => cachedTable?.properties ?? []
  )
  const displayProperties = useMemberProperties(properties, org, operatorId)
  const { layout, setLayout, updateLayout, sorting, setSorting, pinnedColumns, toggleColumnPin, resetColumnPins } =
    useRepositoryLayout(org, repo, view, properties, isList, onChangeView)
  const { filterKey, request, typing } = useListingScope(view?.filters, globalFilter, layout.sort, displayProperties, locale)
  const searching = Boolean(globalFilter.trim() || hasRecordFilters || request)
  const treeEnabled = (mode === 'list' || (mode === 'table' && layout.hierarchy === true)) && !searching
  const [cachedRepoId, setCachedRepoId] = useState(() => cachedTable?.repoId)
  const [backingDatabaseId, setBackingDatabaseId] = useState(() => cachedTable?.databaseId)
  const [cachedRepoName, setCachedRepoName] = useState(() => cachedTable?.repoName)
  const {
    rows: treeRows, branches, opened, reset: resetTree,
    toggle: toggleBranch, loadMore: loadTreePage, updateItem: updateTreeItem,
    insertRootItem: insertTreeItem,
    replaceItem: replaceTreeItem,
    removeItem: removeTreeItem,
    restoreItem: restoreTreeItem,
  } = useLibraryTableTree(repoTarget, treeEnabled, setProperties, treeFallback, properties, positions.get(viewKey)?.opened, viewKey)
  const rootBranch = branches.get(null)
  const [source, setSourceState] = useState<TableSource>(cachedTable ? 'cached' : 'none')
  /** Read where a callback needs the source as of now, not as of its render. */
  const sourceRef = useRef(source)
  const recordsRevisionRef = useRef(recordsRevision)
  const pendingRecordsRefreshRef = useRef(false)
  const setSource = useCallback((next: TableSource) => {
    sourceRef.current = next
    setSourceState(next)
  }, [])
  /** A listing request in flight, whether or not something is on screen. */
  const [refreshing, setRefreshing] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [nextPage, setNextPage] = useState<number | null>(() => cachedTable?.nextPage ?? null)
  const [totalItems, setTotalItems] = useState<number | null>(
    () => cachedTable?.totalItems ?? null
  )
  const [error, setError] = useState<string | null>(null)
  const listingError = treeEnabled
    ? rootBranch?.failedPage === 1 ? t('libraryTable.loadFailed') : null
    : error
  /** Nothing to show yet, and nothing has gone wrong. */
  const changingFilters = !treeEnabled && filterKey !== pageScope.key
  const loading = treeEnabled ? !rootBranch : (changingFilters || source === 'none') && error === null
  /** Rows on screen that the listing has not confirmed. */
  const stale = changingFilters || (!treeEnabled && source === 'cached')
  /**
   * The listing failed with nothing to show in its place.
   *
   * Only then does the error take the table's place. A table that is on
   * screen stays there with the error above it: rows that may be out of date
   * are more use than none.
   */
  const listingFailed = listingError !== null && (treeEnabled || changingFilters || source === 'none')
  const viewRefreshing = treeEnabled ? loading || Boolean(rootBranch?.cached) : refreshing
  /**
   * A later page's failure, kept apart from `error`.
   *
   * `error` replaces the table; a page that failed to append must not, or a
   * timeout on page 2 would take away the rows the reader is reading.
   */
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  /**
   * Which listing the component is showing. Switching repositories reuses
   * this component, so an outstanding page from the previous repository
   * would otherwise append its rows to the new one's table.
   */
  const listing = useRef(0)
  const duringListing = useRef<{
    saved: Map<string, LibraryDataItem>
    added: Set<string>
  } | null>(null)
  const pageRequest = useRef(0)
  const pendingDeletedDataIdsRef = useRef(new Set<string>())
  const [mutationError, setMutationError] = useState<string | null>(null)
  /** A Property mutation in flight, and what it said when it failed. */
  const [propertyBusy, setPropertyBusy] = useState(false)
  const [propertyError, setPropertyError] = useState<string | null>(null)
  /**
   * Set once the repository has refused a Property write.
   *
   * A listing says nothing about who may change the Properties behind it, so
   * this table learns it the only way it can -- by being told no -- and then
   * stops offering the actions rather than showing the same refusal again.
   */
  const [propertyWritesDenied, setPropertyWritesDenied] = useState(false)
  const [creatingRow, setCreatingRow] = useState(false)
  const creatingRowRef = useRef(false)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [initialValues, setInitialValues] = useState<LibraryDataItem['propertyData']>([])
  const [createTemplateId, setCreateTemplateId] = useState('')
  const [richTextTemplates, setRichTextTemplates] = useState<RichTextTemplate[]>([])
  const [templatesLoading, setTemplatesLoading] = useState(false)
  const [templateLoadError, setTemplateLoadError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<LibraryDataItem | null>(null)
  const [canDeleteData, setCanDeleteData] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const parentRef = useRef<HTMLDivElement>(null)
  const cardScrollRef = useRef<HTMLDivElement>(null)
  const contentsRef = useRef<HTMLDivElement>(null)
  const [missingLink, setMissingLink] = useState<{ parent: string; child: LibraryDataItem } | null>(null)
  const isMobileViewport = useIsMobileViewport()

  useEffect(() => {
    let cancelled = false
    void canDeleteLibraryData(operatorId).then((allowed) => {
      if (!cancelled) setCanDeleteData(allowed)
    })
    return () => {
      cancelled = true
    }
  }, [operatorId])

  /** What the Property mutations address: the repository, by username. */
  const propertyTarget = useMemo(
    () => ({ orgUsername: org, repoUsername: repo, ...(operatorId ? { operatorId } : {}) }),
    [operatorId, org, repo]
  )

  const bodyProperty = useMemo(() => getBodyProperty(properties), [properties])

  useEffect(() => {
    if (bodyProperty?.typ !== 'RichText') {
      setRichTextTemplates([])
      setTemplatesLoading(false)
      setTemplateLoadError(null)
      return
    }
    let cancelled = false
    setRichTextTemplates([])
    setTemplatesLoading(true)
    setTemplateLoadError(null)
    void fetchRichTextTemplates(propertyTarget)
      .then((templates) => {
        if (!cancelled) setRichTextTemplates(templates)
      })
      .catch((loadError: unknown) => {
        if (cancelled) return
        if (isRepositoryPermissionError(loadError)) {
          setRichTextTemplates([])
          return
        }
        setTemplateLoadError(loadError instanceof Error ? loadError.message : t('richTextTemplates.loadFailed'))
      })
      .finally(() => {
        if (!cancelled) setTemplatesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [bodyProperty, propertyTarget, t])

  const reloadFlat = useCallback(async () => {
    const token = ++listing.current
    const saved = new Map<string, LibraryDataItem>()
    const added = new Set<string>()
    duringListing.current = { saved, added }
    setRefreshing(true)
    setLoadingMore(false)
    setError(null)
    setLoadMoreError(null)
    try {
      const payload = request
        ? await fetchLibraryRepoTableData(repoTarget, 1, request)
        : await fetchLibraryRepoTableData(repoTarget)
      if (token !== listing.current) return
      setPageScope({ key: filterKey, localOnly: Boolean(payload.localFiltersOnly), resolved: payload.resolved })
      // A creation can finish while an older refresh is still in flight.
      // Retain its row once, whether the response already lists it or not.
      for (const item of payload.items) added.delete(item.id)
      const extra = [...added].map((id) => saved.get(id)!)
      setItems((current) => [
        ...current.filter((item) => isPendingLibraryDataId(item.id)),
        ...payload.items
          .filter((item) => !pendingDeletedDataIdsRef.current.has(item.id))
          .map((item) => saved.get(item.id) ?? item),
        ...extra,
      ])
      setProperties(payload.properties)
      setCachedRepoId(payload.repoId)
      setBackingDatabaseId(payload.databaseId)
      setCachedRepoName(payload.repoName)
      setNextPage(payload.nextPage ?? null)
      const pendingCreates = itemsRef.current.filter((item) => isPendingLibraryDataId(item.id)).length
      setTotalItems((current) => pendingDeletedDataIdsRef.current.size > 0
        ? current
        : payload.totalItems === null || payload.totalItems === undefined
          ? null
          : Math.max(0, payload.totalItems + pendingCreates + extra.length))
      setSource('listed')
    } catch (loadError: unknown) {
      if (token !== listing.current) return
      console.warn('Failed to load Library repository table data', loadError)
      // Whatever is on screen stays; see `listingFailed`.
      setError(repositoryLoadErrorMessage(loadError))
    } finally {
      if (duringListing.current?.saved === saved) duringListing.current = null
      if (token === listing.current) setRefreshing(false)
    }
  }, [filterKey, request, repoTarget, setSource])

  const [summaryRevision, refreshSummary] = useState(0)
  const reload = useCallback(() => {
    refreshSummary((r) => r + 1)
    if (treeEnabled) resetTree()
    else void reloadFlat()
  }, [reloadFlat, resetTree, treeEnabled])

  // The rows here open onto record pages; have theirs ready to draw.
  useEffect(() => {
    warmDataDetails()
  }, [])

  /**
   * The remembered table, for the mount that could not have it at once.
   *
   * `peekRepoTable` answers only once the store is open, and on the first
   * table of a session it may not be yet. Whichever of this and the listing
   * lands first is drawn; the listing always wins over this.
   */
  useEffect(() => {
    if (sourceRef.current !== 'none') return
    let cancelled = false
    void readRepoTable(cacheTarget).then((cached) => {
      if (cancelled || !cached || sourceRef.current !== 'none') return
      setItems(cached.items.map((item) => duringListing.current?.saved.get(item.id) ?? item))
      setProperties(cached.properties)
      setCachedRepoId(cached.repoId)
      setBackingDatabaseId(cached.databaseId)
      setCachedRepoName(cached.repoName)
      setNextPage(cached.nextPage)
      setTotalItems(cached.totalItems)
      setSource('cached')
    })
    return () => {
      cancelled = true
    }
  }, [cacheTarget, setSource, treeEnabled])

  /**
   * Remember the table as it now stands, for the next visit to draw at once.
   *
   * Persist the first confirmed page. Unacknowledged edits stay in the
   * signed-in repository session and never leak into the read cache.
   */
  useEffect(() => {
    // A filtered page must never replace the repository's unfiltered cache,
    // including while returning to the all-rows view.
    if (source === 'none' || request || pageScope.key !== '[]') return
    const pageSize = libraryPageSize()
    const persistedItems = items.filter((item) => !isPendingLibraryDataId(item.id))
    rememberRepoTable(
      cacheTarget,
      {
        items: persistedItems.slice(0, pageSize),
        properties,
        nextPage: persistedItems.length > pageSize
          ? 2
          : nextPage,
        totalItems: totalItems === null
          ? null
          : Math.max(0, totalItems - (items.length - persistedItems.length)),
        ...(cachedRepoId ? { repoId: cachedRepoId } : {}),
        ...(backingDatabaseId ? { databaseId: backingDatabaseId } : {}),
        ...(cachedRepoName ? { repoName: cachedRepoName } : {}),
      }
    )
  }, [backingDatabaseId, cacheTarget, cachedRepoId, cachedRepoName, request, items, nextPage, pageScope.key, properties, source, totalItems])

  /**
   * Append the next page.
   *
   * Property choices apply before pagination. Free text and local sorting
   * still run on the rows in hand.
   */
  const loadMoreFlat = useCallback(async () => {
    if (nextPage === null || changingFilters) return
    const listingToken = listing.current
    const pageToken = ++pageRequest.current
    const isCurrent = () => listingToken === listing.current && pageToken === pageRequest.current
    setLoadingMore(true)
    setLoadMoreError(null)
    try {
      // A new record above this page can make pages overlap. Follow the
      // server's next page even when fewer unique rows were appended.
      const payload = request && !pageScope.localOnly
        ? await fetchLibraryRepoTableData(repoTarget, nextPage, request)
        : await fetchLibraryRepoTableData(repoTarget, nextPage)
      if (!isCurrent()) return
      setItems((current) => {
        const seen = new Set(current.map((row) => row.id))
        return [
          ...current,
          ...payload.items
            .filter((row) => (
              !pendingDeletedDataIdsRef.current.has(row.id) && !seen.has(row.id)
            )),
        ]
      })
      setNextPage(payload.nextPage ?? null)
      const pendingCreates = itemsRef.current.filter((item) => isPendingLibraryDataId(item.id)).length
      setTotalItems((current) => pendingDeletedDataIdsRef.current.size > 0
        ? current
        : payload.totalItems === null || payload.totalItems === undefined
          ? null
          : Math.max(0, payload.totalItems + pendingCreates))
    } catch (loadError: unknown) {
      if (!isCurrent()) return
      console.warn('Failed to load more Library repository rows', loadError)
      setLoadMoreError(repositoryLoadErrorMessage(loadError))
    } finally {
      if (isCurrent()) setLoadingMore(false)
    }
  }, [changingFilters, request, nextPage, pageScope.localOnly, repoTarget])

  useEffect(() => {
    if (treeEnabled) return
    void reloadFlat()
    return () => { listing.current += 1 }
  }, [reloadFlat, treeEnabled])

  useEffect(() => {
    const refresh = (event: Event) => {
      const { detail } = event as CustomEvent<{ org: string; repo: string }>
      if (detail.org !== org || detail.repo !== repo) return
      if (
        creatingRowRef.current ||
        edits.snapshot().size > 0 ||
        pendingDeletedDataIdsRef.current.size > 0
      ) return
      resetTree()
    }
    window.addEventListener(DATA_TREE_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(DATA_TREE_CHANGED_EVENT, refresh)
  }, [edits, org, repo, resetTree])

  // The repository listing comes from the Library API, while records created
  // in another tab first arrive through the shared Yjs projection. Refresh
  // only this repository's listing when that projection changes.
  const projectionChanged = useEffectEvent((recordsRevision: ReadonlyMap<string, string>) => {
    if (recordsRevisionRef.current === undefined) {
      recordsRevisionRef.current = recordsRevision
      return
    }
    if (sameRevisions(recordsRevisionRef.current, recordsRevision)) return
    recordsRevisionRef.current = recordsRevision
    if (treeEnabled) {
      resetTree()
      return
    }
    if (sourceRef.current !== 'listed') {
      pendingRecordsRefreshRef.current = true
      return
    }
    void reload()
  })

  useEffect(() => {
    if (recordsRevision) projectionChanged(recordsRevision)
  }, [recordsRevision])

  useEffect(() => {
    if (source !== 'listed' || !pendingRecordsRefreshRef.current) return
    pendingRecordsRefreshRef.current = false
    void reload()
  }, [reload, source])

  useEffect(() => {
    const handleAuthChange = () => {
      resetTree()
      if (!treeEnabled) void reloadFlat()
    }
    window.addEventListener('library-auth-change', handleAuthChange)
    return () => window.removeEventListener('library-auth-change', handleAuthChange)
  }, [reloadFlat, resetTree, treeEnabled])

  const asRecord = useCallback((item: LibraryDataItem) => libraryDataToRecord(
    item, displayProperties, repoLabel ?? repo, { orgUsername: org, repoUsername: repo, operatorId },
  ), [displayProperties, operatorId, org, repo, repoLabel])

  const writeEdit = useCallback(async (patch: LibraryDataItem, nameChanged: boolean) => {
    const saved = await updateLibraryData(repoTarget, properties, patch, {
      nameChanged, expectedRecordVersion: patch.recordVersion,
    }).catch(async (error: unknown) => {
      // A Live body checkpoint advances the version even when the schedule
      // is unchanged. Retry a date-only move once, guarded by the fresh version.
      const base = edits.snapshot().get(patch.id)?.confirmed
      if (!(error instanceof RecordApiError) || error.status !== 409 || nameChanged ||
        !base || !patch.recordVersion || base.recordVersion !== patch.recordVersion ||
        !patch.propertyData.length || !patch.propertyData.every(({ propertyId }) =>
          properties.some((property) => property.id === propertyId && property.typ === 'Date'))) throw error
      const fresh = await fetchLibraryDataDetail(patch.id, repoTarget).catch(() => null)
      if (!fresh || !fresh.item.recordVersion || fresh.item.name !== base.name ||
        patch.propertyData.some(({ propertyId }) =>
          !fresh.properties.some((property) => property.id === propertyId && property.typ === 'Date') ||
          JSON.stringify(getLibraryDataPropertyValue(base, propertyId)) !==
            JSON.stringify(getLibraryDataPropertyValue(fresh.item, propertyId)))) throw error
      return updateLibraryData(repoTarget, fresh.properties, patch, {
        nameChanged: false, expectedRecordVersion: fresh.item.recordVersion,
      })
    })
    // A cache eviction failure must not turn a successful write into a retry.
    await forgetDataPages(cacheTarget, saved.id).catch((error: unknown) => {
      console.warn('Could not clear the old cached page', error)
    })
    return saved
  }, [cacheTarget, edits, properties, repoTarget])

  const publishRecord = useCallback((saved: LibraryDataItem) => {
    if (!onRecordSaved) return
    try {
      const record = asRecord(saved)
      // Ignore only the echo of this write from the shared projection.
      if (recordsRevisionRef.current) {
        recordsRevisionRef.current = new Map(recordsRevisionRef.current).set(record.id, recordRevision(record))
      }
      onRecordSaved(record)
    } catch (error) {
      // The server already accepted this write. Retrying a creation would
      // duplicate the record even if the local projection failed.
      console.warn('Could not update the shared Data list', error)
    }
  }, [asRecord, onRecordSaved])

  useLayoutEffect(() => edits.onCommit((saved, previous) => {
    // A page save can finish while coming back to an empty or cached table.
    // Acknowledge just that row and let the listing finish loading its peers.
    duringListing.current?.saved.set(saved.id, saved)
    setItems((current) => current.map((row) => row.id === saved.id ? saved : row))
    const parentChanged = properties.some((property) => property.typ === 'Parent' && (
      JSON.stringify(getLibraryDataPropertyValue(previous, property.id)?.dataIds ?? []) !==
      JSON.stringify(getLibraryDataPropertyValue(saved, property.id)?.dataIds ?? [])
    ))
    if (parentChanged) resetTree()
    else updateTreeItem(saved)
    publishRecord(saved)
    // A row can leave the result set after an edit. Recompute the total
    // and the next offset so the first row on the next page isn't skipped.
    if (request?.view || request?.filters?.some(({ propertyId }) =>
      JSON.stringify(getLibraryDataPropertyValue(previous, propertyId)) !==
      JSON.stringify(getLibraryDataPropertyValue(saved, propertyId)))) void reloadFlat()
  }), [edits, request, properties, publishRecord, reloadFlat, resetTree, updateTreeItem])

  const handlePropertyCommit = useCallback(
    (previous: LibraryDataItem, next: LibraryDataItem, baseVersion?: string) => {
      if (isPendingLibraryDataId(previous.id)) return
      if (!edits.canCommit(previous, next, baseVersion)) {
        setMutationError(t('recordContext.conflict'))
        return
      }
      edits.edit(previous, next, writeEdit)
    },
    [edits, t, writeEdit],
  )

  const handleNameCommit = useCallback(
    (item: LibraryDataItem, name: string, baseVersion?: string) => handlePropertyCommit(item, { ...item, name }, baseVersion),
    [handlePropertyCommit],
  )

  // The toolbar opens a new page with its title selected. A title entered at
  // the end of the table adds a row in place and keeps the reader in the list.
  const createRow = useCallback(async (
    templateId?: string, values: LibraryDataItem['propertyData'] = [], inlineName?: string,
  ) => {
    if (creatingRowRef.current || changingFilters || typing) return false
    const name = inlineName ?? translate('common.untitled')
    const origin = activeView.current
    creatingRowRef.current = true
    setCreatingRow(true)
    setMutationError(null)
    const optimisticId = createPendingLibraryDataId()
    try {
      const template = richTextTemplates.find((candidate) => candidate.id === templateId)
      const initial = inheritConditions(properties, request?.filters ?? [], request?.view?.conditions ?? [],
        Boolean(request?.view?.matchAny), pageScope.resolved, values)
      const propertyData = template && bodyProperty?.typ === 'RichText'
        ? [...initial, {
          propertyId: bodyProperty.id,
          value: bodyPropertyValue(bodyProperty, template.richText),
        }]
        : initial
      const now = new Date().toISOString()
      const optimisticItem: LibraryDataItem = {
        id: optimisticId,
        name,
        createdAt: now,
        updatedAt: now,
        propertyData,
      }
      setItems((current) => inlineName ? [...current, optimisticItem] : [optimisticItem, ...current])
      setTotalItems((current) => current === null ? null : current + 1)
      insertTreeItem(optimisticItem, Boolean(inlineName))
      const created = await addLibraryData(repoTarget, properties, {
        name,
        propertyData,
      })
      duringListing.current?.saved.set(created.id, created)
      duringListing.current?.added.add(created.id)
      setItems((current) => {
        const rest = current.filter((item) => item.id !== optimisticId && item.id !== created.id)
        return inlineName ? [...rest, created] : [created, ...rest]
      })
      replaceTreeItem(optimisticId, created)
      insertTreeItem(created, Boolean(inlineName))
      setCreateDialogOpen(false)
      setCreateTemplateId('')
      if (!inlineName && origin === activeView.current) onDataCreated?.(created)
      else if (activeView.current) publishRecord(created)
      // A default can only satisfy part of a compound filter. Re-evaluate
      // after the write, including the new record's true position when sorted.
      if (request && activeView.current === origin) void reloadFlat()
      return true
    } catch (createError: unknown) {
      setItems((current) => current.filter((item) => item.id !== optimisticId))
      setTotalItems((current) => current === null ? null : Math.max(0, current - 1))
      removeTreeItem(optimisticId)
      setMutationError(repositoryLoadErrorMessage(createError))
      return false
    } finally {
      creatingRowRef.current = false
      setCreatingRow(false)
    }
  }, [
    bodyProperty,
    changingFilters,
    typing,
    request,
    pageScope.resolved,
    reloadFlat,
    insertTreeItem,
    onDataCreated,
    publishRecord,
    properties,
    removeTreeItem,
    replaceTreeItem,
    repoTarget,
    richTextTemplates,
  ])

  const handleCreateRow = useCallback((values: LibraryDataItem['propertyData'] = []) => {
    if (creatingRowRef.current) return
    if (bodyProperty?.typ === 'RichText' && (templatesLoading || richTextTemplates.length > 0)) {
      setCreateTemplateId('')
      setInitialValues(values)
      setCreateDialogOpen(true)
      return
    }
    void createRow(undefined, values)
  }, [bodyProperty, createRow, richTextTemplates.length, templatesLoading])

  async function addChild(parent: LibraryDataItem) {
    if (creatingRowRef.current) return
    const origin = activeView.current
    creatingRowRef.current = true
    setCreatingRow(true)
    setMutationError(null)
    try {
      const { item, properties: next } = await createLibraryChildData(
        repoTarget, parent.id, newLibraryChildDataId(), t('common.untitled'),
      )
      setProperties(next)
      resetTree()
      if (!opened.has(parent.id)) toggleBranch(parent.id)
      if (bodyProperty?.typ === 'RichText') {
        try {
          await appendLibraryChildPageBlock(repoTarget, parent.id, item)
        } catch {
          setMissingLink({ parent: parent.id, child: item })
          return
        }
      }
      if (origin === activeView.current) onDataCreated?.(item)
      else if (activeView.current) publishRecord(item)
    } catch (error) {
      setMutationError(repositoryLoadErrorMessage(error))
    } finally {
      creatingRowRef.current = false
      setCreatingRow(false)
    }
  }

  const handleConfirmDelete = useCallback(async () => {
    if (!canDeleteData || !pendingDelete) return
    const deletedItem = pendingDelete
    const originalIndex = items.findIndex((item) => item.id === deletedItem.id)
    const optimistic = treeEnabled
      ? treeRows.some((row) => row.id === deletedItem.id)
      : originalIndex >= 0
    setDeleteBusy(true)
    setDeleteError(null)
    setMutationError(null)
    // A page in flight may use offsets from either side of the deletion.
    listing.current += 1
    pageRequest.current += 1
    setRefreshing(false)
    setLoadingMore(false)
    if (optimistic) {
      pendingDeletedDataIdsRef.current.add(deletedItem.id)
      if (treeEnabled) removeTreeItem(deletedItem.id)
      setItems((current) => current.filter((row) => row.id !== deletedItem.id))
      setTotalItems((current) => current === null ? null : Math.max(0, current - 1))
      setPendingDelete(null)
    }
    try {
      await deleteLibraryData(repoTarget, deletedItem.id)
      pendingDeletedDataIdsRef.current.delete(deletedItem.id)
      // Before the deletion reads as done: the record's page, opened next,
      // draws from the cache in its first frame.
      await forgetData(cacheTarget, deletedItem.id).catch((cacheError: unknown) => {
        console.warn('Could not clear the deleted Data from the local cache', cacheError)
      })
      // Re-read the preceding page to pick up the first unseen row.
      setNextPage((page) => (page === null ? null : Math.max(1, page - 1)))
      if (!optimistic) {
        setItems((current) => current.filter((row) => row.id !== deletedItem.id))
        removeTreeItem(deletedItem.id)
      }
      onDataDeleted?.(deletedItem.id)
      setPendingDelete(null)
    } catch (deleteErr: unknown) {
      const message = deleteErr instanceof RecordApiError && deleteErr.status === 409
        ? translate('recordContext.referenced') : repositoryLoadErrorMessage(deleteErr)
      if (optimistic) {
        pendingDeletedDataIdsRef.current.delete(deletedItem.id)
        if (treeEnabled) {
          restoreTreeItem(deletedItem)
        }
        setItems((current) => current.some((row) => row.id === deletedItem.id)
          ? current
          : [...current.slice(0, originalIndex), deletedItem, ...current.slice(originalIndex)])
        setTotalItems((current) => current === null ? null : current + 1)
        setMutationError(message)
      } else {
        setDeleteError(message)
      }
    } finally {
      setDeleteBusy(false)
    }
  }, [
    cacheTarget,
    canDeleteData,
    items,
    onDataDeleted,
    pendingDelete,
    removeTreeItem,
    repoTarget,
    restoreTreeItem,
    treeEnabled,
    treeRows,
  ])

  /** Row writes, which a remembered row may not make; see `TableSource`. */
  const rowLocked = stale || typing || deleteBusy || (treeEnabled && Boolean(rootBranch?.cached))
  const canSelect = useCallback((item: LibraryDataItem) => !isPendingLibraryDataId(item.id) &&
    sideId !== item.id && !edits.snapshot().has(item.id) && !pendingDeletedDataIdsRef.current.has(item.id),
  [edits, sideId])
  const bulk = useBulkSelection({
    repository: JSON.stringify([org, repo, databaseId, operatorId]),
    scope: JSON.stringify([org, repo, databaseId, operatorId, viewKey, mode, filterKey, treeEnabled]),
    locked: rowLocked || loading || listingFailed || creatingRow,
    eligible: canSelect,
    write: (patch) => writeEdit(patch, false),
    onFinish: (saved) => {
      const visible = new Map(itemsRef.current.map((item) => [item.id, item.recordVersion]))
      const changed = new Map(saved.filter((item) => {
        const version = visible.get(item.id)
        return !version || !item.recordVersion || BigInt(version) <= BigInt(item.recordVersion)
      }).map((item) => [item.id, item]))
      setItems((current) => current.map((item) => changed.get(item.id) ?? item))
      for (const item of changed.values()) publishRecord(item)
      reload()
    },
  })
  const { renderCheckbox } = bulk
  const rowWritesLocked = rowLocked || bulk.busy
  // The C shortcut can land between a search keystroke and its server
  // response. Wait for the matching defaults, but never follow a view switch.
  const createRequestSeen = useRef(false)
  const requestOrigin = useRef<symbol | null>(null)
  useEffect(() => {
    if (!createRequested) {
      createRequestSeen.current = false
      requestOrigin.current = null
      return
    }
    if (createRequestSeen.current) return
    requestOrigin.current ??= activeView.current
    const sameView = requestOrigin.current === activeView.current
    if (sameView && !listingError && (loading || typing || (stale && viewRefreshing))) return
    createRequestSeen.current = true
    onCreateRequestHandled?.()
    if (sameView && !rowWritesLocked && !listingFailed) handleCreateRow()
  }, [createRequested, handleCreateRow, listingError, listingFailed, loading, onCreateRequestHandled,
    rowWritesLocked, stale, typing, viewRefreshing, viewKey])

  /** Property writes, which replace a whole definition that may be out of date. */
  const propertyWritesOpen = !propertyWritesDenied && !stale && !pending.size && !bulk.busy

  /** Every Property in the reader's order, hidden ones included. */
  const arrangedProperties = useMemo(
    () => orderedProperties(displayProperties, layout),
    [layout, displayProperties]
  )
  const shownProperties = useMemo(
    () => visibleProperties(displayProperties, layout),
    [layout, displayProperties]
  )

  // Rows can be sorted by a property that is not shown. The table still
  // needs its column, kept out of sight.
  const sortedProperty = arrangedProperties.find((p) =>
    layout.sort?.id === `property:${p.id}` && layout.hidden.includes(p.id))

  const showUpdatedAt = showsUpdatedAt(shownProperties, layout, isList)
  const resultIdentifier = globalFilter.trim()
    ? properties.find((p) => p.typ === 'Id' && layout.hidden.includes(p.id)) : undefined

  const handleCreateProperty = useCallback(
    async (draft: RepositoryPropertyDraft) => {
      setPropertyBusy(true)
      setPropertyError(null)
      try {
        const created = await createRepositoryProperty(propertyTarget, draft)
        setProperties((current) => [
          ...current,
          {
            id: created.id,
            name: created.name,
            displayName: created.displayName ?? created.name,
            typ: normalizeLibraryPropertyType(created.typ),
            // The two Property shapes disagree about whether an option carries
            // an id: the settings API models one that has not been saved yet,
            // and a Property coming back from the server always has.
            meta: created.meta
              ? {
                  ...(created.meta.options
                    ? {
                        options: created.meta.options
                          .filter((option) => Boolean(option.id))
                          .map((option) => ({
                            id: option.id as string,
                            key: option.key,
                            name: option.name,
                          })),
                      }
                    : {}),
                  ...(typeof created.meta.autoGenerate === 'boolean'
                    ? { autoGenerate: created.meta.autoGenerate }
                    : {}),
                  ...(created.meta.databaseId
                    ? { databaseId: created.meta.databaseId }
                    : {}),
                  ...(typeof created.meta.includeTime === 'boolean'
                    ? { includeTime: created.meta.includeTime }
                    : {}),
                  ...(created.meta.dateFormat
                    ? { dateFormat: created.meta.dateFormat }
                    : {}),
                  ...(created.meta.timeFormat
                    ? { timeFormat: created.meta.timeFormat }
                    : {}),
                }
              : null,
          },
        ])
        return created.id
      } catch (createError: unknown) {
        if (isRepositoryPermissionError(createError)) setPropertyWritesDenied(true)
        setPropertyError(repositoryLoadErrorMessage(createError))
        return null
      } finally {
        setPropertyBusy(false)
      }
    },
    [propertyTarget]
  )

  const handleSaveOption = useCallback<SavePropertyOption>(
    async (property, label, original) => {
      setPropertyBusy(true)
      try {
        // An update replaces the entire column. Re-read it so another editor's
        // new choices and unrelated label changes travel back with this one.
        const latest = (await fetchLibraryRepoProperties(repoTarget)).find((entry) => entry.id === property.id)
        if (!latest || latest.typ !== property.typ) throw new Error(t('libraryTable.optionsChanged'))
        const { draft, identifier } = propertyOptionDraft(latest, label, original)
        const saved = await updateRepositoryProperty(propertyTarget, property.id, draft)
        const options = saved.meta?.options?.flatMap(({ id, key, name }) => id ? [{ id, key, name }] : [])
        const option = options?.find((entry) => entry.key === identifier)
        if (!option || (original && option.id !== original.id)) throw new Error(t('libraryTable.optionsChanged'))
        setProperties((current) => current.map((entry) => entry.id === property.id
          ? { ...latest, meta: { ...latest.meta, options } }
          : entry))
        return option.id
      } catch (error) {
        if (isRepositoryPermissionError(error)) {
          setPropertyWritesDenied(true)
          throw new Error(t('repoSettings.permissionRequired'))
        }
        throw error
      } finally {
        setPropertyBusy(false)
      }
    },
    [propertyTarget, repoTarget, t],
  )

  const handleRenameProperty = useCallback(
    async (property: LibraryProperty, name: string) => {
      const displayName = name.trim()
      const draft = propertyRenameDraft(property, displayName)
      if (!draft) return
      setPropertyBusy(true)
      setMutationError(null)
      // Renamed on screen first: the header is what the reader just typed in,
      // and a round trip that fails puts the old name back below.
      setProperties((current) =>
        current.map((entry) => (
          entry.id === property.id ? { ...entry, displayName } : entry
        ))
      )
      try {
        await updateRepositoryProperty(propertyTarget, property.id, draft)
      } catch (renameError: unknown) {
        if (isRepositoryPermissionError(renameError)) setPropertyWritesDenied(true)
        setProperties((current) =>
          current.map((entry) => (
            entry.id === property.id ? { ...entry, displayName: property.displayName } : entry
          ))
        )
        setMutationError(repositoryLoadErrorMessage(renameError))
      } finally {
        setPropertyBusy(false)
      }
    },
    [propertyTarget]
  )

  const handleDeleteProperty = useCallback(
    async (property: LibraryProperty) => {
      setPropertyBusy(true)
      setMutationError(null)
      try {
        await deleteRepositoryProperty(propertyTarget, property.id)
        setProperties((current) => current.filter((entry) => entry.id !== property.id))
        // A personal arrangement ignores ids it no longer knows. Leaving them
        // keeps the deletion from showing up as an unsaved change.
        if (!view || view.shared) updateLayout({
          ...layout,
          order: layout.order.filter((id) => id !== property.id),
          hidden: layout.hidden.filter((id) => id !== property.id),
          widths: Object.fromEntries(
            Object.entries(layout.widths).filter(([id]) => id !== property.id)
          ),
        })
        // The loaded rows still carry values for the Property that just went
        // away, and nothing renders them once its column is gone. Re-reading
        // the listing here would be a request tied to this repository landing
        // in whatever repository the reader has moved on to.
        setItems((current) =>
          current.map((row) => ({
            ...row,
            propertyData: row.propertyData.filter(
              (entry) => entry.propertyId !== property.id
            ),
          }))
        )
      } catch (deletePropertyError: unknown) {
        if (isRepositoryPermissionError(deletePropertyError)) setPropertyWritesDenied(true)
        setMutationError(repositoryLoadErrorMessage(deletePropertyError))
      } finally {
        setPropertyBusy(false)
      }
    },
    [layout, propertyTarget, updateLayout, view]
  )

  const handleColumnDragEnd = useCallback(
    (event: DragEndEvent) => {
      const movedId = String(event.active.id)
      const overId = event.over ? String(event.over.id) : null
      if (!overId || pinnedColumns.has(`property:${movedId}`) !== pinnedColumns.has(`property:${overId}`)) return
      updateLayout(reorderProperties(properties, layout, movedId, overId))
    },
    [layout, pinnedColumns, properties, updateLayout]
  )

  /**
   * Column resizing, run from the header's grip rather than through the table
   * model: the width has to outlive the render anyway, so the drag writes
   * straight into the arrangement the reader keeps.
   */
  const beginResize = useCallback(
    (columnId: string, nominalWidth: number) =>
      (event: React.MouseEvent | React.TouchEvent) => {
        event.preventDefault()
        event.stopPropagation()
        const startX = 'touches' in event ? event.touches[0].clientX : event.clientX
        // The table stretches to fill a viewport wider than its columns ask
        // for, so the rendered header is the only honest starting width: the
        // nominal one would make the column jump on the first movement.
        const header = (event.target as HTMLElement).closest('th')
        const startWidth = header?.getBoundingClientRect().width ?? nominalWidth
        let width = startWidth
        const move = (moveEvent: MouseEvent | TouchEvent) => {
          const clientX =
            'touches' in moveEvent ? moveEvent.touches[0]?.clientX ?? startX : moveEvent.clientX
          width = Math.max(MIN_COLUMN_WIDTH, startWidth + (clientX - startX))
          setLayout((current) => setColumnWidth(current, columnId, width))
        }
        const end = () => {
          document.removeEventListener('mousemove', move)
          document.removeEventListener('mouseup', end)
          document.removeEventListener('touchmove', move)
          document.removeEventListener('touchend', end)
          updateLayout(setColumnWidth(layout, columnId, width))
        }
        document.addEventListener('mousemove', move)
        document.addEventListener('mouseup', end)
        document.addEventListener('touchmove', move)
        document.addEventListener('touchend', end)
      },
    [layout, setLayout, updateLayout]
  )

  const branchControl = useCallback((item: LibraryTableRow, mobile = false) => {
    if (!treeEnabled) return null
    if (!item.hasChildren) return <span className={`${mobile ? 'w-8' : 'w-6'} shrink-0`} aria-hidden="true" />
    const branch = branches.get(item.id)
    return (
      <LibraryTableBranchControls
        name={item.name}
        open={opened.has(item.id)}
        loading={!branch || Boolean(branch.loadingMore)}
        failed={branch?.failedPage !== undefined}
        more={branch?.nextPage !== undefined}
        mobile={mobile}
        onToggle={() => toggleBranch(item.id)}
        onLoadMore={() => loadTreePage(item.id)}
      />
    )
  }, [branches, loadTreePage, opened, toggleBranch, treeEnabled])

  const renderSideButton = useCallback((item: LibraryTableRow) => renderSidePage && (
    <button type="button" data-testid={`library-table-side-${item.id}`}
      ref={(button) => {
        if (button) sideTriggers.current.set(item.id, button)
        else sideTriggers.current.delete(item.id)
      }}
      aria-label={t('libraryTable.openSide', { name: item.name })}
      title={t('libraryTable.openSide', { name: item.name })}
      aria-pressed={sideId === item.id}
      className={`hidden size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-selected @min-[980px]/repo:flex
        ${isList ? 'pointer-fine:opacity-0 focus-visible:opacity-100 group-hover/entry:opacity-100 aria-pressed:opacity-100' : ''}`}
      disabled={isPendingLibraryDataId(item.id)}
      onClick={(event) => {
        event.stopPropagation()
        setSide(sideId === item.id ? null : { item, view: viewKey, originId: item.id })
      }}>
      <PanelRightOpen className="size-3.5" aria-hidden />
    </button>
  ), [isList, renderSidePage, sideId, t, viewKey])

  const renderProperty = useCallback((item: LibraryTableRow, property: LibraryProperty) => (
    <LibraryPropertyEditableCell
      item={item}
      property={property}
      disabled={rowWritesLocked || sideId === item.id || pending.get(item.id)?.conflicted || isPendingLibraryDataId(item.id)}
      activation="single"
      surface={isList ? 'list' : 'table'}
      relationLoader={relationLoader}
      onSaveOption={propertyWritesOpen && !propertyBusy ? handleSaveOption : undefined}
      onCommit={(next, baseVersion) => handlePropertyCommit(item, next, baseVersion)}
    />
  ), [handlePropertyCommit, handleSaveOption, isList, pending, propertyBusy, propertyWritesOpen, relationLoader, rowWritesLocked, sideId])

  const summary = tabular ? layout.summary : undefined
  const totals = useRelationSummary(repoTarget, summary, treeEnabled ? treeRows : items, summaryRevision, isPendingLibraryDataId)
  const renderSummary = useCallback((item: LibraryTableRow) => summary && !isPendingLibraryDataId(item.id)
    ? <SummaryCell target={repoTarget} settings={summary} page={totals} recordId={item.id} /> : null,
  [repoTarget, summary, totals])

  const compareText = useMemo(() => collator(locale).compare, [locale])
  const columns = useMemo(
    () => [
      ...(canDeleteData
        ? [
            columnHelper.display({
              id: 'actions',
              header: '',
              size: ACTIONS_COLUMN_WIDTH,
              enableSorting: false,
              // The delete icon stays out of the way until the row is under the
              // pointer: one on every row reads as clutter, and as a hazard.
              cell: ({ row }) => (
                <button
                  type="button"
                  data-testid={`library-table-delete-${row.original.id}`}
                  className="flex size-6 items-center justify-center rounded text-subtle-foreground opacity-0 transition hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover/row:opacity-100"
                  disabled={rowWritesLocked || sideId === row.original.id || pending.has(row.original.id) || isPendingLibraryDataId(row.original.id)}
                  title={t('libraryTable.deleteRow')}
                  aria-label={t('repoSettings.deleteNamed', { name: row.original.name })}
                  onClick={(event) => {
                    event.stopPropagation()
                    setPendingDelete(row.original)
                    setDeleteError(null)
                  }}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              ),
            }),
          ]
        : []),
      columnHelper.accessor('name', {
        id: 'name',
        header: t('apiKeys.nameLabel'),
        size: columnWidth(layout, 'name'),
        cell: ({ row }) => (
          <div className="flex min-w-0 items-center gap-1" style={row.depth ? { paddingInlineStart: Math.min(row.depth, 6) * 16 } : undefined}>
            {renderCheckbox(row.original)}
            {branchControl(row.original)}
            {!treeEnabled && <FileText className="mr-1 size-4 shrink-0 text-muted-foreground" aria-hidden />}
            {resultIdentifier && (
              <span className="max-w-24 shrink-0 truncate text-xs tabular-nums text-muted-foreground">
                {getLibraryDataPropertyValue(row.original, resultIdentifier.id)?.id}
              </span>
            )}
            <LibraryNameEditableCell
              item={row.original}
              disabled={rowWritesLocked || sideId === row.original.id || pending.get(row.original.id)?.conflicted || isPendingLibraryDataId(row.original.id)}
              onCommit={(name, baseVersion) => handleNameCommit(row.original, name, baseVersion)}
              showActions={sideId === row.original.id}
            >
              {renderSideButton(row.original)}
              <button
                type="button"
                data-testid={`library-table-open-${row.original.id}`}
                className="flex shrink-0 items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-2xs text-muted-foreground transition hover:text-foreground"
                aria-label={t('libraryTable.openNamed', { name: row.original.name })}
                title={t('libraryTable.openFull')}
                disabled={isPendingLibraryDataId(row.original.id)}
                onClick={(event) => {
                  event.stopPropagation()
                  if (!isPendingLibraryDataId(row.original.id)) onSelectData(row.original)
                }}
              >
                <ArrowUpRight className="size-3" aria-hidden="true" />
                {!renderSidePage && t('libraryTable.openRow')}
              </button>
            </LibraryNameEditableCell>
            {(isPendingLibraryDataId(row.original.id) || pending.has(row.original.id) && !pending.get(row.original.id)?.error) && (
              <RefreshCw className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
            )}
          </div>
        ),
      }),
      ...(summary ? [columnHelper.display({
        id: 'summary',
        header: totals?.source?.name ?? t('relatedStats.title'),
        size: SUMMARY_COLUMN_WIDTH,
        enableSorting: false,
        cell: ({ row }) => renderSummary(row.original),
      })] : []),
      ...(sortedProperty ? [...shownProperties, sortedProperty] : shownProperties).map((property) => {
        // A single-choice field has an order defined by the repository.
        // Sorting by its translated labels would lose that order.
        const options = property.typ === 'Select' && property.meta?.options?.length
          ? new Map(property.meta.options.map((option, index) => [option.id, index])) : null
        const compare = property.typ === 'Quantity' ? compareQuantity
          : ['Decimal', 'Formula', 'Rollup'].includes(property.typ) ? compareDecimal : compareText
        return columnHelper.accessor(
          (item) => {
            const value = getLibraryDataPropertyValue(item, property.id)
            if (options && value?.optionId) return options.get(value.optionId) ?? options.size
            return value ? propertyValueText(property, value) || undefined : undefined
          },
          {
            id: `property:${property.id}`,
            header: property.displayName ?? property.name,
            size: columnWidth(layout, property),
            cell: ({ row }) => renderProperty(row.original, property),
            sortUndefined: 'last',
            sortingFn: options ? 'basic' : (a, b, id) => compare(String(a.getValue(id)), String(b.getValue(id))),
          }
        )
      }),
      columnHelper.accessor('updatedAt', {
        id: 'updatedAt',
        header: t('table.column.updated'),
        size: columnWidth(layout, 'updatedAt'),
        cell: (info) => {
          const value = info.getValue()
          if (!value) return <span className="text-xs text-subtle-foreground">—</span>
          return (
            <span className="whitespace-nowrap text-xs tabular-nums text-subtle-foreground">
              {formatDate(value, { month: 'short', day: 'numeric' }) ?? value}
            </span>
          )
        },
      }),
      // The column the `+` header sits above. Its cells are empty on purpose:
      // it exists so the header has somewhere to live and the row still ends
      // at the table's edge.
      columnHelper.display({
        id: 'add-column',
        header: '',
        size: ADD_COLUMN_WIDTH,
        enableSorting: false,
        cell: () => null,
      }),
    ],
    [
      branchControl,
      canDeleteData,
      layout,
      formatDate,
      compareText,
      handleNameCommit,
      onSelectData,
      pending,
      renderProperty,
      renderSummary,
      renderCheckbox,
      summary,
      totals?.source?.name,
      renderSideButton,
      renderSidePage,
      resultIdentifier,
      sideId,
      treeEnabled,
      rowWritesLocked,
      shownProperties,
      sortedProperty,
      t,
    ]
  )

  // Overlay only the submitted edits. The flat and tree caches always contain
  // confirmed values, so a rejected mutation is never presented as durable.
  const tableData = useMemo(() => {
    function overlay(row: LibraryTableRow): LibraryTableRow {
      const draft = pending.get(row.id)?.draft
      return { ...row, ...draft, children: row.children?.map(overlay), hasChildren: row.hasChildren }
    }
    const source = treeEnabled ? treeRows : changingFilters ? [] : items
    // TanStack caches accessor values by data reference. A label change
    // affects sorting and search even though the option IDs did not change.
    const visible = pending.size ? source.map(overlay) : source.slice()
    const active = Object.entries(optionFilters ?? {}).map(([id, expected]) => ({
      id, expected, type: properties.find((property) => property.id === id)?.typ,
    }))
    const matches = active.length ? visible.filter((item) => active.every(({ id, expected, type }) => {
      const value = getLibraryDataPropertyValue(item, id)
      if (type === 'Member') return expected === 'unassigned' ? !value?.member : value?.member === expected
      if (type === 'Boolean') return String(value?.boolean === true) === expected
      return value?.optionId === expected
    })) : visible
    // Older saved views and incoming links may still carry record-level
    // constraints. Evaluate them once for all repository presentations.
    if (!view || (!hasRecordFilters && (!view.sorting || sorting.length || treeEnabled))) return matches
    const records = matches.map(asRecord)
    const filtered = hasRecordFilters
      ? filterRecordsForDatabaseView(records, { ...view, filters: { ...view.filters, search: '' } })
      : records
    const sorted = sorting.length ? filtered : sortRecordsForDatabaseView(filtered, view, locale)
    const byId = new Map(matches.map((item) => [item.id, item]))
    return sorted.map((record) => byId.get(record.id)!)
  }, [asRecord, changingFilters, hasRecordFilters, items, locale, optionFilters, pending, properties, sorting, treeEnabled, treeRows, view])
  // Keep the view's order within each group. A hidden pin takes no space
  // and returns to the group when the column is shown again.
  const leftColumns = useMemo(() => {
    const ids = ['name', ...shownProperties.map((p) => `property:${p.id}`)]
    if (showUpdatedAt) ids.push('updatedAt')
    const left = ids.filter((id) => pinnedColumns.has(id))
    if (canDeleteData && left.length) left.unshift('actions')
    return left
  }, [canDeleteData, pinnedColumns, shownProperties, showUpdatedAt])
  const table = useReactTable<LibraryTableRow>({
    data: tableData,
    columns,
    getRowId: (item) => item.id,
    getSubRows: (item) => item.children,
    state: { sorting, globalFilter, expanded: true, columnPinning: { left: leftColumns }, columnVisibility: {
      updatedAt: showUpdatedAt, ...(sortedProperty && { [`property:${sortedProperty.id}`]: false }),
    } },
    autoResetPageIndex: false,
    manualFiltering: Boolean(request?.view?.search && pageScope.resolved && !typing),
    manualSorting: Boolean(request?.view?.orderBy && pageScope.resolved),
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: (row, _columnId, filterValue: string) => {
      if (!filterValue.trim()) return true
      return libraryRowSearchText(row.original, displayProperties).includes(filterValue.trim().toLowerCase())
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    columnResizeMode: 'onChange',
  })

  const { rows } = table.getRowModel()
  const visibleItems = useMemo(() => rows.map((row) => row.original), [rows])
  const bulkRows = bulk.rows
  useLayoutEffect(() => { bulkRows.current = visibleItems }, [bulkRows, visibleItems])
  // A search refresh suspends an inverse until the new page is known.
  // Only a real context switch or a conflicting revision retires it.
  const moveScope = JSON.stringify([
    org, repo, operatorId, viewKey, mode, view?.board.groupPropertyId, view?.timeline.startPropertyId, view?.timeline.endPropertyId,
  ])
  const { root, move, undo } = useRepositoryMove(moveScope, items, properties, pending, handlePropertyCommit, rowWritesLocked)
  const timelineRecords = useMemo(() => {
    if (!view || mode !== 'timeline') return []
    return visibleItems.map((item) => ({
      ...asRecord(item), createdAt: item.createdAt ?? '', updatedAt: item.updatedAt ?? item.createdAt ?? '',
    }))
  }, [asRecord, mode, view, visibleItems])
  const schedule = useMemo(() => ({
    items: visibleItems, properties: displayProperties, pending: savingIds, adding: creatingRow,
    creating: isPendingLibraryDataId,
    addField: {
      busy: propertyBusy, error: propertyError,
      create: propertyWritesOpen ? (key: string, label: string) => handleCreateProperty(newPropertyDraft(key, 'DATE', label)) : undefined,
    },
    onEdit: rowWritesLocked ? undefined : move,
    onAdd: rowWritesLocked || searching ? undefined
      : (name: string, values: LibraryDataItem['propertyData']) => createRow(undefined, values, name),
  }), [createRow, creatingRow, handleCreateProperty, move, displayProperties, propertyBusy, propertyError, propertyWritesOpen,
    rowWritesLocked, savingIds, searching, visibleItems])

  // The workspace is kept while the editor is open. Restore the view's
  // position after its rows arrive and keep the search result path separate.
  const positionKey = searching ? viewKey + ':search' : viewKey
  useLayoutEffect(() => {
    const element = mode === 'list' ? contentsRef.current
      : mode === 'table' ? (isMobileViewport ? cardScrollRef.current : parentRef.current) : null
    if (!element || loading) return
    const previous = positions.get(positionKey)
    element.scrollTop = previous?.top ?? 0
    element.scrollLeft = previous?.left ?? 0
    const remember = () => positions.set(positionKey, {
      top: element.scrollTop, left: element.scrollLeft, opened,
    })
    element.addEventListener('scroll', remember)
    return () => {
      remember()
      element.removeEventListener('scroll', remember)
    }
  }, [isMobileViewport, loading, mode, opened, positionKey, positions])

  const displayedNextPage = treeEnabled ? rootBranch?.nextPage ?? null : changingFilters ? null : nextPage
  const pageLoading = treeEnabled ? Boolean(rootBranch?.loadingMore) : loadingMore
  const pageError = treeEnabled ? rootBranch?.failedPage ? t('libraryTable.loadFailed') : null : loadMoreError
  const pageBlocked = pageLoading || viewRefreshing || stale || deleteBusy
  const loadNextPage = useCallback(() => {
    if (treeEnabled) loadTreePage(null)
    else void loadMoreFlat()
  }, [loadMoreFlat, loadTreePage, treeEnabled])
  // The board and the timeline scroll in two directions, so they keep the
  // button alone. A failed page waits for the button too, not for a scroll.
  const scroller = loading || listingFailed ? 'none'
    : mode === 'list' ? 'list'
      : mode !== 'table' ? 'none'
        : !isMobileViewport ? 'table' : rows.length > 0 ? 'cards' : 'none'
  useLoadMoreOnScroll(
    () => scroller === 'list' ? contentsRef.current
      : scroller === 'table' ? parentRef.current
        : scroller === 'cards' ? cardScrollRef.current : null,
    `${scroller}:${positionKey}`,
    displayedNextPage !== null && !pageBlocked && !pageError,
    loadNextPage,
  )

  /** Which Property, if any, a table column stands for. */
  const propertyByColumnId = useMemo(
    () => new Map(shownProperties.map((property) => [`property:${property.id}`, property])),
    [shownProperties]
  )



  /**
   * Wide enough for every column at its current width, so a column dragged
   * wider widens the table instead of squeezing its neighbours.
   */
  const tableMinWidth = useMemo(
    () =>
      (canDeleteData ? ACTIONS_COLUMN_WIDTH : 0) +
      columnWidth(layout, 'name') +
      (summary ? SUMMARY_COLUMN_WIDTH : 0) +
      shownProperties.reduce(
        (total, property) => total + columnWidth(layout, property),
        0
      ) +
      (showUpdatedAt ? columnWidth(layout, 'updatedAt') : 0) +
      ADD_COLUMN_WIDTH,
    [canDeleteData, layout, shownProperties, showUpdatedAt, summary]
  )

  /**
   * A few pixels of travel before a header drag starts, so the same press can
   * still be a click on the sort button underneath it.
   */
  const columnSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  )
  // A repository's whole table arrives in one payload, so the card list windows
  // its rows for the same reason the desktop table does.
  const cardVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => cardScrollRef.current,
    estimateSize: () => MOBILE_CARD_ESTIMATED_HEIGHT,
    getItemKey: (index) => rows[index]?.id ?? index,
    overscan: 6,
  })
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  })
  const virtualRows =
    virtualizer.getVirtualItems().length > 0
      ? virtualizer.getVirtualItems()
      : rows.map((_, index) => ({ index, start: index * ROW_HEIGHT, key: String(index) }))

  // Slide an oversized pinned group as one unit so the rest of the row
  // stays reachable. Headers and cells share the same offsets after resize.
  const pinned = table.getLeftVisibleLeafColumns()
  const leadingWidth = pinned.reduce((width, column) => width + column.getSize(), 0)
  const leadingStart = `min(0px, calc(100cqw - ${leadingWidth}px - 14rem))`
  // Each resize grip straddles the next header. Stack earlier pins on top
  // so that both halves of the grip remain interactive between two pins.
  const pinStyles = new Map<string, { left: string; zIndex: number }>()
  let offset = 0
  for (const column of pinned) {
    pinStyles.set(column.id, {
      left: `calc(${leadingStart} + ${offset}px)`,
      zIndex: 10 + pinned.length - pinStyles.size,
    })
    offset += column.getSize()
  }
  const sortableIds = [...pinned, ...table.getCenterVisibleLeafColumns()]
    .flatMap((column) => propertyByColumnId.get(column.id)?.id ?? [])
  const visibleColumnCount = table.getVisibleLeafColumns().length
  const lastRow = virtualRows.at(-1)
  const remainingHeight = lastRow ? (rows.length - lastRow.index - 1) * ROW_HEIGHT : 0

  const quickRow = !globalFilter.trim() && !hasRecordFilters && !rowWritesLocked && !displayedNextPage && (
    <QuickRow key={viewKey} busy={creatingRow} session={repositorySession} view={viewKey}
      onCreate={(name) => createRow(undefined, [], name)} />
  )

  const listingView = (
    <div ref={root} className={`@container min-h-0 min-w-0 flex-1 flex-col ${side ? 'hidden @min-[980px]/repo:flex' : 'flex'}`} data-testid="library-table-view">
      <LibraryDeleteDataDialog
        open={Boolean(pendingDelete)}
        dataName={pendingDelete?.name ?? ''}
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => {
          if (deleteBusy) return
          setPendingDelete(null)
          setDeleteError(null)
        }}
        onConfirm={() => void handleConfirmDelete()}
      />

      <div className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-background px-3 md:px-4">
        {viewTabs && <div className="w-full min-w-0 @min-[940px]:w-auto @min-[940px]:flex-1">{viewTabs}</div>}
        <div className="flex h-11 w-full min-w-0 items-center gap-1 @min-[940px]:w-auto">
          <div className="relative min-w-16 flex-1 @min-[940px]:w-44 @min-[940px]:flex-none">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              data-testid="library-table-global-filter"
              type="text"
              aria-label={t('libraryTable.searchPlaceholder')}
              placeholder={t('libraryTable.searchPlaceholder')}
              value={globalFilter}
              onChange={(event) => setGlobalFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                if (globalFilter) setGlobalFilter('')
                else event.currentTarget.blur()
              }}
              className="h-8 w-full rounded-md border-transparent bg-surface pl-7 pr-7 text-xs shadow-none hover:border-border focus:border-border"
            />
            {globalFilter ? (
              <button type="button" aria-label={t('repoSettings.clearSearch')} onClick={() => setGlobalFilter('')}
                className="absolute right-0 top-0 flex size-8 items-center justify-center text-muted-foreground hover:text-foreground">
                <X className="size-3.5" aria-hidden />
              </button>
            ) : (
              <div className="pointer-events-none absolute inset-y-0 right-2 hidden items-center opacity-80 md:flex">
                <Kbd>/</Kbd>
              </div>
            )}
          </div>
          {branchesOpen && (
            <BranchDialog target={repoTarget} onClose={() => setBranchesOpen(false)} onMerged={() => void reload()} />
          )}
          {tabular && arrangedProperties.some(canBulkEdit) && bulk.toggle}
          {view && onChangeView && <RepositoryFilters view={view} relationLoader={relationLoader} properties={arrangedProperties} sortable={arrangedProperties.filter(supportsListing)}
            summarySettings={tabular && <SummarySettings target={repoTarget} value={layout.summary}
              change={(next) => updateLayout({ ...layout, summary: next })} />}
            sort={layout.sort} onChange={onChangeView} onSort={(sort) => updateLayout({ ...layout, sort })} />}
          {mode === 'table' && (layout.hierarchy || properties.some((property) => property.typ === 'Parent')) && (
            <Button type="button" variant={treeEnabled ? 'secondary' : 'ghost'} size="sm" className="h-8 px-2"
              aria-pressed={treeEnabled} aria-label={t('libraryTable.hierarchy')} title={t('libraryTable.hierarchy')}
              disabled={searching} onClick={() => updateLayout({ ...layout, hierarchy: !treeEnabled })}>
              <ListTree aria-hidden />
            </Button>
          )}
          {view && onChangeView && mode === 'board' && (
            <BoardSettings properties={displayProperties} settings={view.board} onChange={(board) => onChangeView({ ...view, board })} />
          )}
          {(tabular || mode === 'board' || mode === 'timeline') && (
            <ColumnVisibilityMenu properties={arrangedProperties} hidden={layout.hidden}
              list={mode !== 'table'} shared={Boolean(view?.shared)} previewId={isList ? bodyProperty?.id : undefined}
              pinnedColumns={pinnedColumns} onTogglePin={mode === 'table' && !isMobileViewport ? toggleColumnPin : undefined}
              showUpdatedAt={showUpdatedAt} onToggleUpdatedAt={() => updateLayout({ ...layout, showUpdatedAt: !showUpdatedAt })}
              onReorder={(id, overId) => updateLayout(reorderProperties(properties, layout, id, overId))}
              onToggle={(propertyId) => updateLayout({
                ...togglePropertyHidden(layout, propertyId),
                // Boards and timelines only show explicitly chosen properties.
                ...((mode === 'board' || mode === 'timeline') && { order: arrangedProperties.map((p) => p.id) }),
              })}
              onReset={() => {
                if (mode === 'table' && !isMobileViewport) resetColumnPins()
                updateLayout(isList
                  ? { ...defaultListLayout(properties), sort: layout.sort }
                  : resetTableLayout(layout))
              }} />
          )}
          <span className="hidden items-center gap-1.5 whitespace-nowrap px-1 text-xs tabular-nums text-muted-foreground sm:flex">
            {loading ? t('common.loading') : tPlural('table.rowCount', rows.length)}
            {!treeEnabled && !changingFilters && !loading && totalItems !== null && (totalItems > items.length || searching)
              ? ` / ${totalItems}` : ''}
          </span>
          {undo && (
            <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={`${t('menuBar.undo')} · ${undo.name}`} aria-keyshortcuts="Meta+Z Control+Z"
              title={`${t('menuBar.undo')} · ${undo.name}`} onClick={undo.run}>
              <Undo2 className="size-4" aria-hidden />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button ref={dataOptionsRef} type="button" variant="ghost" size="icon" data-testid="data-options"
                className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
                aria-label={t('libraryTable.dataOptions')} title={t('libraryTable.dataOptions')}>
                {viewRefreshing || saving
                  ? <RefreshCw className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
                  : <MoreHorizontal className="size-4" aria-hidden />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48 data-[state=closed]:animate-none!"
              onCloseAutoFocus={(event) => {
                if (!openBranchesNext.current) return retainNewFocus(event)
                // The dialog returns focus to whatever held it on opening. The
                // menu item is gone by then, so hand it the menu's button.
                openBranchesNext.current = false
                event.preventDefault()
                dataOptionsRef.current?.focus()
                setBranchesOpen(true)
              }}>
              <DropdownMenuItem disabled={rowWritesLocked || creatingRow || pending.size > 0}
                onSelect={() => { openBranchesNext.current = true }}>
                <GitBranch className="size-4" aria-hidden />{t('branch.branches')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={viewRefreshing || saving} onSelect={() => void reload()}>
                <RefreshCw className="size-4" aria-hidden />{t('libraryTable.refresh')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button data-testid="library-table-add-row" variant="primary" size="sm" className="ml-1 h-8 shrink-0 max-sm:px-2"
            disabled={loading || listingFailed || rowWritesLocked || creatingRow} aria-busy={creatingRow}
            aria-label={t('data.new')} title={t('data.new')} onClick={() => handleCreateRow()}>
            {creatingRow ? <RefreshCw className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Plus aria-hidden />}
            <span className="hidden sm:inline">{t('data.new')}</span>
            <span className="hidden md:inline-flex">
              <Kbd className="border-white/25 bg-white/15 text-white shadow-none">C</Kbd>
            </span>
          </Button>
        </div>
      </div>
      {tabular && bulk.selection && <BulkEditBar bulk={bulk} items={visibleItems} fields={arrangedProperties} loader={relationLoader} />}
      <span role="status" aria-live="polite" className="sr-only">{saving && t('common.saving')}</span>
      {[...pending].map(([id, entry]) => id !== sideId && entry.error && (
        <div key={id} role="alert" data-testid={`unsaved-row-${id}`}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-destructive/5 px-4 py-1.5 text-xs">
          <AlertCircle className="size-4 text-destructive" aria-hidden />
          <p className="min-w-0 flex-1 break-words">
            {t('libraryTable.failedEdit', { name: entry.draft.name })}
            {entry.conflicted && <span> {t('recordContext.conflict')}</span>}
            {isRepositoryPermissionError(entry.error) && <span> {t('repoSettings.permissionRequired')}</span>}
          </p>
          {!entry.conflicted && <Button variant="secondary" size="sm" disabled={loading || listingFailed || rowWritesLocked}
            onClick={() => edits.retry(id, writeEdit)}>{t('common.retry')}</Button>}
          <Button variant="ghost" size="sm" onClick={() => {
            edits.discard(id)
            if (entry.conflicted) {
              void forgetDataPages(cacheTarget, id).catch(() => undefined)
              reload()
            }
          }}>{t('viewTabs.discard')}</Button>
        </div>
      ))}
      {missingLink && (
        <div role="alert" className="flex items-center gap-2 border-b border-border px-4 py-2 text-xs">
          {t('editor.childPageLinkFailed')}
          <Button variant="secondary" size="sm" onClick={() => {
            void appendLibraryChildPageBlock(repoTarget, missingLink.parent, missingLink.child, { retry: true }).then(() => {
              setMissingLink(null)
              onDataCreated?.(missingLink.child)
            }).catch((error: unknown) => setMutationError(repositoryLoadErrorMessage(error)))
          }}>{t('common.retry')}</Button>
          <Button variant="ghost" size="sm" onClick={() => setMissingLink(null)}>{t('common.dismiss')}</Button>
        </div>
      )}

      {mutationError && (
        <div className="border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive" data-testid="library-table-mutation-error">
          {mutationError}
        </div>
      )}
      {templateLoadError && (
        <div role="status" className="border-b border-border bg-surface px-4 py-2 text-xs text-muted-foreground">
          <span className="text-destructive">{templateLoadError}</span>
        </div>
      )}

      {listingError && !listingFailed && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-border bg-surface px-4 py-1.5 text-xs text-muted-foreground"
          data-testid="library-table-stale-notice"
        >
          <p className="min-w-0 flex-1">
            <span className="text-destructive">{listingError}</span>
            {stale ? ` ${t('common.showingCachedCopy')}` : null}
          </p>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 shrink-0"
            disabled={viewRefreshing}
            onClick={() => void reload()}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {t('common.retry')}
          </Button>
        </div>
      )}

      {loading && (
        <div
          className="flex flex-1 items-center justify-center gap-2 px-4 py-12 text-xs text-subtle-foreground"
          data-testid="library-table-loading"
        >
          <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
          {t('libraryTable.loading')}
        </div>
      )}

      {listingFailed && (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
          data-testid="library-table-error"
        >
          <p className="max-w-md text-sm text-destructive">{listingError}</p>
          <Button
            size="sm"
            variant="secondary"
            className="h-8"
            data-testid="library-table-retry"
            onClick={() => void reload()}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {t('common.retry')}
          </Button>
        </div>
      )}

      {!loading && !listingFailed && view && mode === 'timeline' && (
        <div className="min-h-0 flex-1">
          <TimelineView key={view.id} records={timelineRecords} settings={view.timeline} selectedRecordId={selectedDataId ?? null}
            onSettingsChange={onChangeView && ((timeline) => onChangeView({ ...view, timeline }))}
            onSelectRecord={(record) => {
              const item = visibleItems.find((row) => row.id === record.id)
              if (item) onSelectData(item)
            }}
            schedule={schedule} visibleProperties={view.visibleProperties} positions={timelines} viewId={positionKey}
            columns={{ properties: shownProperties, showUpdatedAt, layout, relationLoader,
              onResize: (id, width) => {
                if (width !== undefined) return updateLayout(setColumnWidth(layout, id, width))
                const widths = { ...layout.widths }
                delete widths[id]
                updateLayout({ ...layout, widths })
              },
            }}
            preserveOrder={Boolean(view.timeline.startPropertyId || sorting.length || view.sorting)} />
        </div>
      )}
      {!loading && !listingFailed && view && mode === 'board' && (
        <div className="min-h-0 flex-1">
          <RepositoryBoard key={view.id} items={visibleItems} properties={displayProperties} settings={view.board}
            positions={boards} viewKey={positionKey} allItems={items} repoName={repoLabel || repo} saving={savingIds}
            cardProperties={shownProperties} showUpdatedAt={showUpdatedAt}
            onSelect={onSelectData} onMove={rowWritesLocked ? undefined : move}
            onAdd={rowWritesLocked || creatingRow ? undefined : handleCreateRow}
            isPending={(item) => isPendingLibraryDataId(item.id)} />
        </div>
      )}
      {!loading && !listingFailed && mode === 'list' && (
        <RepositoryContents rows={rows} body={bodyProperty} renderBranch={branchControl} open={opened} branches={branches}
          properties={resultIdentifier ? [resultIdentifier, ...shownProperties] : shownProperties}
          renderProperty={renderProperty} renderSideButton={renderSideButton} renderSummary={renderSummary} renderCheckbox={renderCheckbox}
          selectedId={sideId ?? selectedDataId ?? undefined} quickRow={quickRow} showUpdatedAt={showUpdatedAt}
          scrollRef={contentsRef} searching={searching}
          onSelect={onSelectData} onAdd={rowWritesLocked || creatingRow ? undefined : addChild}
          saving={savingIds} isBusy={(item) => isPendingLibraryDataId(item.id) || Boolean(pending.get(item.id)?.error)} />
      )}
      {!loading && !listingFailed && mode === 'table' && rows.length > 0 && isMobileViewport && (
        <div ref={cardScrollRef} className="flex-1 overflow-y-auto px-3 py-3">
          <div className="relative" style={{ height: cardVirtualizer.getTotalSize() }}>
            {cardVirtualizer.getVirtualItems().map((virtualCard) => {
              const row = rows[virtualCard.index]
              return (
                <div
                  key={row.id}
                  ref={cardVirtualizer.measureElement}
                  data-index={virtualCard.index}
                  className="absolute inset-x-0 top-0 pb-2"
                  style={{ transform: `translateY(${virtualCard.start}px)`, paddingInlineStart: Math.min(row.depth, 4) * 12 }}
                >
                  <LibraryDataCard
                    item={row.original}
                    properties={resultIdentifier ? [resultIdentifier, ...shownProperties] : shownProperties}
                    relationLoader={relationLoader}
                    selected={row.original.id === selectedDataId}
                    showUpdatedAt={showUpdatedAt}
                    disabled={Boolean(pending.get(row.original.id)?.error) || isPendingLibraryDataId(row.original.id)}
                    saving={savingIds.has(row.original.id)}
                    canDelete={canDeleteData && !rowWritesLocked}
                    branchControl={<>{renderCheckbox(row.original)}{branchControl(row.original, true)}</>}
                    summary={renderSummary(row.original)}
                    onSelect={() => onSelectData(row.original)}
                    onDelete={() => {
                      setPendingDelete(row.original)
                      setDeleteError(null)
                    }}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Rendered with no rows as well: the `+` that defines a column lives in
          this header, and a repository nobody has written to yet is exactly
          when someone needs it. */}
      {!loading && !listingFailed && mode === 'table' && !isMobileViewport && (
        <DndContext
          sensors={columnSensors}
          collisionDetection={closestCenter}
          onDragEnd={handleColumnDragEnd}
        >
        <div ref={parentRef} className="@container isolate mx-4 min-h-0 flex-1 overflow-auto"
          style={{ scrollPaddingInlineStart: leadingWidth ? `min(${leadingWidth}px, calc(100% - 14rem))` : undefined }}>
          {/* Fixed layout, so one long body value cannot squeeze every other
              column out of the table: each column keeps the width its
              definition asks for and cuts its own text. */}
          <table
            className="w-full table-fixed border-separate border-spacing-0"
            style={{ minWidth: `${tableMinWidth}px` }}
          >
            <thead className="sticky top-0 z-10">
              {/* The drag context sits outside the table: it renders live-region
                  elements of its own, and a <div> is not something a <thead>
                  may contain. `SortableContext` renders nothing, so it can. */}
                <SortableContext
                  items={sortableIds}
                  strategy={horizontalListSortingStrategy}
                >
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr key={headerGroup.id}>
                      {headerGroup.headers.map((header) => {
                        const columnId = header.column.id
                        const property = propertyByColumnId.get(columnId)
                        const width = header.getSize()

                        if (columnId === 'add-column') {
                          return (
                            <th
                              key={header.id}
                              className="relative border-b border-border bg-surface px-2 py-2 text-left align-middle"
                              style={{ width }}
                            >
                              {propertyWritesOpen && (
                                <AddPropertyMenu
                                  target={propertyTarget}
                                  busy={propertyBusy}
                                  error={propertyError}
                                  onCreate={async (...args) => Boolean(await handleCreateProperty(...args))}
                                />
                              )}
                            </th>
                          )
                        }

                        if (columnId === 'summary') {
                          return <th key={header.id} style={{ width }} className="truncate border-b border-border bg-surface px-4 py-2 text-left text-xs font-medium text-muted-foreground">
                            {String(header.column.columnDef.header)}
                          </th>
                        }
                        if (columnId === 'actions') {
                          return (
                            <th
                              key={header.id}
                              className={`${pinStyles.has(columnId) ? 'sticky' : ''} border-b border-border bg-surface px-2 py-2`}
                              style={{ width, ...pinStyles.get(columnId) }}
                            />
                          )
                        }

                        return (
                          <LibraryTableColumnHeader
                            key={header.id}
                            columnId={property ? property.id : columnId}
                            label={
                              property
                                ? property.displayName ?? property.name
                                : String(header.column.columnDef.header ?? '')
                            }
                            width={width}
                            pin={pinStyles.get(columnId)}
                            onTogglePin={() => toggleColumnPin(columnId)}
                            sorted={header.column.getIsSorted()}
                            canSort={header.column.getCanSort()}
                            onSort={(direction) => {
                              setSorting(
                                direction === null
                                  ? []
                                  : [{ id: columnId, desc: direction === 'desc' }]
                              )
                            }}
                            onResizeStart={beginResize(
                              property ? property.id : columnId,
                              width
                            )}
                            property={property}
                            filtered={Boolean(property && (view?.filters.options?.[property.id] ||
                              view?.filters.conditions?.some((rule) => rule.propertyId === property.id)))}
                            renderFilter={view && onChangeView && property && supportsListing(property) &&
                              ((view.filters.conditions?.length ?? 0) < 32 ||
                                view.filters.conditions?.some((rule) => rule.propertyId === property.id))
                              ? (close) => <ColumnFilter field={property} filters={view.filters} loader={relationLoader}
                                  onChange={(filters) => onChangeView({ ...view, filters })} onDone={close} />
                              : undefined}
                            onHide={
                              property
                                ? () => updateLayout(togglePropertyHidden(layout, property.id))
                                : undefined
                            }
                            onRename={
                              property && propertyWritesOpen && !propertyBusy && canRenameProperty(property)
                                ? (name) => void handleRenameProperty(property, name)
                                : undefined
                            }
                            onDelete={
                              property && propertyWritesOpen && !propertyBusy
                                ? () => void handleDeleteProperty(property)
                                : undefined
                            }
                          />
                        )
                      })}
                    </tr>
                  ))}
                </SortableContext>
            </thead>
            <tbody>
              {virtualizer.getVirtualItems().length > 0 && virtualRows[0]?.start > 0 && (
                <tr style={{ height: virtualRows[0]?.start ?? 0 }} aria-hidden>
                  <td colSpan={visibleColumnCount} />
                </tr>
              )}
              {virtualRows.map((virtualRow) => {
                const row = rows[virtualRow.index]
                const isSelected = row.original.id === (sideId ?? selectedDataId)
                return (
                  <tr
                    key={row.id}
                    data-testid={`library-table-row-${row.original.id}`}
                    aria-busy={isPendingLibraryDataId(row.original.id) || savingIds.has(row.original.id) || undefined}
                    aria-current={isSelected ? 'true' : undefined}
                    className={`group/row cursor-pointer transition-colors ${
                      isPendingLibraryDataId(row.original.id)
                        ? 'cursor-default bg-background opacity-70'
                        : isSelected ? 'bg-selected' : 'bg-background hover:bg-surface-hover focus-within:bg-surface-hover'
                    }`}
                    style={{ height: ROW_HEIGHT }}
                    onClick={() => {
                      if (!isPendingLibraryDataId(row.original.id)) onSelectData(row.original)
                    }}
                  >
                    {row.getVisibleCells().map((cell, cellIndex) => (
                      <td
                        key={cell.id}
                        className={`border-b border-border/65 py-1 align-middle [&:not(:last-child)]:border-r [&:not(:last-child)]:border-r-border/40
                          ${cell.column.id === 'actions' ? 'px-2' : 'px-3'}
                          ${cell.column.id === 'summary' ? 'isolate' : ''}
                          ${pinStyles.has(cell.column.id) ? 'sticky z-1 bg-inherit' : 'relative focus-within:bg-selected/40'}
                          ${cell.column.id === leftColumns.at(-1) ? 'shadow-[1px_0_var(--color-border)]' : ''}`}
                        style={pinStyles.has(cell.column.id) ? { left: pinStyles.get(cell.column.id)?.left } : undefined}
                      >
                        {/* The selected row is marked at its leading edge as well
                            as by its tint: the tint alone is easy to miss on a
                            dark surface. */}
                        {cellIndex === 0 && isSelected && (
                          <span
                            className="absolute inset-y-0 left-0 w-0.5 bg-primary"
                            aria-hidden="true"
                          />
                        )}
                        {renderCell(cell)}
                      </td>
                    ))}
                  </tr>
                )
              })}
              {remainingHeight > 0 && (
                <tr style={{ height: remainingHeight }} aria-hidden>
                  <td colSpan={visibleColumnCount} />
                </tr>
              )}
            </tbody>
          </table>
          {quickRow}

          {rows.length === 0 && (
            <div
              className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center"
              data-testid="library-table-empty"
            >
              <span className="flex size-10 items-center justify-center rounded-full border border-border bg-surface text-subtle-foreground">
                <Inbox className="size-4" aria-hidden="true" />
              </span>
              <p className="text-sm text-muted-foreground">{t(searching ? 'public.noSearchMatch' : 'libraryTable.empty')}</p>
            </div>
          )}
        </div>
        </DndContext>
      )}

      {/* The card list has no header to hang the empty message under. */}
      {!loading && !listingFailed && mode === 'table' && isMobileViewport && rows.length === 0 && (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center"
          data-testid="library-table-empty"
        >
          <span className="flex size-10 items-center justify-center rounded-full border border-border bg-surface text-subtle-foreground">
            <Inbox className="size-4" aria-hidden="true" />
          </span>
          <p className="text-sm text-muted-foreground">{t(searching ? 'public.noSearchMatch' : 'libraryTable.empty')}</p>
        </div>
      )}

      {/* Outside the viewport branches on purpose: the card list and the
          table are two renderings of one listing, and both need its next
          page. */}
      {!loading && !listingFailed && displayedNextPage !== null && (
        <div className="flex flex-col items-center gap-2 border-t border-border bg-background px-4 py-3">
          {pageError && (
            <p className="text-xs text-destructive" role="alert">{pageError}</p>
          )}
          <Button
            variant="secondary"
            size="sm"
            data-testid="library-table-load-more"
            disabled={pageBlocked}
            onClick={loadNextPage}
          >
            {pageLoading ? t('common.loading') : t('libraryTable.loadMore')}
          </Button>
        </div>
      )}

      <Dialog
        open={createDialogOpen}
        onOpenChange={(open) => !creatingRow && setCreateDialogOpen(open)}
      >
        <DialogContent className="max-w-lg" aria-busy={creatingRow || templatesLoading}>
          <DialogHeader>
            <DialogTitle>{t('richTextTemplates.title')}</DialogTitle>
            <DialogDescription>{t('richTextTemplates.description')}</DialogDescription>
          </DialogHeader>
          {templatesLoading ? (
            <p className="py-3 text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : richTextTemplates.length > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="new-record-rich-text-template">{t('richTextTemplates.select')}</Label>
              <TableSelect
                id="new-record-rich-text-template"
                label={t('richTextTemplates.select')}
                value={createTemplateId}
                onChange={setCreateTemplateId}
                options={[
                  { value: '', label: t('richTextTemplates.selectNone') },
                  ...richTextTemplates.map((template) => ({ value: template.id, label: template.name })),
                ]}
              />
            </div>
          ) : (
            <p className="py-3 text-sm text-muted-foreground">{t('richTextTemplates.empty')}</p>
          )}
          {templateLoadError ? (
            <p role="alert" className="text-xs text-destructive">{templateLoadError}</p>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={creatingRow}>{t('common.cancel')}</Button>
            </DialogClose>
            <Button
              type="button"
              variant="primary"
              disabled={creatingRow || templatesLoading}
              onClick={() => void createRow(createTemplateId || undefined, initialValues)}
            >
              {creatingRow ? t('common.loading') : t('data.new')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )

  return (
    <div className="@container/repo flex h-full min-h-0 w-full min-w-0 bg-background text-foreground">
      {listingView}
      {side && renderSidePage && (
        <RepositorySidePage
          item={side.item}
          items={visibleItems.filter((item) => !isPendingLibraryDataId(item.id))}
          render={renderSidePage}
          onChange={(item) => setSide({ ...side, item })}
          onExpand={selectData}
          onClose={closeSide}
          onDeleted={() => {
            reload()
            onDataDeleted?.(side.item.id)
          }}
        />
      )}
    </div>
  )
}
