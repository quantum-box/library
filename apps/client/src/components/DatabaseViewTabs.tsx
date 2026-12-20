import { useLayoutEffect, useRef, useState } from 'react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger, Input, Popover, PopoverContent, PopoverTrigger,
} from '@tachyon-sdk/native-ui'
import { CalendarRange, Check, ChevronDown, Columns3, Copy, CornerDownLeft, Link2, ListTree, LockKeyhole, MoreHorizontal, Pencil, Plus, Table2, Trash2, UsersRound, Workflow, X } from 'lucide-react'
import { retainNewFocus } from '../lib/ui/retainNewFocus'
import { repositoryViewUrl } from '../lib/databaseViews/repositoryViews'
import type { ViewSharing } from '../lib/databaseViews/useRepositoryViews'
import type { DatabaseViewDefinition, DatabaseViewType } from '../lib/databaseViews/types'
import { useI18n, type MessageKey } from '../i18n'
import { RenameDatabaseViewDialog } from './DatabaseViewDialogs'

const viewTypeMeta: Record<
  DatabaseViewType,
  { icon: typeof Table2; labelKey: MessageKey }
> = {
  list: { icon: ListTree, labelKey: 'viewTabs.list' },
  table: { icon: Table2, labelKey: 'viewTabs.table' },
  board: { icon: Columns3, labelKey: 'viewTabs.board' },
  workflow: { icon: Workflow, labelKey: 'viewTabs.workflow' },
  timeline: { icon: CalendarRange, labelKey: 'viewTabs.timeline' },
}

const legacyTestIdByType: Record<DatabaseViewType, string> = {
  table: 'view-table',
  list: 'view-list',
  board: 'view-kanban',
  workflow: 'view-workflow',
  timeline: 'view-timeline',
}

/**
 * The first view of each type keeps the stable id the rest of the app and the
 * E2E suite address it by. Views are user-added now, so the id can no longer
 * be derived from a seeded view id — later views of the same type fall back to
 * their own id to keep every test id unique.
 */
function viewTestId(view: DatabaseViewDefinition, views: DatabaseViewDefinition[]) {
  const first = views.find((candidate) => candidate.type === view.type)
  if (first?.id === view.id) return legacyTestIdByType[view.type]
  return `database-view-tab-${view.id}`
}

const action = 'flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted'

function NewViewPopover({
  types,
  currentType,
  sharing,
  onCreate,
  onDuplicate,
}: {
  types: DatabaseViewType[]
  currentType: DatabaseViewType
  sharing?: ViewSharing
  onCreate: (type: DatabaseViewType, name?: string, shared?: boolean) => void | Promise<void>
  onDuplicate: (name?: string, shared?: boolean) => void | Promise<void>
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [shared, setShared] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const disabled = busy || (shared && !sharing?.canEdit)
  const scopeButton = 'flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm disabled:opacity-50'
  const defaultType = types.includes(currentType) ? currentType : 'table'
  const defaultButton = useRef<HTMLButtonElement>(null)
  const item = 'flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
  async function create(type?: DatabaseViewType) {
    if (disabled) return
    setBusy(true)
    setError(null)
    try {
      const trimmed = name.trim() || undefined
      if (type) await onCreate(type, trimmed, shared)
      else await onDuplicate(trimmed, shared)
      setOpen(false)
    } catch (error) {
      setError(error instanceof Error ? error.message : t('viewTabs.sharedFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={(next) => {
      if (busy) return
      if (next) {
        setName('')
        setShared(false)
        setError(null)
      }
      setOpen(next)
    }}>
      <PopoverTrigger asChild>
        <button type="button" data-testid="add-view" className={action}
          aria-label={t('viewTabs.newView')} title={t('viewTabs.newView')}>
          <Plus className="size-4" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={t('viewTabs.newView')}
        className="max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto p-1.5 data-[state=closed]:animate-none!"
        onCloseAutoFocus={retainNewFocus}
        onOpenAutoFocus={(event) => {
          // On touch devices keep the optional name field from summoning a keyboard.
          if (window.matchMedia?.('(pointer: coarse)').matches) {
            event.preventDefault()
            defaultButton.current?.focus()
          }
        }}>
        <div className="space-y-2.5 px-2.5 pt-2 pb-1" aria-busy={busy}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t('viewTabs.newView')}</h3>
            {!sharing && <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <LockKeyhole className="size-3.5" aria-hidden />{t('viewTabs.onlyMe')}
            </span>}
          </div>
          <Input value={name} onChange={(event) => setName(event.target.value)}
            aria-label={t('viewDialogs.nameLabel')} autoComplete="off" disabled={busy} maxLength={255}
            placeholder={`${t('viewDialogs.nameLabel')} ${t('common.optionalSuffix')}`}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              void create(defaultType)
            }} />
          {sharing && <div className="space-y-2">
            <div className="flex rounded-lg bg-muted p-0.5" role="group" aria-label={t('viewTabs.visibility')}>
              <button type="button" className={scopeButton} aria-pressed={!shared} disabled={busy}
                onClick={() => { setShared(false); setError(null) }}>
                <LockKeyhole className="size-3.5 shrink-0" aria-hidden />{t('viewTabs.onlyMe')}
              </button>
              <button type="button" className={scopeButton} aria-pressed={shared} disabled={busy || !sharing.canEdit}
                onClick={() => { setShared(true); setError(null) }}>
                <UsersRound className="size-3.5 shrink-0" aria-hidden />{t('shared.badge')}
              </button>
            </div>
            {!sharing.canEdit ? <p className="text-xs text-muted-foreground" role="status">
              {t(sharing.status === 'loading' ? 'common.loading' : sharing.status === 'unavailable'
                ? 'viewTabs.sharedUnavailable' : 'viewTabs.sharedReadOnly')}
              {sharing.status === 'unavailable' &&
                <button type="button" className="ml-1 underline" onClick={sharing.refresh}>{t('common.retry')}</button>}
            </p> : shared && <p className="text-xs leading-relaxed text-muted-foreground">{t('viewTabs.sharedHint')}</p>}
          </div>}
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <p className="text-xs text-muted-foreground">{t('viewTabs.chooseLayout')}</p>
        </div>
        {types.map((type) => {
          const { icon: Icon, labelKey } = viewTypeMeta[type]
          return (
            <button type="button" key={type} ref={type === defaultType ? defaultButton : undefined}
              className={item} data-testid={`new-${type}-view`} disabled={disabled} onClick={() => void create(type)}>
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {t(labelKey)}
              {type === defaultType && <CornerDownLeft className="ml-auto size-3.5 text-muted-foreground" aria-hidden />}
            </button>
          )
        })}
        <div className="mt-1 border-t border-border pt-1">
          <button type="button" className={item} disabled={disabled} onClick={() => void create()}>
            <Copy className="size-4 shrink-0 text-muted-foreground" aria-hidden />{t('viewTabs.copyCurrent')}
          </button>
        </div>
        <p className="px-2.5 pt-1 pb-2 text-xs text-muted-foreground">{t('viewTabs.privacyHint')}</p>
      </PopoverContent>
    </Popover>
  )
}

export function DatabaseViewTabs({
  views,
  selectedView,
  sharing,
  stale,
  dirty,
  onSelectView,
  onCreateView,
  onRenameView,
  onDuplicateView,
  onDeleteView,
  onSaveView,
  onDiscardChanges,
  nested = false,
}: {
  views: DatabaseViewDefinition[]
  selectedView: DatabaseViewDefinition
  sharing?: ViewSharing
  stale?: boolean
  dirty: boolean
  onSelectView: (view: DatabaseViewDefinition) => void
  onCreateView: (type: DatabaseViewType, name?: string, shared?: boolean) => void | Promise<void>
  onRenameView: (view: DatabaseViewDefinition) => void
  onDuplicateView: (name: string, shared?: boolean) => void | Promise<void>
  onDeleteView: (view: DatabaseViewDefinition) => void
  onSaveView: () => void | Promise<void>
  onDiscardChanges: () => void
  nested?: boolean
}) {
  const { t } = useI18n()
  const navRef = useRef<HTMLElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<{ id: string; message: string } | null>(null)
  const [copyForTeam, setCopyForTeam] = useState<string | null>(null)
  const [linkStatus, setLinkStatus] = useState<'copied' | 'failed' | null>(null)
  const link = selectedView.shared && typeof window !== 'undefined' ? repositoryViewUrl(selectedView, window.location.href) : null
  const canEdit = !selectedView.shared || Boolean(sharing?.canEdit)
  const canDelete = canEdit && (Boolean(selectedView.shared) || views.filter((v) => !v.shared).length > 1)
  const ScopeIcon = selectedView.shared ? UsersRound : LockKeyhole
  const saveErrorMessage = stale ? t('viewTabs.sharedConflict')
    : saveError?.id === selectedView.id ? saveError.message : null
  const saveLabel = t(!canEdit || stale ? 'viewTabs.privateCopy' : selectedView.shared ? 'viewTabs.saveShared' : 'common.save')
  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    // The toolbar changes width as controls mount and on split-pane resize.
    // Scroll the tab strip alone so the reader's place in the data is kept.
    const reveal = () => {
      const button = nav.querySelector('[aria-current="page"]')
      if (!button || !nav.clientWidth) return
      const bounds = nav.getBoundingClientRect()
      const tab = button.getBoundingClientRect()
      if (tab.right > bounds.right) nav.scrollLeft += Math.ceil(tab.right - bounds.right)
      else if (tab.left < bounds.left) nav.scrollLeft -= Math.ceil(bounds.left - tab.left)
      setOverflow(nav.scrollWidth > nav.clientWidth + 1)
    }
    const frame = requestAnimationFrame(reveal)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal)
    observer?.observe(nav)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [selectedView.id, views, dirty])

  const types = (Object.keys(viewTypeMeta) as DatabaseViewType[]).filter((type) => nested || type !== 'list')
  function displayName(view: DatabaseViewDefinition) {
    return nested && view.id === `${view.databaseId}:table` && view.name === 'Table'
      ? t('common.all') : view.name
  }
  const copyName = t('viewTabs.copyName', { name: displayName(selectedView) })
  function duplicate(name?: string, shared = false) {
    return onDuplicateView(name || copyName, shared)
  }
  async function save() {
    setSaveError(null)
    setSaving(true)
    try {
      await onSaveView()
    } catch (error) {
      setSaveError({ id: selectedView.id, message: error instanceof Error ? error.message : t('viewTabs.sharedFailed') })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={`flex min-w-0 items-center gap-0.5 ${nested ? 'h-11' : 'h-11 shrink-0 border-b border-border px-3'}`}>
      <nav ref={navRef} className="flex h-full min-w-0 items-stretch gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
        aria-label={t('viewTabs.navLabel')}>
        {views.map((view) => {
          const { icon: Icon, labelKey } = viewTypeMeta[view.type]
          const selected = view.id === selectedView.id
          const name = displayName(view)
          const scope = t(view.shared ? 'shared.badge' : 'viewTabs.onlyMe')
          const description = selected && dirty ? `${scope} · ${t('viewTabs.unsavedChanges')}` : scope
          return (
            <button type="button" key={view.id}
              data-testid={viewTestId(view, views)} aria-current={selected ? 'page' : undefined}
              aria-description={description}
              title={`${t('viewTabs.tabTitle', { name, type: t(labelKey) })} · ${description}`}
              className={`flex max-w-[min(13rem,100%)] shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${selected
                ? 'border-foreground font-semibold text-foreground'
                : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}
              onClick={() => onSelectView(view)}
              onDoubleClick={() => { if (!view.shared || sharing?.canEdit) onRenameView({ ...view, name }) }}>
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{name}</span>
              {view.shared ? <UsersRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                : selected && <LockKeyhole className="size-3 shrink-0 text-muted-foreground" aria-hidden />}
              {selected && dirty && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-indigo-500" />}
            </button>
          )
        })}
      </nav>
      {overflow && views.length > 1 && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid="all-views" className={action}
            aria-label={t('viewTabs.navLabel')} title={t('viewTabs.navLabel')}>
            <ChevronDown className="size-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" onCloseAutoFocus={retainNewFocus}
          className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-60 overflow-y-auto data-[state=closed]:animate-none!">
          {[false, true].map((isShared) => {
            const group = views.filter((view) => Boolean(view.shared) === isShared)
            const Icon = isShared ? UsersRound : LockKeyhole
            return group.length > 0 && <div key={String(isShared)}>
              <DropdownMenuLabel className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon className="size-3.5" aria-hidden />{t(isShared ? 'shared.badge' : 'viewTabs.onlyMe')}
              </DropdownMenuLabel>
              {group.map((view) => {
                const Layout = viewTypeMeta[view.type].icon
                return <DropdownMenuItem key={view.id} onSelect={() => onSelectView(view)}>
                  <Layout className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{displayName(view)}</span>
                  {view.id === selectedView.id && <Check className="ml-auto size-4 shrink-0" aria-hidden />}
                </DropdownMenuItem>
              })}
            </div>
          })}
        </DropdownMenuContent>
      </DropdownMenu>}
      <NewViewPopover key={selectedView.id} types={types} currentType={selectedView.type} sharing={sharing} onCreate={onCreateView} onDuplicate={duplicate} />
      <DropdownMenu onOpenChange={() => setLinkStatus(null)}>
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid="view-options" className={action} aria-label={t('viewTabs.options')} title={t('viewTabs.options')}>
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52 data-[state=closed]:animate-none!" onCloseAutoFocus={retainNewFocus}>
          <DropdownMenuLabel className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ScopeIcon className="size-3.5" aria-hidden />{t(selectedView.shared ? 'shared.badge' : 'viewTabs.onlyMe')}
          </DropdownMenuLabel>
          {link && <DropdownMenuItem onSelect={async (event) => {
            event.preventDefault()
            try {
              await navigator.clipboard.writeText(link)
              setLinkStatus('copied')
            } catch {
              setLinkStatus('failed')
            }
          }}>
            {linkStatus === 'copied' ? <Check className="size-4" aria-hidden /> : <Link2 className="size-4" aria-hidden />}
            <span aria-live="polite">{t(linkStatus === 'copied' ? 'common.copied' : 'sidebar.repositories.copyLink')}</span>
          </DropdownMenuItem>}
          {link && linkStatus === 'failed' && <div className="space-y-1 px-2 pb-1">
            <p role="alert" className="text-xs text-muted-foreground">{t('docs.copyFailed')}</p>
            <Input readOnly aria-label={t('sidebar.repositories.copyLink')} value={link} onFocus={(event) => event.currentTarget.select()} />
          </div>}
          <DropdownMenuItem data-testid="rename-view" disabled={!canEdit || saving} onSelect={() => onRenameView({ ...selectedView, name: displayName(selectedView) })}>
            <Pencil className="size-4" aria-hidden />{t('common.rename')}
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="duplicate-view" onSelect={() => duplicate()}>
            <Copy className="size-4" aria-hidden />{t(selectedView.shared ? 'viewTabs.privateCopy' : 'viewTabs.duplicate')}
          </DropdownMenuItem>
          {!selectedView.shared && sharing?.canEdit &&
            <DropdownMenuItem data-testid="share-view-copy" onSelect={() => setCopyForTeam(selectedView.id)}>
              <UsersRound className="size-4" aria-hidden />{t('viewTabs.shareCopy')}
            </DropdownMenuItem>}
          <DropdownMenuItem data-testid="delete-view" disabled={!canDelete || saving} onSelect={() => onDeleteView({ ...selectedView, name: displayName(selectedView) })}>
            <Trash2 className="size-4" aria-hidden />{t('common.delete')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('viewTabs.newView')} · {t('viewTabs.onlyMe')}</DropdownMenuLabel>
          {types.map((type) => {
            const { icon: Icon, labelKey } = viewTypeMeta[type]
            return (
              <DropdownMenuItem key={type} data-testid={`new-${type}-view`} onSelect={() => onCreateView(type)}>
                <Icon className="size-4 text-muted-foreground" aria-hidden />
                {t(labelKey)}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      {copyForTeam === selectedView.id && (
        <RenameDatabaseViewDialog view={{ ...selectedView, name: displayName(selectedView) }} shareCopy
          onConfirm={(name) => duplicate(name, true)} onCancel={() => setCopyForTeam(null)} />
      )}
      {dirty && (
        <div className="ml-1 flex shrink-0 items-center gap-1">
          {saveErrorMessage && <div role="alert" className="fixed inset-x-4 bottom-5 z-50 mx-auto max-w-md rounded-lg border border-border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg">
            {saveErrorMessage}
          </div>}
          <button type="button" className={action} data-testid="discard-view-changes" disabled={saving}
            onClick={() => { setSaveError(null); onDiscardChanges() }}
            title={t('viewTabs.discard')} aria-label={t('viewTabs.discard')}>
            <X className="size-3.5" aria-hidden />
          </button>
          <button type="button" data-testid={canEdit && !stale ? 'save-view' : 'copy-view-changes'} disabled={saving}
            aria-label={saveLabel} title={selectedView.shared && canEdit && !stale ? t('viewTabs.sharedColumns') : saveLabel}
            className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium hover:bg-muted"
            onClick={() => canEdit && !stale ? void save() : void duplicate()}>
            <span className="hidden sm:inline">{saveLabel}</span>
            <span className="flex items-center gap-1 sm:hidden" aria-hidden>
              {!canEdit || stale ? <Copy className="size-4" /> : <>
                {selectedView.shared && <UsersRound className="size-3.5" />}{t('common.save')}
              </>}
            </span>
          </button>
        </div>
      )}
    </div>
  )
}
