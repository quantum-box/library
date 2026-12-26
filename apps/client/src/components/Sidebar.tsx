import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import {
  Badge,
  Button,
  Combobox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sidebar as NativeSidebar,
  SidebarAccount,
  SidebarAccountInfo,
  SidebarAvatar,
  SidebarFooter,
  SidebarHeader,
  SidebarItem,
  SidebarItemAction,
  SidebarItemLabel,
  SidebarItemRow,
  SidebarSection,
  SidebarSectionLabel,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@tachyon-sdk/native-ui'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsUpDown,
  Copy,
  FlaskConical,
  KeyRound,
  FolderGit2,
  FolderOpen,
  Home,
  LayoutTemplate,
  Loader2,
  LogOut,
  Menu,
  Monitor,
  Moon,
  MoreHorizontal,
  Pin,
  PinOff,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Sun,
  WifiOff,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { DraggableSyntheticListeners } from '@dnd-kit/core'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import libraryAppIcon from '../assets/brand/library-logo/app-icon.svg'
import libraryAppbarLogoDark from '../assets/brand/library-logo/library-logo-appbar-dark.png'
import libraryAppbarLogo from '../assets/brand/library-logo/library-logo-appbar.png'
import { appKitConfig, switchTenantWorkspace } from '../app/kitConfig'
import type { TenantWorkspaceOption } from '../app/kitConfig'
import {
  useWorkspaceDatabases,
  type WorkspaceDatabase,
} from '../contexts/DatabasesContext'
import { useDatabaseRecords } from '../contexts/RecordsContext'
import { useTheme, type ThemeMode } from '../contexts/ThemeContext'
import type { Status } from '../data/mock'
import type { DatabaseViewType } from '../lib/databaseViews/types'
import { navigateToData } from '../lib/ui/dataLocation'
import { collisionPaddingFor, useSafeAreaInsets } from '../lib/ui/safeAreaInsets'
import { isMacPlatform } from '../lib/ui/platform'
import { useIsMobileViewport } from '../lib/ui/useIsMobileViewport'
import { useSidebarPinned } from '../lib/ui/useSidebarPreferences'
import { fetchLibraryAccessibleTenants } from '../lib/recordsApi'
import { countRecordsByRepository } from '../lib/repositoryRecordCounts'
import { listAuthAccounts, loadAuthTokens, loadStoredAuthIdentity } from '../lib/auth'
import { signOutActiveAccount, switchToAccount } from '../lib/accountSwitching'
import { AccountSwitchItems, AddAccountDialog } from './AccountSwitcher'
import { AddPasskeyDialog } from './AddPasskeyDialog'
import { inAppPasskeyEnabled } from '../lib/passkey'
import { shareableUrl } from '../lib/shareUrl'
import { useConnectionStatus } from '../lib/yjs/useYjsRecords'
import { CreateOrganizationDialog } from './CreateOrganizationDialog'
import { CreateRepositoryDialog } from './CreateRepositoryDialog'
import type { LibraryRepoBackendInput } from '../lib/recordsApi'
import { OPEN_CREATE_REPOSITORY_EVENT, openCommandPalette } from '../lib/ui/workspaceEvents'
import { isDesktopApp, requestUpdateCheck } from '../lib/appUpdate'
import { supportsLocalWorkspace } from '../lib/desktop/localWorkspace'
import { saveWorkspaceMode } from '../lib/desktop/workspaceMode'
import { openPreviewFeatures, supportsJupyter } from '../lib/desktop/jupyter'
import { WorkspaceModeSwitch } from './desktop/WorkspaceModeSwitch'
import { useI18n } from '../i18n'
import type { MessageKey } from '../i18n'
import { LanguageMenuSection } from './LanguageMenuSection'
import { SidebarGuideLinks } from './SidebarGuideLinks'
import { SidebarRepositoryTree } from './SidebarPageTree'
import { SidebarRepositoryItem, SidebarRepositoryList } from './SidebarRepositoryList'
import { sidebarRepositoryId, useSidebarRepositoryOrder } from '../lib/ui/sidebarRepositoryOrder'
import { useDialogFocus } from './useDialogFocus'

const themeOptions: Array<{ mode: ThemeMode; labelKey: MessageKey; icon: LucideIcon }> = [
  { mode: 'light', labelKey: 'appearance.light', icon: Sun },
  { mode: 'dark', labelKey: 'appearance.dark', icon: Moon },
  { mode: 'system', labelKey: 'appearance.system', icon: Monitor },
]

const connectionLabelKeys = {
  connected: 'sidebar.connection.synced',
  connecting: 'sidebar.connection.connecting',
  disconnected: 'sidebar.connection.offline',
} as const satisfies Record<string, MessageKey>

const denseSidebarItemClass = 'h-7 px-1.5 text-xs [&_svg]:size-3.5'

function decodePathSegment(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function tenantWorkspaceValue(option: Pick<TenantWorkspaceOption, 'tenantId' | 'workspaceId'>) {
  return `${option.tenantId}::${option.workspaceId}`
}

function initials(value: string) {
  const normalized = value.trim()
  if (!normalized) return 'L'
  return normalized.slice(0, 2).toUpperCase()
}

function sidebarRepositoryKey(database: WorkspaceDatabase, viewerId: string | undefined) {
  return JSON.stringify([viewerId, database.operatorId, database.databaseId, database.id])
}

function sidebarRepositoryLabel({ orgUsername, repoUsername, label }: WorkspaceDatabase) {
  const name = repoUsername || label
  const path = orgUsername && repoUsername ? `${orgUsername}/${repoUsername}` : name
  return { name, path }
}

function AccountMenu({ mobile = false }: { mobile?: boolean }) {
  const [session, setSession] = useState(() => loadAuthTokens())
  const [accounts, setAccounts] = useState(listAuthAccounts)
  const [addingAccount, setAddingAccount] = useState(false)
  const [addingPasskey, setAddingPasskey] = useState(false)
  const { mode, setMode } = useTheme()
  const { t } = useI18n()
  const safeArea = useSafeAreaInsets()

  useEffect(() => {
    const reload = () => {
      setSession(loadAuthTokens())
      setAccounts(listAuthAccounts())
    }
    window.addEventListener('library-auth-change', reload)
    return () => window.removeEventListener('library-auth-change', reload)
  }, [])

  const accountName = session?.email || session?.username || t('account.fallbackName')
  const accountDetail = session?.email ? session.username : t('account.signedIn')

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {mobile ? (
            <Button variant="ghost" size="icon" aria-label={t('account.openMenu')}>
              <span className="flex size-6 items-center justify-center rounded-full bg-selected text-2xs font-medium text-primary dark:text-foreground">
                {initials(accountName)}
              </span>
            </Button>
          ) : (
            <SidebarAccount className="h-8 px-1.5">
              <SidebarAvatar className="dark:text-foreground">{initials(accountName)}</SidebarAvatar>
              <SidebarAccountInfo name={accountName} detail={accountDetail} />
              <ChevronsUpDown aria-hidden="true" />
            </SidebarAccount>
          )}
        </DropdownMenuTrigger>
        {/*
          Three themes and eleven languages make this the tallest menu in the
          app, and on a small phone it does not fit. Capping it at the room Radix
          measured turns the overflow into a scroll instead of a menu that runs
          off the screen. The collision padding is the other half: the notch and
          the home indicator are inside the viewport, and Radix places from
          JavaScript, so it cannot read `env()` for itself.
        */}
        <DropdownMenuContent
          side={mobile ? 'bottom' : 'right'}
          align="end"
          collisionPadding={collisionPaddingFor(safeArea)}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-56 overflow-y-auto overscroll-contain"
        >
          <DropdownMenuLabel className="normal-case tracking-normal">
            <span className="block truncate text-sm font-medium text-foreground">{accountName}</span>
            <span className="mt-0.5 block truncate text-2xs font-normal text-muted-foreground">
              {session?.userId ?? t('account.authenticated')}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <AccountSwitchItems
            accounts={accounts}
            onSwitch={(userId) => switchToAccount(userId)}
            onAdd={() => setAddingAccount(true)}
          />
          {inAppPasskeyEnabled() && (
            <DropdownMenuItem data-testid="account-add-passkey" onSelect={() => setAddingPasskey(true)}>
              <KeyRound aria-hidden="true" />
              {t('account.addPasskey')}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <SidebarGuideLinks />
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('account.appearance')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(value) => setMode(value as ThemeMode)}
          >
            {themeOptions.map(({ mode: optionMode, labelKey, icon: Icon }) => (
              <DropdownMenuRadioItem key={optionMode} value={optionMode}>
                <Icon aria-hidden="true" />
                {t(labelKey)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <LanguageMenuSection />
          <DropdownMenuSeparator />
          {supportsJupyter() && (
            <DropdownMenuItem onSelect={openPreviewFeatures}>
              <FlaskConical aria-hidden="true" />
              {t('preview.title')}
            </DropdownMenuItem>
          )}
          {supportsLocalWorkspace() && (
            <DropdownMenuItem asChild>
              <a href="/local" onClick={() => saveWorkspaceMode('local')}><FolderOpen aria-hidden="true" />{t('local.title')}</a>
            </DropdownMenuItem>
          )}
          {isDesktopApp() && (
            <DropdownMenuItem data-testid="account-check-updates" onSelect={requestUpdateCheck}>
              <RefreshCw aria-hidden="true" />
              {t('account.checkForUpdates')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => signOutActiveAccount()}
          >
            <LogOut aria-hidden="true" />
            {t('account.signOut')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AddAccountDialog open={addingAccount} onOpenChange={setAddingAccount} />
      <AddPasskeyDialog open={addingPasskey} onOpenChange={setAddingPasskey} />
    </>
  )
}

function TenantWorkspaceSwitcher() {
  const { t } = useI18n()
  const options = appKitConfig.tenancy.availableWorkspaces
  if (options.length <= 1) return null

  const currentValue = tenantWorkspaceValue({
    tenantId: appKitConfig.tenant.id,
    workspaceId: appKitConfig.workspace.id,
  })

  return (
    <div className="px-1.5 group-data-[collapsed]/sidebar:hidden">
      <Select
        value={currentValue}
        onValueChange={(value) => {
          const next = options.find((option) => tenantWorkspaceValue(option) === value)
          if (next && tenantWorkspaceValue(next) !== currentValue) switchTenantWorkspace(next)
        }}
      >
        <SelectTrigger data-testid="tenant-workspace-switcher" className="w-full">
          <SelectValue placeholder={t('sidebar.workspace.placeholder')} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={tenantWorkspaceValue(option)} value={tenantWorkspaceValue(option)}>
              {option.tenantName} / {option.workspaceName}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function Sidebar() {
  const { records } = useDatabaseRecords()
  const [viewer, setViewer] = useState(loadStoredAuthIdentity)
  const viewerId = viewer?.userId
  const username = viewer?.username?.trim()
  const {
    databases,
    organizations,
    selectedOrganizationId,
    setSelectedOrganizationId,
    repositoriesLoading,
    repositoriesError,
    refreshRepositories,
    createOrganization,
    createPersonalSpace,
    importOrganization,
    createRepository,
  } = useWorkspaceDatabases()
  const personalOrganization = organizations.find((organization) => organization.isPersonalSpace)
  const navigate = useNavigate()
  const { t } = useI18n()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const search = useRouterState({ select: (state) => state.location.search }) as {
    database?: string
    status?: Status
    view?: string
  }
  const connectionStatus = useConnectionStatus()
  const [pinned, setPinned] = useSidebarPinned(viewerId)
  const isMobileViewport = useIsMobileViewport()
  const [sidebarHovered, setSidebarHovered] = useState(false)
  const [sidebarFocused, setSidebarFocused] = useState(false)
  const [sidebarDragging, setSidebarDragging] = useState(false)
  const expanded = pinned || sidebarHovered || sidebarFocused || sidebarDragging
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const mobileNavRef = useRef<HTMLDivElement>(null)
  const [createOrganizationOpen, setCreateOrganizationOpen] = useState(false)
  const [createRepositoryOpen, setCreateRepositoryOpen] = useState(false)
  const [createRepositoryOrganizationId, setCreateRepositoryOrganizationId] = useState<string | null>(null)
  const [personalSpaceBusy, setPersonalSpaceBusy] = useState(false)
  const [personalSpaceError, setPersonalSpaceError] = useState<string | null>(null)

  const pathSegments = pathname.split('/').filter(Boolean).map(decodePathSegment)
  const repositoryPathSegments = pathSegments[0] === 'repositories'
    ? pathSegments.slice(1)
    : pathSegments
  const pathDatabase = repositoryPathSegments.length >= 2
    ? databases.find(
        (database) =>
          database.orgUsername === repositoryPathSegments[0] &&
          database.repoUsername === repositoryPathSegments[1],
      )
    : undefined
  const selectedDatabaseId = search.database ?? pathDatabase?.id
  const currentPageId = repositoryPathSegments[2] === 'data' ? repositoryPathSegments[3] : undefined
  const currentDatabaseViewType: DatabaseViewType =
    search.view === 'workflow' || search.view?.includes(':workflow')
      ? 'workflow'
      : search.view === 'timeline' || search.view?.includes(':timeline')
        ? 'timeline'
        : search.view === 'board' || search.view?.includes(':board')
          ? 'board'
          : 'table'
  const homeActive = pathname.startsWith('/home')
  const templatesActive = pathname === '/t' || pathname.startsWith('/t/')

  const { sortRepositories, moveRepository } = useSidebarRepositoryOrder(viewerId)
  const sortedDatabases = useMemo(() => sortRepositories(databases), [databases, sortRepositories])
  const visibleDatabases = selectedOrganizationId
    ? sortedDatabases.filter((database) => database.operatorId === selectedOrganizationId)
    : sortedDatabases
  const placeRepository = (sourceId: string, targetId: string, after: boolean) =>
    moveRepository(sourceId, targetId, after, sortedDatabases.map(sidebarRepositoryId))

  const recordCountByRepository = useMemo(
    () => countRecordsByRepository(records, databases),
    [records, databases],
  )

  const organizationOptions = useMemo(
    () => [
      { value: 'all', label: t('sidebar.organizations.all') },
      ...organizations.map((organization) => ({
        value: organization.id,
        label: organization.isPersonalSpace
          ? username
            ? t('sidebar.personalSpace.option', { username })
            : t('sidebar.personalSpace.open')
          : organization.label,
        description: organization.platformTenantId,
      })),
    ],
    [organizations, t, username],
  )

  const closeMobileNav = useCallback(() => setMobileNavOpen(false), [])

  useEffect(() => {
    const updateViewer = () => setViewer(loadStoredAuthIdentity())
    window.addEventListener('library-auth-change', updateViewer)
    return () => window.removeEventListener('library-auth-change', updateViewer)
  }, [])

  // The drawer covers the screen on a phone, so it has to behave like the
  // modal it claims to be: focus moves into it, Tab stays inside, Escape
  // closes it, and focus returns to the button that opened it.
  useDialogFocus({
    open: mobileNavOpen,
    dialogRef: mobileNavRef,
    onClose: closeMobileNav,
  })

  useEffect(() => {
    const openCreateRepository = (event: Event) => {
      const organizationId = (event as CustomEvent<{ organizationId?: string }>).detail?.organizationId
      setCreateRepositoryOrganizationId(organizationId ?? selectedOrganizationId)
      setCreateRepositoryOpen(true)
    }
    window.addEventListener(OPEN_CREATE_REPOSITORY_EVENT, openCreateRepository)
    return () => window.removeEventListener(OPEN_CREATE_REPOSITORY_EVENT, openCreateRepository)
  }, [selectedOrganizationId])

  const handleDatabaseSelect = (databaseId: string | null) => {
    void navigateToData(navigate, databaseId ?? undefined, {
      view: currentDatabaseViewType === 'table' ? undefined : currentDatabaseViewType,
    })
  }

  const handleRepositorySelect = (database: WorkspaceDatabase) => {
    if (database.orgUsername && database.repoUsername) {
      void navigate({
        to: '/$organization/$repository',
        params: {
          organization: database.orgUsername,
          repository: database.repoUsername,
        },
      })
      return
    }

    handleDatabaseSelect(database.id)
  }

  const handleOrganizationSelect = (organizationId: string) => {
    if (organizationId === 'all') {
      setSelectedOrganizationId(null)
      void navigate({
        to: '/repositories',
      })
      return
    }

    const organization = organizations.find((candidate) => candidate.id === organizationId)
    if (!organization) return

    setSelectedOrganizationId(organization.id)
    const organizationPath =
      databases.find(
        (database) => database.operatorId === organization.id && database.orgUsername,
      )?.orgUsername ?? organization.label
    void navigate({
      to: '/organizations/$organization',
      params: { organization: organizationPath },
    })
  }

  const openPersonalSpace = async (closeMobile = false) => {
    if (personalSpaceBusy) return
    setPersonalSpaceError(null)
    setPersonalSpaceBusy(true)
    try {
      const organization = organizations.find((item) => item.isPersonalSpace)
        ?? await createPersonalSpace()
      setSelectedOrganizationId(organization.id)
      const organizationPath = databases.find(
        (database) => database.operatorId === organization.id && database.orgUsername,
      )?.orgUsername ?? organization.label
      await navigate({
        to: '/organizations/$organization',
        params: { organization: organizationPath },
      })
      if (closeMobile) closeMobileNav()
    } catch (error) {
      if (!closeMobile && !expanded) setPinned(true)
      setPersonalSpaceError(error instanceof Error ? error.message : t('common.error'))
    } finally {
      setPersonalSpaceBusy(false)
    }
  }

  const handleCreateOrganization = async (name: string, username: string) => {
    await createOrganization(name, username)
    void navigate({
      to: '/organizations/$organization',
      params: { organization: username },
    })
  }

  const handleImportOrganization = async (tenantId: string) => {
    const organization = await importOrganization(tenantId)
    void navigate({
      to: '/organizations/$organization',
      params: { organization: organization.label },
    })
  }

  const handleCreateRepository = async (
    organizationId: string,
    name: string,
    username: string,
    description: string,
    isPublic: boolean,
    backend?: LibraryRepoBackendInput,
  ) => {
    const database = await createRepository(
      organizationId,
      name,
      username,
      description,
      isPublic,
      ...(backend ? [backend] : []),
    )
    await navigate({
      to: '/$organization/$repository',
      params: {
        organization: database.orgUsername!,
        repository: database.repoUsername!,
      },
    })
    return database
  }

  // Both branches go through `shareableUrl`: inside the desktop and mobile
  // shells `window.location.origin` is `tauri://localhost`, which is an address
  // only this app can open, so pasting it anywhere else hands over a dead link.
  const copyDatabaseLink = async (databaseId: string | null) => {
    const database = databaseId
      ? databases.find((candidate) => candidate.id === databaseId)
      : undefined
    if (database?.orgUsername && database.repoUsername) {
      const organization = encodeURIComponent(database.orgUsername)
      const repository = encodeURIComponent(database.repoUsername)
      await navigator.clipboard.writeText(
        shareableUrl(new URL(`/${organization}/${repository}`, window.location.origin).toString()),
      )
      return
    }

    const url = new URL('/databases', window.location.origin)
    const normalizedId = databaseId ?? undefined
    if (currentDatabaseViewType !== 'table') {
      url.searchParams.set('view', currentDatabaseViewType)
    }
    if (normalizedId) url.searchParams.set('database', normalizedId)
    await navigator.clipboard.writeText(shareableUrl(url.toString()))
  }

  const connectionText = t(connectionLabelKeys[connectionStatus])
  const connectionIndicator = (
    <span
      title={connectionText}
      className={`block size-1.5 shrink-0 rounded-full ${
        connectionStatus === 'connected'
          ? 'bg-success'
          : connectionStatus === 'connecting'
            ? 'bg-warning'
            : 'bg-destructive'
      }`}
    >
      <span className="sr-only">{connectionText}</span>
    </span>
  )

  return (
    <>
      {/*
        Phone shell: one app-bar row of chrome, with the workspace nav behind a
        drawer. The stacked chip rows this replaced ate roughly a fifth of a
        phone screen before any content was drawn.
      */}
      <div className="shrink-0 border-b border-border bg-surface md:hidden">
        <div className="flex h-12 items-center gap-1.5 px-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9"
            data-testid="open-mobile-nav"
            aria-label={t('sidebar.openNavigation')}
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen(true)}
          >
            <Menu aria-hidden="true" />
          </Button>
          <img src={libraryAppIcon} alt="" className="size-4 shrink-0" />
          <span className="shrink-0 text-sm font-semibold">Library</span>
          <span data-testid="sync-presence-status-mobile" className="ml-1">
            {connectionIndicator}
          </span>
          <div className="ml-auto shrink-0">
            <AccountMenu mobile />
          </div>
        </div>
      </div>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <button
            type="button"
            className="absolute inset-0 bg-overlay"
            aria-label={t('sidebar.closeNavigation')}
            onClick={closeMobileNav}
          />
          <div
            ref={mobileNavRef}
            role="dialog"
            aria-modal="true"
            aria-label={t('sidebar.navigationLabel')}
            data-testid="mobile-nav"
            className="absolute inset-y-0 left-0 flex w-[min(19rem,86vw)] flex-col border-r border-border bg-surface pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pt-[env(safe-area-inset-top)] shadow-modal"
          >
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
              <img src={libraryAppIcon} alt="" className="size-4" />
              <span className="text-sm font-semibold">Library</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="ml-auto size-9"
                data-testid="close-mobile-nav"
                aria-label={t('sidebar.closeNavigation')}
                onClick={closeMobileNav}
              >
                <X aria-hidden="true" />
              </Button>
            </div>

            <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
              {/* The palette is otherwise keyboard-only, which leaves a phone
                  with no way into workspace search. */}
              <button
                type="button"
                data-testid="open-command-palette-mobile"
                className="mb-2 flex h-10 w-full items-center gap-2 rounded-md border border-border bg-background px-2 text-sm text-muted-foreground"
                onClick={() => {
                  closeMobileNav()
                  openCommandPalette()
                }}
              >
                <Search className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{t('palette.title')}</span>
              </button>

              {/* Only the picker is conditional. An account with no
                  organizations yet still needs the control that creates its
                  first one, and the desktop sidebar it would fall back to is
                  hidden below `md`. */}
              <div className="flex gap-1 pb-2">
                {organizations.length > 0 && (
                  <div className="min-w-0 flex-1">
                    <Combobox
                      options={organizationOptions}
                      value={selectedOrganizationId ?? 'all'}
                      onValueChange={(organizationId) => {
                        handleOrganizationSelect(organizationId)
                        closeMobileNav()
                      }}
                      placeholder={t('sidebar.organizations.all')}
                      searchPlaceholder={t('sidebar.organizations.searchPlaceholder')}
                    />
                  </div>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={organizations.length > 0 ? 'size-9 shrink-0 p-0' : 'flex-1'}
                  aria-label={t('sidebar.organizations.add')}
                  onClick={() => {
                    closeMobileNav()
                    setCreateOrganizationOpen(true)
                  }}
                >
                  <Plus aria-hidden="true" />
                  {organizations.length === 0 && t('sidebar.organizations.add')}
                </Button>
              </div>
              <div className="pb-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  data-testid="open-personal-space-mobile"
                  disabled={personalSpaceBusy}
                  onClick={() => void openPersonalSpace(true)}
                >
                  {personalSpaceBusy
                    ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    : <UserRound aria-hidden="true" />}
                  <span>{t(personalOrganization ? 'sidebar.personalSpace.open' : 'sidebar.personalSpace.create')}</span>
                  {personalOrganization && username && (
                    <span className="ml-auto truncate text-xs text-muted-foreground">
                      {username}
                    </span>
                  )}
                </Button>
                {personalSpaceError && (
                  <p role="alert" className="px-2 pt-1 text-2xs text-destructive">
                    {t('sidebar.personalSpace.error', { message: personalSpaceError })}
                  </p>
                )}
              </div>

              <nav className="flex flex-col gap-0.5" aria-label={t('sidebar.navigationLabel')}>
                <button
                  type="button"
                  data-testid="view-home-mobile"
                  aria-current={homeActive ? 'page' : undefined}
                  className={`flex h-10 w-full items-center gap-2 rounded-md px-2 text-sm ${
                    homeActive ? 'bg-selected font-medium text-foreground' : 'text-muted-foreground'
                  }`}
                  onClick={() => {
                    closeMobileNav()
                    void navigate({ to: '/home' })
                  }}
                >
                  <Home className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('sidebar.nav.home')}</span>
                </button>
                <button
                  type="button"
                  data-testid="view-templates-mobile"
                  aria-current={templatesActive ? 'page' : undefined}
                  className={`flex h-10 w-full items-center gap-2 rounded-md px-2 text-sm ${
                    templatesActive ? 'bg-selected font-medium text-foreground' : 'text-muted-foreground'
                  }`}
                  onClick={() => {
                    closeMobileNav()
                    void navigate({ to: '/t', search: {} })
                  }}
                >
                  <LayoutTemplate className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('repoTemplates.title')}</span>
                </button>
              </nav>

              <div className="mt-3 flex items-center gap-1 px-2 text-2xs font-medium uppercase tracking-wide text-subtle-foreground">
                <span>{t('sidebar.repositories.heading')}</span>
                <span className="ml-auto">{visibleDatabases.length}</span>
                <button
                  type="button"
                  className="ml-1 inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={t('sidebar.repositories.create')}
                  onClick={() => {
                    closeMobileNav()
                    setCreateRepositoryOrganizationId(selectedOrganizationId)
                    setCreateRepositoryOpen(true)
                  }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                </button>
              </div>

              <div className="mt-1 flex flex-col gap-0.5">
                <button
                  type="button"
                  aria-current={pathname === '/repositories' ? 'page' : undefined}
                  className={`flex h-10 w-full items-center gap-2 rounded-md px-2 text-sm ${
                    pathname === '/repositories'
                      ? 'bg-selected font-medium text-foreground'
                      : 'text-muted-foreground'
                  }`}
                  onClick={() => {
                    closeMobileNav()
                    void navigate({ to: '/repositories' })
                  }}
                >
                  <FolderGit2 className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('sidebar.repositories.viewAll')}</span>
                  <Badge variant="neutral" className="ml-auto">{databases.length}</Badge>
                </button>

                {repositoriesLoading && visibleDatabases.length === 0 && (
                  <span className="flex h-10 items-center gap-2 px-2 text-sm text-subtle-foreground">
                    <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
                    {t('sidebar.repositories.loading')}
                  </span>
                )}

                {!repositoriesLoading && repositoriesError && (
                  <button
                    type="button"
                    className="flex h-10 w-full items-center gap-2 rounded-md px-2 text-sm text-muted-foreground"
                    onClick={() => void refreshRepositories()}
                  >
                    <AlertCircle className="size-4 text-destructive" aria-hidden="true" />
                    {t('sidebar.repositories.retry')}
                  </button>
                )}

                {!repositoriesError && (
                  <SidebarRepositoryList mobile onMove={placeRepository}>
                    {visibleDatabases.map((database) => {
                      const { name, path } = sidebarRepositoryLabel(database)
                      const { orgUsername, repoUsername } = database
                      const current = selectedDatabaseId === database.id && !currentPageId
                      const isDatabaseRepo = !database.backendKind || database.backendKind === 'DATABASE'
                      const repositoryId = sidebarRepositoryId(database)
                      const renderRow = (listeners: DraggableSyntheticListeners) => (
                        <button
                          type="button"
                          data-testid={`database-${database.id}-mobile`}
                          title={path}
                          aria-label={path}
                          aria-current={current ? 'page' : undefined}
                          {...listeners}
                          className={`flex h-10 w-full items-center gap-2 select-none rounded-md px-2 text-sm [-webkit-touch-callout:none] ${
                            current
                              ? 'bg-selected font-medium text-foreground'
                              : 'text-muted-foreground'
                          }`}
                          onClick={() => {
                            closeMobileNav()
                            handleRepositorySelect(database)
                          }}
                        >
                          <FolderGit2 className="size-4 shrink-0" aria-hidden="true" />
                          <span className="truncate">{name}</span>
                          {isDatabaseRepo ? <span className="ml-auto text-2xs text-subtle-foreground">
                            {recordCountByRepository.get(database.id) ?? 0}
                          </span> : null}
                        </button>
                      )
                      if (!isDatabaseRepo || !orgUsername || !repoUsername) {
                        return (
                          <SidebarRepositoryItem key={database.id} id={repositoryId} name={path}>{renderRow}</SidebarRepositoryItem>
                        )
                      }
                      return (
                        <SidebarRepositoryItem key={sidebarRepositoryKey(database, viewerId)} id={repositoryId} name={path}>
                          {(listeners) => (
                            <SidebarRepositoryTree
                              org={orgUsername}
                              repo={repoUsername}
                              operatorId={database.operatorId}
                              databaseId={database.databaseId}
                              viewerId={viewerId}
                              name={path}
                              currentPageId={pathDatabase?.id === database.id ? currentPageId : undefined}
                              visible={isMobileViewport}
                              mobile
                              onNavigate={closeMobileNav}
                            >
                              {renderRow(listeners)}
                            </SidebarRepositoryTree>
                          )}
                        </SidebarRepositoryItem>
                      )
                    })}
                  </SidebarRepositoryList>
                )}

                {!repositoriesLoading && !repositoriesError && visibleDatabases.length === 0 && (
                  <span className="flex h-10 items-center gap-2 px-2 text-sm text-subtle-foreground">
                    <WifiOff className="size-4" aria-hidden="true" />
                    {t('sidebar.repositories.empty')}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 flex-col gap-2 border-t border-border p-2">
              <Button
                variant="primary"
                size="sm"
                className="w-full"
                onClick={() => {
                  closeMobileNav()
                  setCreateRepositoryOrganizationId(selectedOrganizationId)
                  setCreateRepositoryOpen(true)
                }}
              >
                <Plus aria-hidden="true" />
                {t('sidebar.repositories.new')}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div
        className={`relative hidden shrink-0 md:block ${pinned ? 'w-60' : 'w-0 md:[&+*>header]:pl-12 md:[&+*>*:first-child>header]:pl-12'}`}
        onPointerEnter={() => setSidebarHovered(true)}
        onPointerLeave={() => setSidebarHovered(false)}
        onFocusCapture={() => setSidebarFocused(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSidebarFocused(false)
        }}
      >
        {!pinned && (
          <div
            aria-hidden="true"
            className="absolute inset-y-0 left-0 z-40 w-2"
          />
        )}
        {!pinned && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-testid="reveal-side-nav"
            aria-label={t('sidebar.expand')}
            aria-expanded={expanded}
            className="absolute left-1 top-1.5 z-[60] size-8"
            onClick={() => setPinned(true)}
          >
            <Menu aria-hidden="true" />
          </Button>
        )}
        <NativeSidebar
          data-testid="side-nav"
          collapsed={!expanded}
          inert={!expanded}
          className={`absolute inset-y-0 left-0 z-50 gap-0 p-1.5 ${pinned ? '' : 'shadow-xl'} ${expanded ? '' : 'invisible pointer-events-none'} ${sidebarDragging ? 'cursor-grabbing' : ''}`}
          aria-label={t('sidebar.navigationLabel')}
        >
          <SidebarHeader className={`h-7 pr-1.5 text-xs ${pinned ? 'pl-1.5' : 'pl-9'}`}>
            {expanded ? (
              <Link
                to="/home"
                className="min-w-0 flex-1"
                aria-label={t('sidebar.workspaceHome', { workspace: appKitConfig.workspace.name })}
              >
                <img
                  src={libraryAppbarLogo}
                  alt="Library"
                  className="h-5 w-auto max-w-[7.5rem] object-contain dark:hidden"
                />
                <img
                  src={libraryAppbarLogoDark}
                  alt="Library"
                  className="hidden h-5 w-auto max-w-[7.5rem] object-contain dark:block"
                />
              </Link>
            ) : (
              <img src={libraryAppIcon} alt="Library" className="size-4" />
            )}
            {expanded && <span data-testid="sync-presence-status">{connectionIndicator}</span>}
            {expanded && (
              <Button
                data-testid="toggle-side-nav"
                variant="ghost"
                size="icon"
                className="size-6"
                onClick={() => {
                  setPinned(!pinned)
                  setSidebarHovered(false)
                  setSidebarFocused(false)
                }}
                aria-label={t(pinned ? 'sidebar.unpin' : 'sidebar.pin')}
                title={t(pinned ? 'sidebar.unpin' : 'sidebar.pin')}
                aria-pressed={pinned}
              >
                {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
              </Button>
            )}
          </SidebarHeader>

          {!expanded && (
            <>
              <SidebarSection className="gap-0 [&:not(:first-child)]:mt-2">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <SidebarItem
                      data-testid="toggle-side-nav"
                      onClick={() => setPinned(true)}
                      aria-label={t('sidebar.expand')}
                    >
                      <PanelLeftOpen aria-hidden="true" />
                    </SidebarItem>
                  </TooltipTrigger>
                  <TooltipContent side="right">{t('sidebar.expand')}</TooltipContent>
                </Tooltip>
              </SidebarSection>
              <div className="flex justify-center px-2 py-1">
                <span data-testid="sync-presence-status" className="flex size-8 items-center justify-center">
                  {connectionIndicator}
                </span>
              </div>
            </>
          )}

          {expanded && (
            <SidebarSection className="gap-0 [&:not(:first-child)]:mt-1.5">
              <SidebarItem
                data-testid="open-command-palette"
                className={denseSidebarItemClass}
                onClick={openCommandPalette}
              >
                <Search aria-hidden="true" />
                <SidebarItemLabel>{t('palette.title')}</SidebarItemLabel>
                {/* The palette deliberately has no Ctrl+K, so only a Mac has a key to show. */}
                {isMacPlatform() && <Kbd>⌘ K</Kbd>}
              </SidebarItem>
            </SidebarSection>
          )}

          {expanded && <WorkspaceModeSwitch current="cloud" className="mx-1.5 mt-1.5" />}

          <TenantWorkspaceSwitcher />

          {expanded && (
            <div className="flex gap-1 px-1.5 pt-1.5">
              {organizations.length > 0 && (
                <div className="min-w-0 flex-1">
                  <Combobox
                    options={organizationOptions}
                    value={selectedOrganizationId ?? 'all'}
                    onValueChange={handleOrganizationSelect}
                    placeholder={t('sidebar.organizations.all')}
                    searchPlaceholder={t('sidebar.organizations.searchPlaceholder')}
                    className="bg-surface"
                  />
                </div>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="shrink-0"
                    aria-label={t('sidebar.organizations.add')}
                    onClick={() => setCreateOrganizationOpen(true)}
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">{t('sidebar.organizations.add')}</TooltipContent>
              </Tooltip>
            </div>
          )}

          {expanded ? (
            <div className="px-1.5 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-start px-1"
                data-testid="open-personal-space"
                disabled={personalSpaceBusy}
                onClick={() => void openPersonalSpace()}
              >
                {personalSpaceBusy
                  ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  : <UserRound aria-hidden="true" />}
                <span>{t(personalOrganization ? 'sidebar.personalSpace.open' : 'sidebar.personalSpace.create')}</span>
                {personalOrganization && username && (
                  <span title={username} className="ml-auto truncate text-2xs text-muted-foreground">
                    {username}
                  </span>
                )}
              </Button>
              {personalSpaceError && (
                <p role="alert" className="px-2 pt-1 text-2xs text-destructive">
                  {t('sidebar.personalSpace.error', { message: personalSpaceError })}
                </p>
              )}
            </div>
          ) : (
            <SidebarSection className="gap-0 [&:not(:first-child)]:mt-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <SidebarItem
                    data-testid="open-personal-space-collapsed"
                    onClick={() => void openPersonalSpace()}
                    aria-label={t(personalOrganization ? 'sidebar.personalSpace.open' : 'sidebar.personalSpace.create')}
                    aria-disabled={personalSpaceBusy}
                  >
                    {personalSpaceBusy
                      ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      : <UserRound aria-hidden="true" />}
                  </SidebarItem>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {t(personalOrganization ? 'sidebar.personalSpace.open' : 'sidebar.personalSpace.create')}
                </TooltipContent>
              </Tooltip>
            </SidebarSection>
          )}

          <SidebarSection className="gap-0 [&:not(:first-child)]:mt-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarItem asChild active={homeActive} className={denseSidebarItemClass}>
                  <Link data-testid="view-home" aria-label={t('sidebar.nav.home')} to="/home">
                    <Home aria-hidden="true" />
                    <SidebarItemLabel>{t('sidebar.nav.home')}</SidebarItemLabel>
                    <Kbd>G H</Kbd>
                  </Link>
                </SidebarItem>
              </TooltipTrigger>
              {!expanded && <TooltipContent side="right">{t('sidebar.nav.home')}</TooltipContent>}
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarItem asChild active={templatesActive} className={denseSidebarItemClass}>
                  <Link data-testid="view-templates" aria-label={t('repoTemplates.title')} to="/t" search={{}}>
                    <LayoutTemplate aria-hidden="true" />
                    <SidebarItemLabel>{t('repoTemplates.title')}</SidebarItemLabel>
                  </Link>
                </SidebarItem>
              </TooltipTrigger>
              {!expanded && <TooltipContent side="right">{t('repoTemplates.title')}</TooltipContent>}
            </Tooltip>
          </SidebarSection>

          <SidebarSection className="relative min-h-0 flex-1 gap-0 overflow-y-auto [&:not(:first-child)]:mt-2">
            <SidebarSectionLabel className="h-5 px-1.5 text-2xs">
              {t('sidebar.repositories.heading')}
              <span className="ml-auto">{visibleDatabases.length}</span>
              <button
                type="button"
                className="ml-1 inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                aria-label={t('sidebar.repositories.create')}
                onClick={() => {
                  setCreateRepositoryOrganizationId(selectedOrganizationId)
                  setCreateRepositoryOpen(true)
                }}
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </button>
            </SidebarSectionLabel>

            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarItem
                  active={pathname === '/repositories'}
                  aria-label={t('sidebar.repositories.viewAll')}
                  className={denseSidebarItemClass}
                  onClick={() => void navigate({ to: '/repositories' })}
                >
                  <FolderGit2 aria-hidden="true" />
                  <SidebarItemLabel>{t('sidebar.repositories.viewAll')}</SidebarItemLabel>
                  <Badge variant="neutral">{databases.length}</Badge>
                </SidebarItem>
              </TooltipTrigger>
              {!expanded && (
                <TooltipContent side="right">{t('sidebar.repositories.viewAll')}</TooltipContent>
              )}
            </Tooltip>

            {repositoriesLoading && visibleDatabases.length === 0 && (
              <SidebarItem disabled className={denseSidebarItemClass}>
                <RefreshCw className="animate-spin" aria-hidden="true" />
                <SidebarItemLabel>{t('sidebar.repositories.loading')}</SidebarItemLabel>
              </SidebarItem>
            )}

            {!repositoriesLoading && repositoriesError && (
              <SidebarItem className={denseSidebarItemClass} onClick={() => void refreshRepositories()}>
                <AlertCircle className="text-destructive" aria-hidden="true" />
                <SidebarItemLabel>{t('sidebar.repositories.retry')}</SidebarItemLabel>
              </SidebarItem>
            )}

            {!repositoriesError && (
              <SidebarRepositoryList onMove={placeRepository} onDraggingChange={setSidebarDragging}>
                {visibleDatabases.map((database, index) => {
                  const { name, path } = sidebarRepositoryLabel(database)
                  const { orgUsername, repoUsername } = database
                  const isDatabaseRepo = !database.backendKind || database.backendKind === 'DATABASE'
                  const count = recordCountByRepository.get(database.id) ?? 0
                  const repositoryId = sidebarRepositoryId(database)
                  const renderRow = (listeners: DraggableSyntheticListeners) => (
                    <SidebarItemRow>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <SidebarItem
                            {...listeners}
                            active={selectedDatabaseId === database.id && !currentPageId}
                            aria-label={path}
                            className={denseSidebarItemClass}
                            onClick={() => handleRepositorySelect(database)}
                            data-testid={`database-${database.id}`}
                            title={path}
                          >
                            <FolderGit2 aria-hidden="true" />
                            <SidebarItemLabel>{name}</SidebarItemLabel>
                            <span className="min-w-5 shrink-0 text-center text-2xs tabular-nums text-subtle-foreground group-hover/row:invisible group-focus-within/row:invisible">
                              {isDatabaseRepo ? count : null}
                            </span>
                          </SidebarItem>
                        </TooltipTrigger>
                        {!expanded && <TooltipContent side="right">{path}</TooltipContent>}
                      </Tooltip>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <SidebarItemAction
                            data-testid={`database-actions-${database.id}`}
                            aria-label={t('sidebar.repositories.actionsFor', { name: path })}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </SidebarItemAction>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          data-testid="database-context-menu"
                          side="right"
                          align="start"
                        >
                          <DropdownMenuLabel className="max-w-56 truncate normal-case tracking-normal">
                            {path}
                          </DropdownMenuLabel>
                          <DropdownMenuItem
                            data-testid="database-context-open"
                            onSelect={() => handleRepositorySelect(database)}
                          >
                            <Check aria-hidden="true" />
                            {t('sidebar.repositories.open')}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            data-testid="database-context-copy-link"
                            onSelect={() => void copyDatabaseLink(database.id)}
                          >
                            <Copy aria-hidden="true" />
                            {t('sidebar.repositories.copyLink')}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            disabled={index === 0}
                            onSelect={() => placeRepository(
                              repositoryId, sidebarRepositoryId(visibleDatabases[index - 1]), false,
                            )}
                          >
                            <ArrowUp aria-hidden="true" />
                            {t('sidebar.repositories.moveUp')}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={index === visibleDatabases.length - 1}
                            onSelect={() => placeRepository(
                              repositoryId, sidebarRepositoryId(visibleDatabases[index + 1]), true,
                            )}
                          >
                            <ArrowDown aria-hidden="true" />
                            {t('sidebar.repositories.moveDown')}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </SidebarItemRow>
                  )
                  if (!isDatabaseRepo || !orgUsername || !repoUsername) {
                    return (
                      <SidebarRepositoryItem key={database.id} id={repositoryId} name={path}>{renderRow}</SidebarRepositoryItem>
                    )
                  }
                  return (
                    <SidebarRepositoryItem key={sidebarRepositoryKey(database, viewerId)} id={repositoryId} name={path}>
                      {(listeners) => (
                        <SidebarRepositoryTree
                          org={orgUsername}
                          repo={repoUsername}
                          operatorId={database.operatorId}
                          databaseId={database.databaseId}
                          viewerId={viewerId}
                          name={path}
                          currentPageId={pathDatabase?.id === database.id ? currentPageId : undefined}
                          visible={expanded && !isMobileViewport}
                          onDraggingChange={setSidebarDragging}
                        >
                          {renderRow(listeners)}
                        </SidebarRepositoryTree>
                      )}
                    </SidebarRepositoryItem>
                  )
                })}
              </SidebarRepositoryList>
            )}

            {!repositoriesLoading && !repositoriesError && visibleDatabases.length === 0 && (
              <SidebarItem disabled className={denseSidebarItemClass}>
                <WifiOff aria-hidden="true" />
                <SidebarItemLabel>{t('sidebar.repositories.empty')}</SidebarItemLabel>
              </SidebarItem>
            )}
          </SidebarSection>

          <SidebarFooter className="pt-2">
            <AccountMenu />
          </SidebarFooter>
        </NativeSidebar>
      </div>
      <CreateOrganizationDialog
        open={createOrganizationOpen}
        onClose={() => setCreateOrganizationOpen(false)}
        onCreate={handleCreateOrganization}
        onImport={handleImportOrganization}
        loadTenants={fetchLibraryAccessibleTenants}
      />
      <CreateRepositoryDialog
        open={createRepositoryOpen}
        organizations={organizations}
        defaultOrganizationId={createRepositoryOrganizationId ?? selectedOrganizationId}
        onClose={() => setCreateRepositoryOpen(false)}
        onCreate={handleCreateRepository}
      />
    </>
  )
}
