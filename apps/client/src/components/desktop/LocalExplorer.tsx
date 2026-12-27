import { Button, Input } from '@tachyon-sdk/native-ui'
import { ChevronRight, File, FileCode2, FileImage, FileSpreadsheet, FileText, Folder, FolderOpen, NotebookText, RefreshCw, Search, X } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useI18n, type MessageKey } from '../../i18n'
import {
  listLocalFiles, localWorkspaceError, type LocalFolder, type LocalListing, type LocalRoot, type LocalSelection,
} from '../../lib/desktop/localWorkspace'

interface ExplorerProps {
  folder: LocalFolder
  current?: LocalSelection
  busy: boolean
  onOpen: (path: string, root: LocalRoot) => void
  onRefresh: () => void
  root: LocalRoot
  onRootChange: (root: LocalRoot) => void
}

const batchSize = 150

function parentFolders(last: LocalSelection | null) {
  const paths = new Set<string>()
  if (last?.root === 'files') {
    let path = last.path
    while (path.includes('/')) {
      path = path.slice(0, path.lastIndexOf('/'))
      paths.add(path)
    }
  }
  return paths
}

export function LocalExplorer({ root, onRootChange, onRefresh, ...props }: ExplorerProps) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [version, setVersion] = useState(0)
  const [expanded, setExpanded] = useState(() => parentFolders(props.folder.last))
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLElement>(null)
  const openWhenReady = useRef(false)
  const placeholder = t(root === 'notes' ? 'local.search' : 'local.searchFiles')

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(path)) next.add(path)
      return next
    })
  }

  function clear() {
    openWhenReady.current = false
    setQuery('')
    search.current?.focus()
  }

  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-r border-border bg-surface">
      <div className="grid shrink-0 gap-2.5 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 rounded-md border border-border bg-muted p-0.5">
            {(['files', 'notes'] as const).map((id) => (
              <button key={id} type="button" aria-pressed={root === id}
                onClick={() => { if (root !== id) { onRootChange(id); clear() } }}
                className="flex h-6 min-w-0 flex-1 items-center justify-center rounded px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm">
                <span className="truncate">{t(id === 'files' ? 'local.files' : 'local.notes')}</span>
              </button>
            ))}
          </div>
          <Button variant="ghost" size="icon" className="size-7 text-muted-foreground"
            title={t('repoBackend.reload')} aria-label={t('repoBackend.reload')} disabled={props.busy}
            onClick={() => { setVersion((v) => v + 1); onRefresh() }}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
          <Input ref={search} autoFocus className="h-8.5 px-8 text-sm" aria-label={placeholder} placeholder={placeholder}
            value={query}
            onBlur={() => { openWhenReady.current = false }}
            onChange={(event) => { openWhenReady.current = false; setQuery(event.target.value) }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Escape') clear()
              if (event.key === 'ArrowDown' || (event.key === 'Enter' && query.trim() && !props.busy)) {
                event.preventDefault()
                const first = list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
                if (event.key === 'ArrowDown') first?.focus()
                else if (first) first.click()
                // Enter can arrive before the debounced search has started.
                else openWhenReady.current = true
              }
            }} />
          {query && (
            <Button variant="ghost" size="icon" className="absolute right-1 top-1 size-6 text-muted-foreground"
              aria-label={t('repoSettings.clearSearch')} onClick={clear}>
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <nav ref={list} aria-label={t(root === 'files' ? 'local.files' : 'local.notes')}
        className="min-h-0 flex-1 overflow-y-auto p-1.5"
        onKeyDown={(event) => {
          if (event.key === 'Escape') return clear()
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
          const index = rows.indexOf(event.target as HTMLButtonElement)
          if (index === -1) return
          event.preventDefault()
          if (event.key === 'ArrowUp' && index === 0) search.current?.focus()
          else rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
        }}>
        <Directory key={JSON.stringify([root, query.trim(), version])} {...props} root={root} path="" query={query.trim()}
          onResults={(first) => {
            if (openWhenReady.current && first && !props.busy) props.onOpen(first, root)
            openWhenReady.current = false
          }}
          expanded={expanded} toggle={toggle} depth={0} />
      </nav>
    </aside>
  )
}

function FileIcon({ name }: { name: string }) {
  const Icon = /\.md$/i.test(name) ? FileText
    : /\.ipynb$/i.test(name) ? NotebookText
    : /\.(csv|tsv|xlsx?|parquet)$/i.test(name) ? FileSpreadsheet
    : /\.(png|jpe?g|webp|gif|svg)$/i.test(name) ? FileImage
    : /\.(py|[cm]?[jt]sx?|rs|go|json|toml|ya?ml|css|html|sql|sh|c|cpp|java|rb)$/i.test(name) ? FileCode2 : File
  return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
}

type DirectoryProps = Omit<ExplorerProps, 'onRefresh' | 'onRootChange'> & {
  path: string
  query: string
  onResults: (first?: string) => void
  expanded: Set<string>
  toggle: (path: string) => void
  depth: number
}

function Directory(props: DirectoryProps) {
  const { folder, root, path, query, current, expanded, toggle, depth, busy, onOpen } = props
  const { t } = useI18n()
  const [listing, setListing] = useState<LocalListing>()
  const [error, setError] = useState<MessageKey>()
  const [limit, setLimit] = useState(batchSize)
  const selectedRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    selectedRow.current?.scrollIntoView?.({ block: 'nearest' })
  }, [listing, current?.path, current?.root])
  const reportResults = useEffectEvent((value: LocalListing) => {
    if (query) props.onResults(value.entries[0]?.path)
  })
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      listLocalFiles(folder, root, path, query)
        .then((value) => {
          if (!active) return
          setListing(value)
          reportResults(value)
        })
        .catch((reason) => { if (active) setError(localWorkspaceError(reason)) })
    }, query ? 180 : 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [folder, root, path, query])

  const indent = 8 + Math.min(depth, 7) * 14
  if (error) return <p role="alert" className="px-2 py-3 text-sm text-destructive">{t(error)}</p>
  if (!listing) return <p role="status" className="py-2 text-xs text-muted-foreground" style={{ paddingLeft: indent }}>{t('common.loading')}</p>
  const { entries, limited } = listing
  const flat = root === 'notes' || !!query
  const visible = entries.slice(0, limit)
  // A newly created or restored file can sort beyond the first page.
  // Include its row and parent folders without rendering the whole tree.
  if (!query && current?.root === root && entries.length > limit) {
    const index = entries.findIndex((entry) => entry.directory
      ? !flat && current.path.startsWith(entry.path + '/')
      : entry.path === current.path)
    if (index >= limit) visible.push(entries[index])
  }
  return (
    <>
      {!entries.length && !limited && (
        <p className="py-2 pr-2 text-sm text-muted-foreground" style={{ paddingLeft: indent }}>
          {root === 'notes' ? t(query ? 'local.noResults' : 'local.empty') : t(query ? 'local.noFilesFound' : 'local.emptyFolder')}
        </p>
      )}
      <ul>
        {visible.map((entry) => {
          const name = entry.path.split('/').at(-1)!
          const parent = entry.path.slice(0, -(name.length + 1))
          const open = entry.directory && expanded.has(entry.path)
          const selected = current?.root === root && current.path === entry.path
          return (
            <li key={entry.path}>
              <button ref={selected ? selectedRow : undefined} type="button" title={entry.path} aria-expanded={entry.directory ? open : undefined}
                aria-current={selected ? 'page' : undefined} disabled={busy && !entry.directory}
                onClick={() => entry.directory ? toggle(entry.path) : onOpen(entry.path, root)}
                className="flex min-h-8 w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-sm transition-colors hover:bg-muted disabled:opacity-60 aria-[current=page]:bg-selected aria-[current=page]:text-primary dark:aria-[current=page]:text-foreground"
                style={{ paddingLeft: indent + (flat || entry.directory ? 0 : 18) }}>
                {entry.directory ? (
                  <>
                    <ChevronRight className={`size-3 shrink-0 text-muted-foreground motion-safe:transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
                    {open ? <FolderOpen className="size-4 shrink-0 text-primary" aria-hidden="true" />
                      : <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </>
                ) : <FileIcon name={name} />}
                <span className="min-w-0">
                  <span className="block truncate">{name}</span>
                  {flat && parent && <span className="block truncate text-xs text-muted-foreground">{parent}</span>}
                </span>
              </button>
              {open && <Directory {...props} path={entry.path} depth={depth + 1} />}
            </li>
          )
        })}
      </ul>
      {entries.length > visible.length && (
        <Button variant="ghost" size="sm" className="w-full" onClick={() => setLimit(limit + batchSize)}>
          {t('libraryTable.loadMore')}
        </Button>
      )}
      {limited && <p role="status" className="px-2 py-3 text-xs text-muted-foreground">{t('local.partialResults')}</p>}
    </>
  )
}
