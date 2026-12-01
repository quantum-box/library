import { Link } from '@tanstack/react-router'
import { ChevronRight, FileText, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { fetchLibraryDataTree, type LibraryDataTreeEntry } from '../lib/recordsApi'
import { DATA_TREE_CHANGED_EVENT } from '../lib/ui/workspaceEvents'

interface TreeProps {
  org: string
  repo: string
  operatorId?: string
  currentPageId?: string
  mobile?: boolean
  onNavigate?: () => void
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
      <ChevronRight className={`size-3.5 ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
    </button>
  )
}

export function SidebarRepositoryTree({ name, visible, children, ...tree }: TreeProps & {
  name: string
  visible: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const id = useId()
  const { org, repo } = tree

  useEffect(() => {
    const refresh = (event: Event) => {
      const { detail } = event as CustomEvent<{ org: string; repo: string }>
      if (detail.org === org && detail.repo === repo) setRevision((value) => value + 1)
    }
    window.addEventListener(DATA_TREE_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(DATA_TREE_CHANGED_EVENT, refresh)
  }, [org, repo])

  return (
    <div>
      <div className="flex min-w-0 items-center">
        {visible && <BranchToggle name={name} open={open} controls={id} onClick={() => setOpen(!open)} />}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      <SidebarPageBranch {...tree} id={id} active={visible && open} revision={revision} depth={0} />
    </div>
  )
}

interface BranchProps extends TreeProps {
  id: string
  parentId?: string
  active: boolean
  revision: number
  depth: number
}

interface BranchContents {
  items: LibraryDataTreeEntry[]
  revision?: number
  nextPage?: number
  failedPage?: number
}

function SidebarPageBranch({ id, parentId, active, revision, depth, ...tree }: BranchProps) {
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
        {items.map((item) => (
          <SidebarPageItem key={item.id} {...tree} item={item} active={active} revision={revision} depth={depth} />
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

function SidebarPageItem({ item, active, revision, depth, ...tree }: TreeProps & {
  item: LibraryDataTreeEntry
  active: boolean
  revision: number
  depth: number
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const id = useId()
  const name = item.name || t('common.untitled')
  const current = tree.currentPageId === item.id
  return (
    <li>
      <div className="flex min-w-0 items-center">
        {item.hasChildren ? (
          <BranchToggle name={name} open={open} controls={id} onClick={() => setOpen(!open)} />
        ) : (
          <span className="w-5 shrink-0 max-md:w-8" aria-hidden="true" />
        )}
        <Link
          to="/$organization/$repository/data/$recordId"
          params={{ organization: tree.org, repository: tree.repo, recordId: item.id }}
          aria-current={current ? 'page' : undefined}
          title={name}
          onClick={(event) => {
            if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) tree.onNavigate?.()
          }}
          className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${tree.mobile ? 'h-10 text-sm' : 'h-7 text-xs'} ${current ? 'bg-selected font-medium text-foreground' : 'text-muted-foreground'}`}
        >
          <FileText className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{name}</span>
        </Link>
      </div>
      {item.hasChildren && (
        <SidebarPageBranch {...tree} id={id} parentId={item.id} active={active && open} revision={revision} depth={depth + 1} />
      )}
    </li>
  )
}
