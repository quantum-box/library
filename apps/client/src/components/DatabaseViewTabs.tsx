import { useLayoutEffect, useRef } from 'react'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@tachyon-sdk/native-ui'
import { CalendarRange, Columns3, Copy, ListTree, MoreHorizontal, Pencil, Plus, Table2, Trash2, Workflow, X } from 'lucide-react'
import { retainNewFocus } from '../lib/ui/retainNewFocus'
import type { DatabaseViewDefinition, DatabaseViewType } from '../lib/databaseViews/types'
import { useI18n, type MessageKey } from '../i18n'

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

export function DatabaseViewTabs({
  views,
  selectedView,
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
  dirty: boolean
  onSelectView: (view: DatabaseViewDefinition) => void
  onCreateView: (type: DatabaseViewType) => void
  onRenameView: (view: DatabaseViewDefinition) => void
  onDuplicateView: (view: DatabaseViewDefinition) => void
  onDeleteView: (view: DatabaseViewDefinition) => void
  onSaveView: () => void
  onDiscardChanges: () => void
  nested?: boolean
}) {
  const { t } = useI18n()
  const selectedRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [selectedView.id, dirty])

  const newViews = (Object.keys(viewTypeMeta) as DatabaseViewType[])
    .filter((type) => nested || type !== 'list')
    .map((type) => {
      const { icon: Icon, labelKey } = viewTypeMeta[type]
      return (
        <DropdownMenuItem key={type} data-testid={`new-${type}-view`} onSelect={() => onCreateView(type)}>
          <Icon className="size-4 text-muted-foreground" aria-hidden />
          {t(labelKey)}
        </DropdownMenuItem>
      )
    })
  const action = 'flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted'

  return (
    <div className={`flex min-w-0 items-center gap-0.5 ${nested ? 'h-11' : 'h-11 shrink-0 border-b border-border px-3'}`}>
      <nav className="flex h-full min-w-0 items-stretch gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
        aria-label={t('viewTabs.navLabel')}>
        {views.map((view) => {
          const { icon: Icon, labelKey } = viewTypeMeta[view.type]
          const selected = view.id === selectedView.id
          const name = nested && view.id === `${view.databaseId}:table` && view.name === 'Table'
            ? t('common.all') : view.name
          return (
            <button type="button" key={view.id} ref={selected ? selectedRef : undefined}
              data-testid={viewTestId(view, views)} aria-current={selected ? 'page' : undefined}
              title={t('viewTabs.tabTitle', { name, type: t(labelKey) })}
              className={`flex max-w-52 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${selected
                ? 'border-foreground font-semibold text-foreground'
                : 'border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}
              onClick={() => onSelectView(view)}>
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{name}</span>
              {selected && dirty && <span aria-label={t('viewTabs.unsavedChanges')} className="size-1.5 shrink-0 rounded-full bg-indigo-500" />}
            </button>
          )
        })}
      </nav>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid="add-view" className={action} aria-label={t('viewTabs.newView')} title={t('viewTabs.newView')}>
            <Plus className="size-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48 data-[state=closed]:animate-none!" onCloseAutoFocus={retainNewFocus}>
          <DropdownMenuLabel>{t('viewTabs.newView')}</DropdownMenuLabel>
          {newViews}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid="view-options" className={action} aria-label={t('viewTabs.options')} title={t('viewTabs.options')}>
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52 data-[state=closed]:animate-none!" onCloseAutoFocus={retainNewFocus}>
          <DropdownMenuItem data-testid="rename-view" onSelect={() => onRenameView(selectedView)}>
            <Pencil className="size-4" aria-hidden />{t('common.rename')}
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="duplicate-view" onSelect={() => onDuplicateView(selectedView)}>
            <Copy className="size-4" aria-hidden />{t('viewTabs.duplicate')}
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="delete-view" disabled={views.length <= 1} onSelect={() => onDeleteView(selectedView)}>
            <Trash2 className="size-4" aria-hidden />{t('common.delete')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('viewTabs.newView')}</DropdownMenuLabel>
          {newViews}
        </DropdownMenuContent>
      </DropdownMenu>
      {dirty && (
        <div className="ml-1 flex shrink-0 items-center gap-1">
          <button type="button" className={action} data-testid="discard-view-changes" onClick={onDiscardChanges}
            title={t('viewTabs.discard')} aria-label={t('viewTabs.discard')}>
            <X className="size-3.5" aria-hidden />
          </button>
          <button type="button" data-testid="save-view"
            className="h-7 rounded-md border border-border px-2 text-xs font-medium hover:bg-muted" onClick={onSaveView}>
            {t('common.save')}
          </button>
        </div>
      )}
    </div>
  )
}
