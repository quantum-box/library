/* eslint-disable react-refresh/only-export-components */
import { RepositoryWorkflowView } from './components/RepositoryWorkflowView'
import {
  createRouter,
  createRoute,
  createRootRoute,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useMatch,
  useRouterState,
} from '@tanstack/react-router'
import { Badge, Button, Dialog, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { AlertTriangle, FolderGit2, Home, RefreshCw, RotateCcw, X } from 'lucide-react'
import { createContext, useContext, useMemo, useCallback, useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Sidebar } from './components/Sidebar'
import { AuthGate } from './components/AuthGate'
import { PublicShell } from './components/public/PublicShell'
import { PublicDocsView } from './components/public/PublicDocsView'
import { SharedDataView } from './components/public/SharedDataView'
import { RepositorySessions, recordRevision } from './lib/libraryTable/repositorySession'
import { LibraryTableView } from './components/LibraryTableView'
import { BranchDialog } from './components/branches/BranchDialog'
import { DatabaseViewTabs } from './components/DatabaseViewTabs'
import { RepositoryHeader } from './components/RepositoryHeader'
import {
  DeleteDatabaseViewDialog,
  RenameDatabaseViewDialog,
} from './components/DatabaseViewDialogs'
import { RecordRouteState } from './components/RecordRouteState'
import { DataEditorPage } from './components/DataEditorPage'
import { ExternalRepositoryView } from './components/ExternalRepositoryView'
import { CreateRecordModal } from './components/CreateRecordModal'
import { isPendingRecordId } from './lib/pendingRecordId'
import { LibraryHome } from './components/LibraryHome'
import { OrganizationOverview } from './components/OrganizationOverview'
import { RepositoryStrategyView } from './components/RepositoryStrategyView'
import { RepositoryOverview } from './components/RepositoryOverview'
import { ApiKeysView } from './components/ApiKeysView'
import { RepositorySettingsView } from './components/RepositorySettingsView'
import { RepositoryPropertiesView } from './components/RepositoryPropertiesView'
import { Kbd, KbdGroup } from './components/Kbd'
import { ChatView } from './components/chat/ChatView'
import { EngineSyncDashboard } from './components/sync/EngineSyncDashboard'
import { CommandPalette } from './components/CommandPalette'
import { WindowTabStrip } from './components/desktop/WindowTabStrip'
import { isPublicRoutePathname } from './lib/publicRoutePath'
import { startWorkspaceSync } from './lib/yjs/yjsProvider'
import { useDesktopShell } from './lib/desktop/useDesktopShell'
import { useCopyPageUrlShortcut, type CopyLinkStatus } from './lib/desktop/useCopyPageUrl'
import { ModalContent } from './components/ModalContent'
import { DatabaseRecordsProvider, useDatabaseRecords } from './contexts/RecordsContext'
import { CreateModalContext, useCreateModal } from './contexts/CreateModalContext'
import {
  DatabasesProvider,
  type WorkspaceDatabase,
  useWorkspaceDatabases,
} from './contexts/DatabasesContext'
import { DatabaseViewsProvider, useDatabaseViews } from './contexts/DatabaseViewsContext'
import { AttachmentsProvider } from './lib/attachments/useWorkspaceAttachments'
import { fetchServerRecords } from './lib/recordsApi'
import { statusConfig, type Status, type DatabaseRecord } from './data/mock'
import {
  createNewDatabaseView,
  createViewFromLegacySearch,
  databaseViewUrlParam,
  getDatabaseViewScopeId,
  getDefaultDatabaseViews,
  getDefaultDatabaseViewId,
  isDatabaseViewType,
  normalizeDatabaseView,
  resolveDatabaseViewFromParam,
} from './lib/databaseViews/databaseViews'
import { clearTableLayout, copyTableLayout, emptyTableLayout, loadTableLayout, saveTableLayout } from './lib/libraryTable/tableLayout'
import { getSyncedWorkflowCanvas } from './lib/workflows/workflowSync'
import { repositoryViewDefinition, sharedViewCanvas, SHARED_VIEW_PREFIX } from './lib/databaseViews/repositoryViews'
import { useRepositoryViews } from './lib/databaseViews/useRepositoryViews'
import {
  databaseIdFromLocation,
  isDataListPath,
  navigateToData,
  splitRepoDatabaseId,
  type DataViewSearch,
} from './lib/ui/dataLocation'
import { organizationUsernameFromLocation } from './lib/ui/organizationLocation'
import { RepositoriesPage } from './components/RepositoriesPage'
import { TemplateDetailPage } from './components/TemplateDetailPage'
import { TemplatesPage } from './components/TemplatesPage'
import {
  clearDatabaseViewDraft,
  loadDatabaseViewDraft,
  saveDatabaseViewDraft,
} from './lib/databaseViews/drafts'
import type { DatabaseViewDefinition, DatabaseViewType, SharedViewCanvas } from './lib/databaseViews/types'
import {
  OPEN_COMMAND_PALETTE_EVENT,
  OPEN_CREATE_DATA_EVENT,
} from './lib/ui/workspaceEvents'
import {
  focusRecordSearchInput,
  focusRecordSearchInputWhenReady,
} from './lib/ui/focusRecordSearch'
import { offersChat, offersSyncStatus } from './lib/ui/navigationAvailability'
import { hasShortcutModifier, isMacPlatform } from './lib/ui/platform'
import { useI18n, t as translate, type MessageKey } from './i18n'

// ── Search params ──────────────────────────────────────────────

interface RecordSearchParams {
  database?: string
  view?: string
  status?: Status
  sort?: string
  desc?: boolean
}

function parseRecordStatus(value: unknown): Status | undefined {
  return typeof value === 'string' && Object.hasOwn(statusConfig, value)
    ? value as Status
    : undefined
}

function isEditableShortcutTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true

  const tagName = target.tagName.toLowerCase()
  return tagName === 'input' || tagName === 'textarea' || tagName === 'select'
}

function shortcutViewLabelKey(
  view: ShortcutAction
): MessageKey {
  switch (view) {
    case 'home':
      return 'sidebar.nav.home'
    case 'table':
      return 'viewTabs.table'
    case 'list':
      return 'viewTabs.list'
    case 'board':
      return 'viewTabs.board'
    case 'workflow':
      return 'viewTabs.workflow'
    case 'timeline':
      return 'viewTabs.timeline'
    case 'chat':
      return 'shortcuts.chat'
    case 'sync':
      return 'shortcuts.sync'
  }
}

type ShortcutAction = DatabaseViewType | 'home' | 'chat' | 'sync'

const goShortcutActions: Record<string, ShortcutAction> = {
  h: 'home',
  t: 'table',
  b: 'board',
  w: 'workflow',
  l: 'timeline',
  c: 'chat',
  s: 'sync',
}

function modifierKeyLabel() {
  return isMacPlatform() ? '⌘' : 'Ctrl'
}

function renderShortcutKeys(keys: string[]) {
  return (
    <KbdGroup>
      {keys.map((key, index) => (
        <Kbd key={`${key}-${index}`}>{key}</Kbd>
      ))}
    </KbdGroup>
  )
}

function renderShortcutSequence(keys: string[]) {
  return (
    <KbdGroup>
      {keys.map((key, index) => (
        <span key={`${key}-${index}`} className="inline-flex items-center gap-1">
          {index > 0 && <span className="text-[10px] text-subtle">{translate('shortcuts.then')}</span>}
          <Kbd>{key}</Kbd>
        </span>
      ))}
    </KbdGroup>
  )
}

function validateRecordSearch(search: Record<string, unknown>): RecordSearchParams {
  return {
    database: typeof search.database === 'string' ? search.database : undefined,
    view: typeof search.view === 'string' ? search.view : undefined,
    status: parseRecordStatus(search.status),
    sort: typeof search.sort === 'string' ? search.sort : undefined,
    desc: search.desc === true || search.desc === 'true' ? true : undefined,
  }
}

function validateRepoDataSearch(
  search: Record<string, unknown>
): Omit<RecordSearchParams, 'database'> & { branch?: string } {
  return {
    branch: typeof search.branch === 'string' ? search.branch : undefined,
    view: typeof search.view === 'string' ? search.view : undefined,
    status: parseRecordStatus(search.status),
    sort: typeof search.sort === 'string' ? search.sort : undefined,
    desc: search.desc === true || search.desc === 'true' ? true : undefined,
  }
}

function getDatabaseProject(databases: WorkspaceDatabase[], databaseId: string | undefined) {
  return databases.find((project) => project.id === databaseId) ?? null
}

function recordMatchesDatabase(record: DatabaseRecord, database: WorkspaceDatabase) {
  if (record.orgUsername && record.repoUsername) {
    return (
      record.orgUsername === database.orgUsername &&
      record.repoUsername === database.repoUsername
    )
  }
  return record.project === database.label
}

function DatabaseHeader({
  organization,
  repository,
  status,
  onClearStatus,
}: {
  organization: string
  repository: string
  status?: Status
  onClearStatus: () => void
}) {
  const { t } = useI18n()

  return (
    <>
      <h1 className="sr-only">{t('repository.tab.data')}</h1>
      <span data-testid="selected-database-pill" className="sr-only">{t('databaseHeader.repositoryData')}</span>
      <RepositoryHeader organization={organization} repository={repository} active="data">
        {status && (
          <Badge data-testid="status-filter-pill" variant="neutral" className="hidden gap-1 md:inline-flex">
            {t(statusConfig[status].labelKey)}
            <button
              type="button"
              onClick={onClearStatus}
              className="rounded-sm text-subtle-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              aria-label={t('databaseHeader.clearStatusFilter')}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </Badge>
        )}
      </RepositoryHeader>
    </>
  )
}

function CopyLinkToast({ status }: { status: CopyLinkStatus }) {
  const { t } = useI18n()
  if (!status) return null

  return (
    <div
      data-testid="copy-link-toast"
      role="status"
      aria-live="polite"
      className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 z-[80] -translate-x-1/2 rounded-full border border-border bg-background px-3 py-1.5 text-xs text-foreground shadow-overlay"
    >
      {status === 'copied' ? t('common.copied') : t('docs.copyFailed')}
    </div>
  )
}

function KeyboardShortcutsPanel({
  open,
  onClose,
  hasDatabase,
  onDataList,
}: {
  open: boolean
  onClose: () => void
  hasDatabase: boolean
  onDataList: boolean
}) {
  const { t } = useI18n()
  const desktop = useDesktopShell()

  const modifier = modifierKeyLabel()
  const dataViewShortcuts = hasDatabase
    ? [
        { keys: renderShortcutKeys(['/']), label: t('shortcuts.focusSearch') },
        ...(onDataList
          ? [
              { keys: renderShortcutKeys([modifier, 'F']), label: t('shortcuts.focusSearch') },
              { keys: renderShortcutKeys([modifier, 'B']), label: t('shortcuts.toggleTableBoard') },
            ]
          : []),
        { keys: renderShortcutSequence(['G', 'T']), label: t(shortcutViewLabelKey('table')) },
        { keys: renderShortcutSequence(['G', 'B']), label: t(shortcutViewLabelKey('board')) },
        { keys: renderShortcutSequence(['G', 'W']), label: t(shortcutViewLabelKey('workflow')) },
        { keys: renderShortcutSequence(['G', 'L']), label: t(shortcutViewLabelKey('timeline')) },
      ]
    : []
  const shortcuts = [
    { keys: renderShortcutKeys(['C']), label: t('data.new') },
    ...dataViewShortcuts,
    { keys: renderShortcutKeys(['⌘', 'K']), label: t('shortcuts.openCommandMenu') },
    // Only the desktop shell hides the address of the current route.
    ...(desktop
      ? [{ keys: renderShortcutKeys([modifier, 'L']), label: t('shortcuts.copyPageUrl') }]
      : []),
    { keys: renderShortcutSequence(['G', 'H']), label: t(shortcutViewLabelKey('home')) },
    ...(offersChat()
      ? [{ keys: renderShortcutSequence(['G', 'C']), label: t(shortcutViewLabelKey('chat')) }]
      : []),
    ...(offersSyncStatus()
      ? [{ keys: renderShortcutSequence(['G', 'S']), label: t(shortcutViewLabelKey('sync')) }]
      : []),
    { keys: renderShortcutKeys(['?']), label: t('shortcuts.showShortcuts') },
  ]

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <ModalContent className="max-w-sm" data-testid="keyboard-shortcuts-panel" closeLabel={t('shortcuts.close')}
        aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('shortcuts.title')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-1">
          {shortcuts.map((shortcut, index) => (
            <div key={`${shortcut.label}-${index}`} className="flex items-center justify-between gap-4 rounded py-1.5">
              <span className="text-xs text-muted-foreground">{shortcut.label}</span>
              {shortcut.keys}
            </div>
          ))}
        </div>
      </ModalContent>
    </Dialog>
  )
}

function useGlobalKeyboardShortcuts(setCreateModalOpen: (open: boolean) => void) {
  const navigate = useNavigate()
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const goModeTimerRef = useRef<number | null>(null)
  const location = useRouterState({ select: (state) => state.location })
  const search = location.search as RecordSearchParams
  const hasDatabase = Boolean(databaseIdFromLocation(location.pathname, search.database))

  const closeGoMode = useCallback(() => {
    if (goModeTimerRef.current !== null) {
      window.clearTimeout(goModeTimerRef.current)
      goModeTimerRef.current = null
    }
  }, [])

  const navigateToDatabaseView = useCallback(
    (type: DatabaseViewType) => {
      const database = databaseIdFromLocation(location.pathname, search.database)
      if (!database) return Promise.resolve()
      return navigateToData(navigate, database, {
        view: type === 'table' ? undefined : type,
      })
    },
    [location.pathname, navigate, search.database]
  )

  const runShortcutAction = useCallback(
    (target: ShortcutAction) => {
      if (target === 'home') {
        void navigate({ to: '/home' })
      } else if (target === 'chat') {
        if (offersChat()) void navigate({ to: '/chat' })
      } else if (target === 'sync') {
        if (offersSyncStatus()) void navigate({ to: '/sync' })
      } else {
        void navigateToDatabaseView(target)
      }
    },
    [navigate, navigateToDatabaseView]
  )

  const focusRecordSearch = useCallback(() => {
    const database = databaseIdFromLocation(location.pathname, search.database)
    if (!database) return
    const isDatabaseRoute = isDataListPath(location.pathname)
    const isDefaultTable =
      !search.view || search.view === 'table' || search.view.includes(':table')
    if (isDatabaseRoute && isDefaultTable) {
      if (!focusRecordSearchInput()) void focusRecordSearchInputWhenReady()
      return
    }
    if (isDatabaseRoute && focusRecordSearchInput()) return

    void navigateToDatabaseView('table').then(() => focusRecordSearchInputWhenReady())
  }, [location.pathname, navigateToDatabaseView, search.database, search.view])

  const openCreateDataAtDatabaseIndex = useCallback(() => {
    if (isDataListPath(location.pathname)) {
      setCreateModalOpen(true)
      return
    }

    const database = databaseIdFromLocation(location.pathname, search.database)
    if (!database) {
      if (location.pathname === '/home') {
        setCreateModalOpen(true)
      } else {
        void navigate({ to: '/home' }).then(() => setCreateModalOpen(true))
      }
      return
    }
    void navigateToData(navigate, database, {}).then(() => setCreateModalOpen(true))
  }, [location.pathname, navigate, search.database, setCreateModalOpen])

  useEffect(() => {
    const openCommandPalette = () => {
      setShortcutsOpen(false)
      setCommandPaletteOpen(true)
    }
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, openCommandPalette)
    return () => window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, openCommandPalette)
  }, [])

  useEffect(() => {
    window.addEventListener(OPEN_CREATE_DATA_EVENT, openCreateDataAtDatabaseIndex)
    return () => window.removeEventListener(OPEN_CREATE_DATA_EVENT, openCreateDataAtDatabaseIndex)
  }, [openCreateDataAtDatabaseIndex])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isEditableShortcutTarget(event.target) && (event.key === '?' || (event.key === '/' && event.shiftKey))) {
        event.preventDefault()
        setShortcutsOpen((open) => !open)
        return
      }

      if (goModeTimerRef.current !== null) {
        const target = goShortcutActions[event.key.toLowerCase()]
        closeGoMode()
        if (!target || isEditableShortcutTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return

        event.preventDefault()
        runShortcutAction(target)
        return
      }

      if (!isEditableShortcutTarget(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.key.toLowerCase() === 'c') {
          event.preventDefault()
          openCreateDataAtDatabaseIndex()
          return
        }

        if (event.key === '/') {
          event.preventDefault()
          focusRecordSearch()
          return
        }

        if (event.key.toLowerCase() === 'g') {
          event.preventDefault()
          closeGoMode()
          goModeTimerRef.current = window.setTimeout(() => {
            goModeTimerRef.current = null
          }, 1200)
          return
        }
      }

      if (!hasShortcutModifier(event) || event.altKey || event.shiftKey) return
      const key = event.key.toLowerCase()

      if (key === 'k') {
        if (!event.metaKey) return
        event.preventDefault()
        setShortcutsOpen(false)
        setCommandPaletteOpen(true)
        return
      }

      // Find and bold keep their usual meaning in an editor and on every page
      // but the data list, which these would otherwise navigate away to.
      if (event.defaultPrevented || !isDataListPath(location.pathname) ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)) return

      if (key === 'f') {
        event.preventDefault()
        focusRecordSearch()
        return
      }

      if (key === 'b') {
        event.preventDefault()
        const currentView =
          search.view === 'board' || (typeof search.view === 'string' && search.view.includes(':board'))
            ? 'board'
            : 'table'
        void navigateToDatabaseView(currentView === 'board' ? 'table' : 'board')
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      closeGoMode()
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [
    closeGoMode,
    focusRecordSearch,
    location.pathname,
    navigate,
    navigateToDatabaseView,
    openCreateDataAtDatabaseIndex,
    runShortcutAction,
    search.view,
    setCreateModalOpen,
  ])

  return {
    shortcutsOpen,
    closeShortcuts: () => setShortcutsOpen(false),
    commandPaletteOpen,
    closeCommandPalette: () => setCommandPaletteOpen(false),
    hasDatabase,
    onDataList: isDataListPath(location.pathname),
  }
}

// ── Root Route ─────────────────────────────────────────────────

const Sessions = createContext<RepositorySessions | null>(null)

function AuthenticatedWorkspaceRoot() {
  const [sessions] = useState(() => new RepositorySessions())
  useEffect(() => {
    window.addEventListener('beforeunload', sessions.beforeUnload)
    return () => window.removeEventListener('beforeunload', sessions.beforeUnload)
  }, [sessions])

  const [createModalOpen, setCreateModalOpenState] = useState(false)
  const [createModalOriginPath, setCreateModalOriginPath] = useState<string | null>(null)
  const location = useRouterState({ select: (state) => state.location })
  const locationPathnameRef = useRef(location.pathname)
  const setCreateModalOpen = useCallback((open: boolean) => {
    setCreateModalOpenState(open)
    setCreateModalOriginPath(open ? locationPathnameRef.current : null)
  }, [])
  const createModalOpenAtCurrentLocation = createModalOpen && createModalOriginPath === location.pathname

  if (createModalOpen && createModalOriginPath !== location.pathname) {
    setCreateModalOpenState(false)
    setCreateModalOriginPath(null)
  }

  useLayoutEffect(() => {
    locationPathnameRef.current = location.pathname
  }, [location.pathname])
  // A page first opened on a public route has not joined the records room yet.
  useEffect(() => {
    startWorkspaceSync()
  }, [])

  const {
    shortcutsOpen,
    closeShortcuts,
    commandPaletteOpen,
    closeCommandPalette,
    hasDatabase,
    onDataList,
  } = useGlobalKeyboardShortcuts(setCreateModalOpen)
  // The address bar is the workspace's own state: an organization in the URL
  // is the organization the shell is scoped to.
  const organizationUsername = useRouterState({
    select: (state) =>
      organizationUsernameFromLocation(
        state.location.pathname,
        (state.location.search as { database?: string }).database,
      ),
  })
  const dataRoute = useMatch({ from: repoDataRoute.id, shouldThrow: false })

  return (
    <DatabaseRecordsProvider>
      <DatabasesProvider organizationUsername={organizationUsername} repositoryUsername={dataRoute?.params.repository}>
        <DatabaseViewsProvider>
          <AttachmentsProvider>
            <CreateModalContext.Provider value={{ open: createModalOpenAtCurrentLocation, setOpen: setCreateModalOpen }}>
              <div className="flex h-full min-w-0 flex-col overflow-hidden md:flex-row">
                <Sidebar />
                <Sessions.Provider value={sessions}>
                  <Outlet />
                </Sessions.Provider>
              </div>
              <WorkspaceHydrationStatus />
              <WorkspaceMutationError />
              <KeyboardShortcutsPanel
                open={shortcutsOpen}
                onClose={closeShortcuts}
                hasDatabase={hasDatabase}
                onDataList={onDataList}
              />
              <CommandPalette open={commandPaletteOpen} onClose={closeCommandPalette} />
            </CreateModalContext.Provider>
          </AttachmentsProvider>
        </DatabaseViewsProvider>
      </DatabasesProvider>
    </DatabaseRecordsProvider>
  )
}

function WorkspaceHydrationStatus() {
  const { t } = useI18n()
  const { records, hydrationLoading, hydrationError, refreshRecords } = useDatabaseRecords()
  const { repositoriesError, refreshRepositories } = useWorkspaceDatabases()
  // The editor has its own loading state. The rest of the workspace can
  // still be loading when the page is already open for editing.
  const detail = useMatch({ from: repoDataRecordRoute.id, shouldThrow: false })
  if (detail && (!hydrationError || repositoriesError)) return null
  if (!hydrationError && (!hydrationLoading || records.length > 0)) return null

  return (
    /* On a phone the app bar owns the top of the screen, so this clears it
       instead of covering the account menu and the drawer trigger. */
    <div
      role={hydrationError ? 'alert' : 'status'}
      aria-live={hydrationError ? 'assertive' : 'polite'}
      className="fixed left-1/2 top-[calc(3.5rem+env(safe-area-inset-top))] z-[80] flex w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 items-start gap-3 rounded-lg border border-border bg-background px-3 py-3 text-sm shadow-overlay md:top-3"
    >
      {hydrationLoading ? (
        <RotateCcw className="mt-0.5 size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
      ) : (
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {hydrationLoading ? t('workspace.loadingData') : t('workspace.dataLoadFailed')}
        </p>
        {hydrationError ? (
          <p className="mt-0.5 break-words text-xs leading-5 text-muted-foreground">
            {hydrationError !== t('workspace.dataLoadFailed') && `${hydrationError} `}
            {t('workspace.cachedDataAvailable')}
          </p>
        ) : null}
      </div>
      {hydrationError ? (
        <Button size="sm" onClick={() => {
          void refreshRepositories()
          refreshRecords()
        }}>{t('common.tryAgain')}</Button>
      ) : null}
    </div>
  )
}

function WorkspaceMutationError() {
  const { t } = useI18n()
  const { mutationError, clearMutationError } = useDatabaseRecords()
  if (!mutationError) return null

  // Each action gets its own sentence rather than a verb slotted into one
  // template: word order and verb form differ too much between languages.
  const headline = mutationError.action === 'move'
    ? t('workspace.mutation.moveFailed')
    : mutationError.action === 'delete'
      ? t('workspace.mutation.deleteFailed')
      : mutationError.action === 'rollback'
        ? t('workspace.mutation.undone')
        : t('workspace.mutation.updateFailed')

  return (
    <div
      role="alert"
      className="fixed bottom-4 left-1/2 z-[80] flex w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 items-start gap-3 rounded-lg border border-destructive/30 bg-background px-3 py-3 text-sm shadow-overlay"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{headline}</p>
        <p className="mt-0.5 break-words text-xs leading-5 text-muted-foreground">
          {/*
            A rollback already says what was kept: the record is back to what
            the server has. `valueKept` belongs to the other three, where the
            edit never left the screen in the first place.
          */}
          {mutationError.action === 'rollback'
            ? mutationError.message
            : `${mutationError.message} ${t('workspace.mutation.valueKept')}`}
        </p>
      </div>
      <button
        type="button"
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        aria-label={t('workspace.dismissError')}
        onClick={clearMutationError}
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  )
}

function RouteState({
  title,
  description,
  action,
}: {
  title: string
  description: string
  action?: ReactNode
}) {
  const { t } = useI18n()

  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-surface px-5 py-12">
      <div className="w-full max-w-md rounded-lg border border-border bg-background p-6 text-center shadow-soft">
        <span className="mx-auto flex size-10 items-center justify-center rounded-lg border border-border bg-surface text-muted-foreground">
          <AlertTriangle className="size-5" aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-lg font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {action}
          <Button variant="primary" asChild>
            <Link to="/home">
              <Home aria-hidden="true" />
              {t('home.title')}
            </Link>
          </Button>
        </div>
      </div>
    </main>
  )
}

/**
 * Explicit public read-only routes render without a session and bypass
 * AuthGate. Canonical repository read routes use the same reader as
 * AuthGate's anonymous fallback. Both stay outside the workspace providers:
 * records, databases, views and attachments all hydrate per signed-in user.
 *
 * `/s/<token>` joins them: a share link is handed to people who have no
 * Library account at all, and the token in the URL is the whole credential.
 * `isPublicRoutePathname` says which paths these are.
 */
const rootRoute = createRootRoute({
  component: function RootLayout() {
    const pathname = useRouterState({ select: (state) => state.location.pathname })
    const href = useRouterState({ select: (state) => state.location.href })
    const publicRoute = useRouterState({
      select: (state) => isPublicRoutePathname(state.location.pathname),
    })
    const anonymousRepository = useRouterState({
      select: (state) => {
        const match = state.matches.find((match) =>
          match.routeId === repositoryRoute.id || match.routeId === repoDataRoute.id,
        )
        if (!match) return null
        const { organization, repository } = match.params as {
          organization: string; repository: string
        }
        const detail = state.matches.find((match) => match.routeId === repoDataRecordRoute.id)
        const dataId = (detail?.params as { recordId?: string } | undefined)?.recordId
        return { organization, repository, dataId }
      },
    })

    // Every route of the desktop shell answers ⌘L, including the public
    // reader and the sign-in gate, none of which show their address anywhere.
    const copyLinkStatus = useCopyPageUrlShortcut()

    // The tab strip is the window titlebar on macOS desktop, so it sits above
    // both the public shell and the sign-in gate. It renders nothing elsewhere.
    return (
      <div className="flex h-full min-h-0 flex-col">
        <WindowTabStrip pathname={pathname} href={href} />
        <CopyLinkToast status={copyLinkStatus} />
        <div className="min-h-0 flex-1">
          {publicRoute ? (
            <PublicShell>
              <Outlet />
            </PublicShell>
          ) : (
            <AuthGate anonymousContent={anonymousRepository ? (
              <PublicShell>
                <PublicDocsView {...anonymousRepository} />
              </PublicShell>
            ) : undefined}>
              <AuthenticatedWorkspaceRoot />
            </AuthGate>
          )}
        </div>
      </div>
    )
  },
  notFoundComponent: function RouteNotFound() {
    const { t } = useI18n()
    return <RouteState title={t('route.notFound')} description={t('route.notFoundHint')} />
  },
  errorComponent: function RouteError({ reset }) {
    const { t } = useI18n()
    return (
      <RouteState
        title={t('route.error')}
        description={t('route.errorHint')}
        action={(
          <Button variant="secondary" onClick={reset}>
            <RotateCcw aria-hidden="true" />
            {t('common.retry')}
          </Button>
        )}
      />
    )
  },
})

// ── Index Route (redirect → /home) ────────────────────────────

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/home' })
  },
})

// `/sign_in` is the v1 sign-in URL. AuthGate shows the form on any path, so
// without this route a visitor lands on "page not found" once signed in.
const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'sign_in',
  beforeLoad: () => {
    throw redirect({ to: '/home', replace: true })
  },
})

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'home',
  component: LibraryHome,
})

const organizationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'organizations/$organization',
  component: OrganizationPage,
})

function OrganizationPage() {
  const { organization } = organizationRoute.useParams()
  return <OrganizationOverview organization={organization} />
}

/** Backed by a Git server or a dataset, so it has no Library data or properties. */
function isExternalRepository(workspace: WorkspaceDatabase | undefined) {
  return workspace?.backendKind === 'CLOUDFLARE_ARTIFACTS' || workspace?.backendKind === 'DATA_PLATFORM'
}

const repositoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$organization/$repository',
  component: RepositoryPage,
})

function RepositoryPage() {
  const { organization, repository } = repositoryRoute.useParams()
  const { databases } = useWorkspaceDatabases()
  const workspace = databases.find((item) => item.orgUsername === organization && item.repoUsername === repository)
  if (workspace?.backendKind === 'CLOUDFLARE_ARTIFACTS' || workspace?.backendKind === 'DATA_PLATFORM') {
    return <ExternalRepositoryView
      key={workspace.databaseId ?? workspace.id}
      organization={organization}
      repository={repository}
      operatorId={workspace.operatorId}
      kind={workspace.backendKind}
    />
  }
  return <RepositoryOverview organization={organization} repository={repository} />
}

const repositoryStrategyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$organization/$repository/strategy',
  component: RepositoryStrategyPage,
})

function RepositoryStrategyPage() {
  const { organization, repository } = repositoryStrategyRoute.useParams()
  const { databases } = useWorkspaceDatabases()
  const operatorId = databases.find(database => database.orgUsername === organization && database.repoUsername === repository)?.operatorId
  return <RepositoryStrategyView key={`${organization}/${repository}/${operatorId ?? ''}`} organization={organization} repository={repository} operatorId={operatorId} />
}

const repositorySettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$organization/$repository/settings',
  component: RepositorySettingsPage,
})

function RepositorySettingsPage() {
  const { organization, repository } = repositorySettingsRoute.useParams()
  const { databases, organizations, deleteRepository, applyGitTransfer } = useWorkspaceDatabases()
  const navigate = useNavigate()
  const workspace = databases.find(
    (database) =>
      database.orgUsername === organization && database.repoUsername === repository,
  )

  return (
    <RepositorySettingsView
      key={`${organization}/${repository}/${workspace?.operatorId ?? ''}`}
      organization={organization}
      repository={repository}
      operatorId={workspace?.operatorId}
      externalRepository={isExternalRepository(workspace)}
      gitTransfer={workspace?.backendKind === 'CLOUDFLARE_ARTIFACTS' ? {
        organizations: organizations.map((org) => ({
          ...org,
          label: databases.find((item) => item.operatorId === org.id && item.orgUsername)?.orgUsername ?? org.label,
        })),
        onTransferred: (repo, operation) => {
          applyGitTransfer(repo)
          void navigate({
            to: '/$organization/$repository',
            params: { organization: repo.orgUsername, repository: repo.username },
            replace: operation === 'move',
          })
        },
      } : undefined}
      onDeleteRepository={async () => {
        await deleteRepository(organization, repository, workspace?.operatorId)
        await navigate({ to: '/repositories', replace: true })
      }}
    />
  )
}

const repositoryPropertiesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$organization/$repository/properties',
  component: RepositoryPropertiesPage,
})

function RepositoryPropertiesPage() {
  const { organization, repository } = repositoryPropertiesRoute.useParams()
  const { databases } = useWorkspaceDatabases()
  const operatorId = databases.find(
    (database) =>
      database.orgUsername === organization && database.repoUsername === repository,
  )?.operatorId

  return (
    <RepositoryPropertiesView
      organization={organization}
      repository={repository}
      operatorId={operatorId}
    />
  )
}

const repositoryApiKeysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$organization/$repository/api',
  component: RepositoryApiKeysPage,
})

function RepositoryApiKeysPage() {
  const { organization, repository } = repositoryApiKeysRoute.useParams()
  const { databases } = useWorkspaceDatabases()
  // Keys are verified against the organization that issued them, which
  // /v1/graphql cannot read off the path, so the operator travels as a
  // header. Resolved the same way repository settings resolves it.
  const workspace = databases.find(
    (database) =>
      database.orgUsername === organization && database.repoUsername === repository,
  )

  return (
    <ApiKeysView
      organization={organization}
      repository={repository}
      operatorId={workspace?.operatorId}
      externalRepository={isExternalRepository(workspace)}
    />
  )
}

const legacyRepositoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'repositories/$organization/$repository',
  beforeLoad: ({ params }) => {
    throw redirect({
      to: '/$organization/$repository',
      params,
    })
  },
})

const legacyRepositorySettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'repositories/$organization/$repository/settings',
  beforeLoad: ({ params }) => {
    throw redirect({
      to: '/$organization/$repository/settings',
      params,
    })
  },
})

// ── Databases Layout Route (/databases) ───────────────────────

const databasesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'databases',
  validateSearch: validateRecordSearch,
  beforeLoad: ({ location, search }) => {
    if (location.pathname.replace(/\/+$/, '') === '/databases' && !search.database) {
      throw redirect({ to: '/home' })
    }
  },
  component: DatabasesLayout,
})

function DatabasesLayout() {
  const search = databasesRoute.useSearch()
  const navigate = useNavigate()
  const detailMatch = useMatch({
    from: recordDetailRoute.id,
    shouldThrow: false,
  })
  const recordId = (detailMatch?.params as { recordId?: string })?.recordId
  const legacyRepo = splitRepoDatabaseId(search.database)

  // Legacy URLs selected a repository via ?database=org/repo — forward them
  // to the path-based /$org/$repo/data form.
  useEffect(() => {
    if (!legacyRepo) return
    void navigateToData(
      navigate,
      search.database,
      { view: search.view, status: search.status, sort: search.sort, desc: search.desc },
      { replace: true, recordId }
    )
  }, [legacyRepo, navigate, recordId, search.database, search.desc, search.sort, search.status, search.view])

  if (legacyRepo) return null
  // Data always belongs to a repository. A bare record id can still be traced
  // to one; any other `database` value names nothing.
  return recordId && !search.database
    ? <RecordLookup key={recordId} recordId={recordId} view={search.view} />
    : <RepositoryNotFound />
}

function RepositoryNotFound() {
  const { t } = useI18n()
  return (
    <RouteState
      title={t('repository.notFound')}
      description={t('route.repositoryNotFoundHint')}
      action={(
        <Button variant="secondary" asChild>
          <Link to="/repositories">
            <FolderGit2 aria-hidden="true" />
            {t('sidebar.repositories.viewAll')}
          </Link>
        </Button>
      )}
    />
  )
}

/** Opens `/databases/$recordId`, which names no repository, in the one holding the record. */
function RecordLookup({ recordId, view }: { recordId: string; view?: string }) {
  const navigate = useNavigate()
  const { records, beginRecordsSnapshot, syncRecords } = useDatabaseRecords()
  const [failure, setFailure] = useState<{ message: string; retry: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const record = records.find((candidate) =>
    (candidate.identifier === recordId || candidate.id === recordId) &&
    candidate.orgUsername && candidate.repoUsername)
  const repositoryId = record && `${record.orgUsername}/${record.repoUsername}`
  const dataId = record?.id

  useEffect(() => {
    if (!repositoryId || !dataId) return
    void navigateToData(navigate, repositoryId, { view }, { replace: true, recordId: dataId })
  }, [dataId, navigate, repositoryId, view])

  useEffect(() => {
    if (dataId) return
    let cancelled = false
    void (async () => {
      try {
        for (let round = 0; round < 3; round++) {
          const snapshot = beginRecordsSnapshot()
          const serverRecords = await fetchServerRecords()
          if (cancelled) return
          if (!syncRecords(serverRecords, snapshot)) continue
          if (!serverRecords.some((candidate) =>
            (candidate.identifier === recordId || candidate.id === recordId) &&
            candidate.orgUsername && candidate.repoUsername)) {
            setFailure({ message: translate('detail.notFoundHint', { identifier: recordId }), retry: false })
          }
          return
        }
        setFailure({ message: translate('route.recordChangedWhileLoading'), retry: true })
      } catch (error: unknown) {
        console.warn('Failed to find the repository of a data record', error)
        if (!cancelled) setFailure({ message: translate('route.recordLoadFailed'), retry: true })
      }
    })()
    return () => { cancelled = true }
  }, [attempt, beginRecordsSnapshot, dataId, recordId, syncRecords])

  return (
    <RecordRouteState
      recordIdentifier={recordId}
      error={record ? null : failure?.message}
      onRetry={failure?.retry ? () => {
        setFailure(null)
        setAttempt((value) => value + 1)
      } : undefined}
      onClose={() => void navigate({ to: '/home' })}
    />
  )
}

function DataWorkspace({
  database,
  viewParam,
  status,
  sort,
  desc,
  recordId,
}: {
  database: string
  viewParam?: string
  status?: Status
  sort?: string
  desc?: boolean
  recordId?: string
}) {
  const { t } = useI18n()
  const viewId = viewParam
  const {
    records,
    handleCreateRecord,
    syncRecord,
    refreshRecords,
  } = useDatabaseRecords()
  const {
    databases,
    selectedOrganizationId,
    repositoriesLoading,
    repositoriesError,
    refreshRepositories,
  } = useWorkspaceDatabases()
  const selectedDatabase = getDatabaseProject(databases, database)
  const workflowRepoTarget = useMemo(() => selectedDatabase?.orgUsername && selectedDatabase.repoUsername ? {
    org: selectedDatabase.orgUsername, repo: selectedDatabase.repoUsername,
    operatorId: selectedDatabase.operatorId,
  } : null, [selectedDatabase?.orgUsername, selectedDatabase?.repoUsername, selectedDatabase?.operatorId])
  const repositoryRecordsRevision = useMemo(() => {
    if (
      !selectedDatabase?.orgUsername ||
      !selectedDatabase.repoUsername
    ) {
      return undefined
    }
    const revisions = new Map<string, string>()
    for (const record of records) {
      if (record.orgUsername === selectedDatabase.orgUsername &&
          record.repoUsername === selectedDatabase.repoUsername) {
        revisions.set(record.id, recordRevision(record))
      }
    }
    return revisions
  }, [
    records,
    selectedDatabase?.orgUsername,
    selectedDatabase?.repoUsername,
  ])
  const visibleDatabases = selectedOrganizationId
    ? databases.filter((item) => item.operatorId === selectedOrganizationId)
    : databases
  const {
    ready: databaseViewsReady,
    getViewsForDatabase,
    createDatabaseView,
    updateDatabaseView,
    renameDatabaseView,
    duplicateDatabaseView,
    deleteDatabaseView,
  } = useDatabaseViews()
  const navigate = useNavigate()
  const { open: createModalOpen, setOpen: setCreateModalOpen } = useCreateModal()
  const [draftView, setDraftView] = useState<DatabaseViewDefinition | null>(null)
  const [renameViewTarget, setRenameViewTarget] = useState<DatabaseViewDefinition | null>(null)
  const [deleteViewTarget, setDeleteViewTarget] = useState<DatabaseViewDefinition | null>(null)
  const databaseScopeId = getDatabaseViewScopeId(database)
  // The workspace outlives an individual tab and its record editor. A search
  // is a local navigation aid and leaves the saved view unchanged.
  const [quickSearch, setQuickSearch] = useState<Record<string, string>>({})
  const sessions = useContext(Sessions)
  const repoSession = sessions?.get(databaseScopeId, selectedDatabase?.operatorId)
  const { views: sharedViews, sharing, write: writeSharedView } = useRepositoryViews(workflowRepoTarget, databaseScopeId)
  const personalViews = useMemo(() => getViewsForDatabase(database), [database, getViewsForDatabase])
  const savedViews = useMemo(() => [...personalViews, ...sharedViews], [personalViews, sharedViews])
  // Direct links and shortcuts can preview a layout before its first saved
  // view exists. Visiting the link must not create a saved view.
  const preview = useMemo(() => {
    if (!databaseViewsReady || !database || !isDatabaseViewType(viewId) || viewId === 'table' ||
        personalViews.some((view) => view.type === viewId)) return null
    return normalizeDatabaseView({
      databaseId: databaseScopeId, id: getDefaultDatabaseViewId(databaseScopeId, viewId),
      name: t(`viewTabs.${viewId}`), type: viewId, order: personalViews.length,
    })
  }, [database, databaseScopeId, databaseViewsReady, personalViews, t, viewId])
  const scopedViews = useMemo(() => preview ? [...savedViews, preview] : savedViews, [preview, savedViews])
  const requestedView = resolveDatabaseViewFromParam(scopedViews, databaseScopeId, viewId)
  // An editor may remove the view while another member has unsaved changes.
  // Offer to keep a personal copy only after a successful member check.
  const removedDraft = !requestedView && sharing?.status === 'ready' && draftView?.shared &&
    draftView.databaseId === databaseScopeId && databaseViewUrlParam(draftView) === viewId ? draftView : null
  const savedSelectedView = requestedView ?? removedDraft ?? personalViews[0] ?? getDefaultDatabaseViews(databaseScopeId)[0]
  // A view from another device can arrive after the offline fallback. Keep the link
  // until that view is available or the reader chooses another one.
  const canonicalViewParam = viewId && !requestedView ? viewId : databaseViewUrlParam(savedSelectedView)

  const selectedIdentifier = recordId ?? null

  const navigateWithinDatabase = useCallback(
    (search: DataViewSearch, replace = false) => {
      void navigateToData(navigate, database, search, {
        replace,
        recordId: selectedIdentifier ?? undefined,
      })
    },
    [database, navigate, selectedIdentifier]
  )

  useEffect(() => {
    if (!databaseViewsReady || !savedSelectedView || viewId === canonicalViewParam) return
    navigateWithinDatabase({ view: canonicalViewParam, status, sort, desc }, true)
  }, [canonicalViewParam, databaseViewsReady, desc, navigateWithinDatabase, savedSelectedView, sort, status, viewId])

  useEffect(() => {
    if (!savedSelectedView) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setDraftView((current) => {
        if (current?.shared && current.id === savedSelectedView.id) {
          return current.name === savedSelectedView.name ? current : { ...current, name: savedSelectedView.name }
        }
        return loadDatabaseViewDraft(savedSelectedView)
      })
    })
    return () => {
      cancelled = true
    }
  }, [savedSelectedView])

  const databaseRecords = useMemo(
    () => selectedDatabase ? records.filter((record) => recordMatchesDatabase(record, selectedDatabase)) : [],
    [records, selectedDatabase]
  )

  const selectedDraftView =
    draftView?.id === savedSelectedView?.id ? draftView : null
  const hasLegacySearch = Boolean(status || sort)
  const effectiveView = useMemo(
    () =>
      createViewFromLegacySearch(selectedDraftView ?? savedSelectedView, {
        status,
        sort,
        desc,
      }),
    [desc, savedSelectedView, selectedDraftView, sort, status]
  )
  const dirty = Boolean(selectedDraftView || preview) || hasLegacySearch
  const latestView = useRef(effectiveView)
  useLayoutEffect(() => {
    latestView.current = effectiveView
  }, [effectiveView])

  const selectedRecord = useMemo(
    () =>
      selectedIdentifier
        ? databaseRecords.find(
            (record) => record.identifier === selectedIdentifier || record.id === selectedIdentifier,
          ) ?? null
        : null,
    [databaseRecords, selectedIdentifier]
  )

  const updateDraftView = useCallback(
    (
      updater:
        | DatabaseViewDefinition
        | ((current: DatabaseViewDefinition) => DatabaseViewDefinition)
    ) => {
      setDraftView((current) => {
        const base = current?.id === savedSelectedView.id
          ? current
          : createViewFromLegacySearch(savedSelectedView, { status, sort, desc })
        const next = typeof updater === 'function' ? updater(base) : updater
        const draft = normalizeDatabaseView({ ...next, id: savedSelectedView.id, databaseId: savedSelectedView.databaseId })
        if (JSON.stringify(draft) === JSON.stringify(normalizeDatabaseView(savedSelectedView))) {
          clearDatabaseViewDraft(savedSelectedView)
          return null
        }
        saveDatabaseViewDraft(draft)
        return draft
      })
    },
    [desc, savedSelectedView, sort, status]
  )

  const handleSelectRecord = useCallback(
    (record: DatabaseRecord) => {
      // A temporary ID disappears when the creation response is projected.
      if (isPendingRecordId(record.id)) return
      if (selectedRecord?.id === record.id) {
        void navigateToData(navigate, database, { view: canonicalViewParam })
      } else {
        void navigateToData(
          navigate,
          database,
          { view: canonicalViewParam },
          { recordId: record.id }
        )
      }
    },
    [canonicalViewParam, database, navigate, selectedRecord]
  )

  const handleCreateRecordInDatabase = useCallback(
    (data: Parameters<typeof handleCreateRecord>[0]) => {
      return handleCreateRecord({
        ...data,
        project: data.project ?? selectedDatabase?.label,
        orgUsername: data.orgUsername ?? selectedDatabase?.orgUsername,
        repoUsername: data.repoUsername ?? selectedDatabase?.repoUsername,
        operatorId: data.operatorId ?? selectedDatabase?.operatorId,
      })
    },
    [handleCreateRecord, selectedDatabase]
  )

  /**
   * The "new data" form creates into a repository and then opens the record,
   * so what is left to write gets written in its editor. A record created
   * without a name is named "Untitled" and opens with that title selected.
   */
  const handleCreateAndOpenRecord = useCallback(
    async (data: Parameters<typeof handleCreateRecord>[0]) => {
      const title = data.title.trim()
      const { record, delivered } = await handleCreateRecordInDatabase({
        ...data,
        title: title || translate('common.untitled'),
      })
      // The editor reads the record from library-api. One created offline is
      // queued and not there yet, so it stays in the list the form was
      // opened over, where the local copy is shown, until it is delivered.
      if (!delivered) return
      if (!record.orgUsername || !record.repoUsername || isPendingRecordId(record.id)) return
      // Closed before leaving: a repository table reads an open form as a
      // request to create, and would make a second record on the way back.
      setCreateModalOpen(false)
      await navigateToData(
        navigate,
        `${record.orgUsername}/${record.repoUsername}`,
        {},
        { recordId: record.id, focusTitle: !title }
      )
    },
    [handleCreateRecordInDatabase, navigate, setCreateModalOpen]
  )

  const handleCanvasChange = useCallback((canvas: SharedViewCanvas) => {
    updateDraftView((current) => current.shared
      ? { ...current, shared: { ...current.shared, canvas } } : current)
  }, [updateDraftView])

  const savePersonalView = useCallback((view: DatabaseViewDefinition) => {
    const repo = splitRepoDatabaseId(view.databaseId)
    if (repo && view.layout) saveTableLayout(repo.organization, repo.repository, view.layout, view.id)
    updateDatabaseView({ ...view, layout: undefined })
  }, [updateDatabaseView])

  const handleSaveView = useCallback(async () => {
    if (effectiveView.shared) {
      const saved = await writeSharedView('PUT', effectiveView)
      if (!saved?.shared) return
      if (latestView.current.id !== effectiveView.id) {
        clearDatabaseViewDraft(effectiveView)
        return
      }
      // Keep changes made while this save was in flight.
      if (latestView.current !== effectiveView && latestView.current.shared?.revision === effectiveView.shared.revision) {
        const next = { ...latestView.current, shared: { ...latestView.current.shared, revision: saved.shared.revision } }
        saveDatabaseViewDraft(next)
        setDraftView(next)
        return
      }
    } else {
      savePersonalView(effectiveView)
    }
    clearDatabaseViewDraft(savedSelectedView)
    setDraftView(null)
    navigateWithinDatabase({ view: canonicalViewParam }, true)
  }, [
    canonicalViewParam,
    effectiveView,
    navigateWithinDatabase,
    savePersonalView,
    savedSelectedView,
    writeSharedView,
  ])

  const handleDiscardChanges = useCallback(() => {
    clearDatabaseViewDraft(savedSelectedView)
    setDraftView(null)
    navigateWithinDatabase({ view: preview ? undefined : canonicalViewParam }, true)
  }, [canonicalViewParam, navigateWithinDatabase, preview, savedSelectedView])

  const handleSelectView = useCallback(
    (nextView: DatabaseViewDefinition) => {
      void navigateToData(navigate, database, { view: databaseViewUrlParam(nextView) })
    },
    [database, navigate]
  )

  const handleCreateView = useCallback(
    async (type: DatabaseViewType, name?: string, shared = false) => {
      const nextView = shared
        ? await writeSharedView('POST', createNewDatabaseView(databaseScopeId, type, 0, name))
        : createDatabaseView(database, type, name)
      if (!nextView || latestView.current.id !== effectiveView.id) return
      void navigateToData(navigate, database, { view: databaseViewUrlParam(nextView) })
    },
    [createDatabaseView, database, databaseScopeId, effectiveView.id, navigate, writeSharedView]
  )

  const handleRenameView = useCallback(
    (view: DatabaseViewDefinition) => {
      setRenameViewTarget(view)
    },
    []
  )

  const confirmRenameView = useCallback(
    async (name: string) => {
      if (!renameViewTarget) return
      if (renameViewTarget.shared) {
        const saved = await writeSharedView('PUT', { ...renameViewTarget, name })
        const pending = latestView.current
        if (saved?.shared && pending.id === saved.id && dirty && pending.shared?.revision === renameViewTarget.shared.revision) {
          const next = { ...pending, name: saved.name, shared: { ...pending.shared, revision: saved.shared.revision } }
          saveDatabaseViewDraft(next)
          setDraftView(next)
        }
      } else if (renameViewTarget.id === preview?.id) {
        savePersonalView({ ...effectiveView, name })
        clearDatabaseViewDraft(renameViewTarget)
        setDraftView(null)
      } else {
        renameDatabaseView(renameViewTarget.id, name)
      }
    },
    [dirty, effectiveView, preview, renameDatabaseView, renameViewTarget, savePersonalView, writeSharedView]
  )

  const handleDuplicateView = useCallback(
    async (name: string, shared = false) => {
      const repo = splitRepoDatabaseId(effectiveView.databaseId)
      let nextView: DatabaseViewDefinition | undefined
      if (shared && repo) {
        const layout = effectiveView.shared ? effectiveView.shared.layout
          : effectiveView.layout ?? loadTableLayout(repo.organization, repo.repository, effectiveView.id)
        const canvas = effectiveView.type === 'workflow' && !effectiveView.shared
          ? getSyncedWorkflowCanvas(effectiveView.workflowCanvasKey) : effectiveView.shared?.canvas
        const definition = repositoryViewDefinition({ ...effectiveView, name }, {
          layout: layout === emptyTableLayout ? undefined : layout,
          canvas: canvas ? sharedViewCanvas(canvas) : undefined,
        })
        nextView = await writeSharedView('POST', effectiveView, definition)
      } else if (!shared) {
        nextView = duplicateDatabaseView({ ...effectiveView, layout: undefined }, name)
        if (repo && effectiveView.shared?.layout) {
          saveTableLayout(repo.organization, repo.repository, effectiveView.shared.layout, nextView.id)
        } else if (repo && !effectiveView.shared) {
          copyTableLayout(repo.organization, repo.repository, effectiveView.id, nextView.id)
          if (effectiveView.layout) saveTableLayout(repo.organization, repo.repository, effectiveView.layout, nextView.id)
        }
      }
      if (!nextView || latestView.current.id !== effectiveView.id) return
      void navigateToData(navigate, database, { view: databaseViewUrlParam(nextView) })
    },
    [database, duplicateDatabaseView, effectiveView, navigate, writeSharedView]
  )

  const handleDeleteView = useCallback(
    (view: DatabaseViewDefinition) => {
      setDeleteViewTarget(view)
    },
    []
  )

  const confirmDeleteView = useCallback(
    async () => {
      if (!deleteViewTarget) return
      if (deleteViewTarget.shared) await writeSharedView('DELETE', deleteViewTarget)
      const nextView = scopedViews.find((candidate) => candidate.id !== deleteViewTarget.id)
      if (nextView && latestView.current.id === deleteViewTarget.id) {
        await navigateToData(navigate, database, { view: databaseViewUrlParam(nextView) })
      }
      if (!deleteViewTarget.shared) deleteDatabaseView(deleteViewTarget)
      clearDatabaseViewDraft(deleteViewTarget)
      const repo = splitRepoDatabaseId(deleteViewTarget.databaseId)
      if (repo && !deleteViewTarget.shared) clearTableLayout(repo.organization, repo.repository, deleteViewTarget.id)
    },
    [database, deleteDatabaseView, deleteViewTarget, navigate, scopedViews, writeSharedView]
  )
  // While repositories are still loading, a repo-scoped URL cannot resolve
  // its repository yet. Reporting it missing before the fetch returns would
  // flash on every reload of a data editor URL.
  const waitingForView = viewId && !requestedView && !databaseViewsReady && !selectedIdentifier
  if ((!selectedDatabase && repositoriesLoading) || waitingForView) {
    return (
      <main
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-background"
        data-testid="repository-resolving"
      >
        <RefreshCw
          className="size-5 animate-spin text-primary"
          aria-hidden="true"
        />
      </main>
    )
  }
  if (!selectedDatabase && repositoriesError) {
    return (
      <RouteState
        title={t('errors.loadRepositories')}
        description={t('route.errorHint')}
        action={(
          <Button variant="secondary" onClick={() => {
            void refreshRepositories()
            refreshRecords()
          }}>
            <RefreshCw aria-hidden="true" />
            {t('common.tryAgain')}
          </Button>
        )}
      />
    )
  }
  if (!selectedDatabase?.orgUsername || !selectedDatabase.repoUsername) return <RepositoryNotFound />

  if (selectedIdentifier) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 bg-background">
        <Outlet />
      </div>
    )
  }

  if (viewId?.startsWith(SHARED_VIEW_PREFIX) && !requestedView && sharing) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        {sharing.status === 'loading' ? t('common.loading') : <>
          <p role="status">{t(sharing.status === 'unavailable' ? 'viewTabs.sharedUnavailable' : 'viewTabs.sharedMissing')}</p>
          <div className="flex gap-2">
            {removedDraft ? <>
              <Button variant="secondary" onClick={async () => {
                await handleDuplicateView(removedDraft.name)
                clearDatabaseViewDraft(removedDraft)
              }}>
                {t('viewTabs.privateCopy')}
              </Button>
              <Button variant="ghost" onClick={() => {
                clearDatabaseViewDraft(removedDraft)
                setDraftView(null)
                navigateWithinDatabase({}, true)
              }}>{t('viewTabs.discard')}</Button>
            </> : <>
              <Button variant="secondary" onClick={sharing.refresh}>{t('common.retry')}</Button>
              <Button variant="ghost" onClick={() => handleSelectView(savedSelectedView)}>{t('common.all')}</Button>
            </>}
          </div>
        </>}
      </div>
    )
  }

  const workflow = effectiveView.type === 'workflow'
  const viewTabs = (
    <DatabaseViewTabs
      nested={!workflow}
      sharing={sharing}
      stale={Boolean(effectiveView.shared && effectiveView.shared.revision !== savedSelectedView.shared?.revision)}
      views={scopedViews}
      selectedView={savedSelectedView}
      dirty={dirty}
      onSelectView={handleSelectView}
      onCreateView={handleCreateView}
      onRenameView={handleRenameView}
      onDuplicateView={handleDuplicateView}
      onDeleteView={handleDeleteView}
      onSaveView={handleSaveView}
      onDiscardChanges={handleDiscardChanges}
    />
  )

  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Header */}
        <DatabaseHeader
          organization={selectedDatabase.orgUsername}
          repository={selectedDatabase.repoUsername}
          status={effectiveView.filters.status}
          onClearStatus={() =>
            updateDraftView((current) => ({
              ...current,
              filters: { ...current.filters, status: undefined },
            }))
          }
        />

        {workflow && <div className="shrink-0 border-b border-border px-3">{viewTabs}</div>}
        <div className="flex-1 min-h-0">
          {workflow ? (
            <RepositoryWorkflowView
              key={`${selectedDatabase.id}:${effectiveView.workflowCanvasKey}:${effectiveView.shared?.revision ?? ''}`}
              databaseId={effectiveView.workflowCanvasKey}
              target={workflowRepoTarget!}
              sharedCanvas={effectiveView.shared ? effectiveView.shared.canvas ?? null : undefined}
              onSharedCanvasChange={handleCanvasChange}
              onOpenRecord={handleSelectRecord}
              onRecordSaved={syncRecord}
            />
          ) : (
            // A repository table creates a blank record and opens it, so the
            // "new data" shortcut asks it to rather than opening the form.
            <LibraryTableView
              key={JSON.stringify([selectedDatabase.operatorId, databaseScopeId])}
              org={selectedDatabase.orgUsername!}
              repo={selectedDatabase.repoUsername!}
              operatorId={selectedDatabase.operatorId}
              databaseId={selectedDatabase.databaseId}
              recordsRevision={repositoryRecordsRevision}
              view={effectiveView}
              session={repoSession}
              renderSidePage={(controls) => (
                <DataEditorPage
                  {...controls}
                  edits={repoSession?.edits}
                  org={selectedDatabase.orgUsername!}
                  repo={selectedDatabase.repoUsername!}
                  operatorId={selectedDatabase.operatorId}
                  databaseId={selectedDatabase.databaseId}
                  repoLabel={selectedDatabase.label}
                  onOpenData={(dataId) => navigateToData(navigate, database, { view: canonicalViewParam }, { recordId: dataId })}
                  onOpenLibraryPage={(page) => navigateToData(navigate, `${page.org}/${page.repo}`, {}, { recordId: page.dataId })}
                  onRecordSaved={syncRecord}
                />
              )}
              viewTabs={viewTabs}
              onChangeView={updateDraftView}
              onRecordSaved={syncRecord}
              repoLabel={selectedDatabase.label}
              selectedDataId={selectedRecord?.id ?? null}
              onSelectData={(item) => {
                if (selectedRecord?.id === item.id) {
                  void navigateToData(navigate, database, { view: canonicalViewParam })
                  return
                }
                void navigateToData(
                  navigate,
                  database,
                  { view: canonicalViewParam },
                  { recordId: item.id }
                )
              }}
              createRequested={createModalOpen}
              onCreateRequestHandled={() => setCreateModalOpen(false)}
              onDataCreated={(item) => {
                void navigateToData(
                  navigate,
                  database,
                  { view: canonicalViewParam },
                  { recordId: item.id, focusTitle: true }
                )
              }}
              globalFilter={quickSearch[effectiveView.id] ?? effectiveView.filters.search}
              onGlobalFilterChange={(value) => setQuickSearch((current) => ({ ...current, [effectiveView.id]: value }))}
              onDataDeleted={(dataId) => {
                if (selectedIdentifier === dataId || selectedRecord?.id === dataId) {
                  void navigateToData(navigate, database, { view: canonicalViewParam })
                }
              }}
            />
          )}
        </div>
      </div>
      </div>
      {renameViewTarget ? (
        <RenameDatabaseViewDialog
          key={renameViewTarget.id}
          view={renameViewTarget}
          onCancel={() => setRenameViewTarget(null)}
          onConfirm={confirmRenameView}
        />
      ) : null}
      {deleteViewTarget ? (
        <DeleteDatabaseViewDialog
          key={deleteViewTarget.id}
          view={deleteViewTarget}
          onCancel={() => setDeleteViewTarget(null)}
          onConfirm={confirmDeleteView}
        />
      ) : null}
      <CreateRecordModal
        open={createModalOpen && workflow}
        onClose={() => setCreateModalOpen(false)}
        onCreate={handleCreateAndOpenRecord}
        repositories={visibleDatabases}
        initialRepositoryId={selectedDatabase.id}
      />
    </>
  )
}

// ── Databases Index Route (no detail panel) ───────────────────

const recordsIndexRoute = createRoute({
  getParentRoute: () => databasesRoute,
  path: '/',
  component: () => null,
})

// ── Record Detail Route (/databases/$recordId) ────────────────

const recordDetailRoute = createRoute({
  getParentRoute: () => databasesRoute,
  path: '$recordId',
  component: () => null,
})

// ── Repository Data Routes (/$org/$repo/data) ─────────────────

const repoDataRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$organization/$repository/data',
  validateSearch: validateRepoDataSearch,
  component: RepoDataLayout,
})

function RepoDataLayout() {
  const { organization, repository } = repoDataRoute.useParams()
  const search = repoDataRoute.useSearch()
  const navigate = useNavigate()
  const { databases } = useWorkspaceDatabases()
  const workspace = databases.find((item) => item.orgUsername === organization && item.repoUsername === repository)
  const [merged, setMerged] = useState(0)
  const detailMatch = useMatch({
    from: repoDataRecordRoute.id,
    shouldThrow: false,
  })
  const recordId = (detailMatch?.params as { recordId?: string })?.recordId
  return (
    <>
      <DataWorkspace
        key={merged}
        database={`${organization}/${repository}`}
        viewParam={search.view}
        status={search.status}
        sort={search.sort}
        desc={search.desc}
        recordId={recordId}
      />
      {search.branch && !recordId && (
        <BranchDialog key={`${organization}/${repository}/${search.branch}`} initialId={search.branch}
          target={{ org: organization, repo: repository, operatorId: workspace?.operatorId, repoName: workspace?.label }}
          onMerged={() => setMerged((value) => value + 1)}
          onClose={() => void navigate({
            to: '/$organization/$repository/data', params: { organization, repository },
            search: { ...search, branch: undefined }, replace: true,
          })} />
      )}
    </>
  )
}

const repoDataIndexRoute = createRoute({
  getParentRoute: () => repoDataRoute,
  path: '/',
  component: () => null,
})

const repoDataRecordRoute = createRoute({
  getParentRoute: () => repoDataRoute,
  path: '$recordId',
  component: RepoDataRecordDetail,
})

function RepoDataRecordDetail() {
  const { organization, repository, recordId } = repoDataRecordRoute.useParams()
  const { view } = repoDataRoute.useSearch()
  const database = `${organization}/${repository}`
  const sessions = useContext(Sessions)
  const { records, syncRecord } = useDatabaseRecords()
  const { databases } = useWorkspaceDatabases()
  const navigate = useNavigate()
  const selectedDatabase = getDatabaseProject(databases, database)
  const record = useMemo(
    () => selectedDatabase && records.find((candidate) =>
      (candidate.identifier === recordId || candidate.id === recordId) &&
      recordMatchesDatabase(candidate, selectedDatabase)),
    [records, recordId, selectedDatabase]
  )

  const titleFocusLocation = useRouterState({
    select: ({ location }) => location.state.focusDataTitle === true &&
      location.pathname.replace(/\/$/, '').endsWith(`/${encodeURIComponent(recordId)}`)
      ? location.href
      : undefined,
  })
  // One-shot: once the editor has read it, drop it from this history entry
  // so a reload or back/forward does not select the title again.
  useEffect(() => {
    if (!titleFocusLocation) return
    void navigate({
      href: titleFocusLocation,
      replace: true,
      state: (prev) => ({ ...prev, focusDataTitle: undefined }),
    })
  }, [titleFocusLocation, navigate])

  // The layout reports a missing repository, and draws this only with one.
  if (!selectedDatabase) return null

  return (
    <DataEditorPage
      key={recordId}
      dataId={record?.id ?? recordId}
      edits={sessions?.get(getDatabaseViewScopeId(database), selectedDatabase.operatorId).edits}
      org={organization}
      repo={repository}
      operatorId={selectedDatabase.operatorId}
      databaseId={selectedDatabase.databaseId}
      repoLabel={selectedDatabase.label}
      autoFocusTitle={Boolean(titleFocusLocation)}
      onBack={() => void navigateToData(navigate, database, { view })}
      onOpenData={(dataId) => navigateToData(navigate, database, { view }, { recordId: dataId })}
      onOpenLibraryPage={(page) => navigateToData(navigate, `${page.org}/${page.repo}`, {}, { recordId: page.dataId })}
      onRecordSaved={syncRecord}
    />
  )
}

// ── Repositories Route (/repositories) ────────────────────────

const repositoriesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'repositories',
  component: RepositoriesPage,
})

// ── Repository Template Routes (/t, /t/$templateId) ───────────

// `/t` hides no organization: a username is at least three characters.
const repoTemplatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 't',
  validateSearch: (search: Record<string, unknown>): { org?: string } => ({
    org: typeof search.org === 'string' && search.org ? search.org : undefined,
  }),
  component: RepoTemplatesPage,
})

function RepoTemplatesPage() {
  const { org } = repoTemplatesRoute.useSearch()
  return <TemplatesPage org={org} />
}

const repoTemplateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 't/$templateId',
  component: RepoTemplatePage,
})

function RepoTemplatePage() {
  const { templateId } = repoTemplateRoute.useParams()
  return <TemplateDetailPage key={templateId} templateId={templateId} />
}

// ── Legacy View Routes ────────────────────────────────────────

function validateLegacyViewSearch(search: Record<string, unknown>): { database?: string; status?: Status } {
  return {
    database: typeof search.database === 'string' ? search.database : undefined,
    status: parseRecordStatus(search.status),
  }
}

/** Forwards a URL that named a view in its path to the repository's data page. */
function redirectToView(view: DatabaseViewType, { database, status }: { database?: string; status?: Status }): never {
  const repository = splitRepoDatabaseId(database)
  if (!database) throw redirect({ to: '/repositories' })
  const search = { view, ...(status ? { status } : {}) }
  if (repository) throw redirect({ to: '/$organization/$repository/data', params: repository, search })
  throw redirect({ to: '/databases', search: { database, ...search } })
}

const kanbanRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'databases/board',
  validateSearch: validateLegacyViewSearch,
  beforeLoad: ({ search }) => redirectToView('board', search),
})

const legacyKanbanRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'kanban',
  validateSearch: validateLegacyViewSearch,
  beforeLoad: ({ search }) => redirectToView('board', search),
})

const workflowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'databases/workflow',
  validateSearch: validateLegacyViewSearch,
  beforeLoad: ({ search }) => redirectToView('workflow', { database: search.database }),
})

// ── Chat Route (/chat) ────────────────────────────────────────

const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'chat',
  component: ChatPage,
})

function ChatPage() {
  const { t } = useI18n()
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col p-1 md:p-2">
      {/* Header */}
      <div
        className="flex items-center justify-between px-3 py-2.5 md:px-4 md:py-3 border-b"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center gap-3">
          <h1 className="text-sm font-semibold">{t('shortcuts.chat')}</h1>
        </div>
      </div>

      {/* Chat View */}
      <div className="flex-1 min-h-0 mt-1">
        <ChatView />
      </div>
    </div>
  )
}

// ── Sync Dashboard Route (/sync) ──────────────────────────────

const syncRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'sync',
  component: EngineSyncDashboard,
})

// ── Public Read-only Routes (/public/$org/$repo) ──────────────

const publicRepositoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'public/$organization/$repository',
  component: PublicRepositoryPage,
})

function PublicRepositoryPage() {
  const { organization, repository } = publicRepositoryRoute.useParams()
  return <PublicDocsView organization={organization} repository={repository} />
}

const publicDataRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'public/$organization/$repository/$dataId',
  component: PublicDataPage,
})

function PublicDataPage() {
  const { organization, repository, dataId } = publicDataRoute.useParams()
  return (
    <PublicDocsView
      organization={organization}
      repository={repository}
      dataId={dataId}
    />
  )
}

// ── Shared Document Route (/s/$token) ─────────────────────────

/**
 * One document, opened by an unguessable token.
 *
 * Deliberately not nested under /public: that prefix means "this repo is
 * public", and a shared document usually lives in a private one.
 */
const sharedDataRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 's/$token',
  component: SharedDataPage,
})

function SharedDataPage() {
  const { token } = sharedDataRoute.useParams()
  // Keyed by the token so a new link remounts the reader rather than
  // showing the previous document while the next read is in flight.
  return <SharedDataView key={token} token={token} />
}

// ── Route Tree & Router ───────────────────────────────────────

const routeTree = rootRoute.addChildren([
  indexRoute,
  signInRoute,
  homeRoute,
  organizationRoute,
  repositoryRoute,
  repositoryStrategyRoute,
  repositorySettingsRoute,
  repositoryPropertiesRoute,
  repositoryApiKeysRoute,
  legacyRepositoryRoute,
  legacyRepositorySettingsRoute,
  repoDataRoute.addChildren([repoDataIndexRoute, repoDataRecordRoute]),
  repositoriesRoute,
  repoTemplatesRoute,
  repoTemplateRoute,
  databasesRoute.addChildren([recordsIndexRoute, recordDetailRoute]),
  kanbanRoute,
  workflowRoute,
  legacyKanbanRoute,
  chatRoute,
  syncRoute,
  publicRepositoryRoute,
  publicDataRoute,
  sharedDataRoute,
])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
