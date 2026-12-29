import { Button } from '@tachyon-sdk/native-ui'
import { ChevronRight, FilePlus2, FileText, Folder, FolderOpen, NotebookText, RefreshCw, Search, X } from 'lucide-react'
import { useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { collator, useI18n } from '../i18n'

interface Entry {
  name: string
  path: string
  children?: Map<string, Entry>
}

interface Row {
  entry: Entry
  level: number
  position: number
  siblings: number
  expanded?: boolean
}

// In a docked tree many notes can have the same long date prefix.
// Give the subject priority while keeping the exact filename in the
// full-width list and the path on the row and in the document toolbar.
function FileName({ name }: { name: string }) {
  const dated = /^(\d{4}-\d{2}-\d{2})[-_ ](.+)\.(ipynb|md)$/i.exec(name)
  if (!dated) return <span dir="auto" className="truncate">{name}</span>
  return (
    <>
      <span dir="auto" className="hidden truncate @min-[20rem]/files:inline">{name}</span>
      <span dir="auto" className="min-w-0 flex-1 truncate @min-[20rem]/files:hidden">{dated[2]}</span>
      <span className="hidden shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground @min-[16rem]/files:inline @min-[20rem]/files:hidden">{dated[1]}</span>
    </>
  )
}

// Keep path identity separate from the display name. Only build folders
// from the documents the caller is allowed to list.
function fileTree(paths: string[], query: string) {
  const root = new Map<string, Entry>()
  const filter = query.trim().toLowerCase()
  for (const path of paths) {
    if (filter && !path.toLowerCase().includes(filter)) continue
    const parts = path.split('/')
    let parent = root
    let prefix = ''
    for (const name of parts.slice(0, -1)) {
      prefix = prefix ? `${prefix}/${name}` : name
      const children = parent.get(name)?.children ?? new Map<string, Entry>()
      parent.set(name, { name, path: prefix, children })
      parent = children
    }
    const name = parts.at(-1)!
    parent.set(name, { name, path })
  }
  return root
}

function visibleRows(root: Map<string, Entry>, compare: Intl.Collator['compare'], expanded: (path: string, level: number) => boolean) {
  const rows: Row[] = []
  function visit(parent: Map<string, Entry>, level: number) {
    const entries = [...parent.values()].sort((a, b) =>
      Number(!!b.children) - Number(!!a.children) || compare(a.name, b.name))
    entries.forEach((entry, index) => {
      const open = entry.children && expanded(entry.path, level)
      rows.push({ entry, level, position: index + 1, siblings: entries.length, expanded: open })
      if (open && entry.children) visit(entry.children, level + 1)
    })
  }
  visit(root, 1)
  return rows
}

export function RepositoryFileTree({ paths, selected, loading, opening, editing, anonymous, onReload, onCreate, onOpen }: {
  paths: string[]
  selected?: string
  loading: boolean
  opening: boolean
  editing: boolean
  anonymous?: boolean
  onReload: () => void
  onCreate?: () => void
  onOpen: (path: string) => void
}) {
  const { locale, t, formatCount } = useI18n()
  const [query, setQuery] = useState('')
  const [folders, setFolders] = useState(new Map<string, boolean>())
  const [matches, setMatches] = useState(new Map<string, boolean>())
  const [focused, setFocused] = useState<string>()
  const search = useRef<HTMLInputElement>(null)
  const tree = useRef<HTMLDivElement>(null)
  const label = t(anonymous ? 'repoBackend.files' : 'repoBackend.documents')
  const filtering = !!query.trim()
  const root = useMemo(() => fileTree(paths, query), [paths, query])
  const rows = useMemo(() => visibleRows(root, collator(locale).compare, (path, level) =>
    filtering ? matches.get(path) ?? true
      : folders.get(path) ?? (level === 1 || !!selected?.startsWith(path + '/'))
  ), [root, locale, filtering, matches, folders, selected])

  const locked = loading || editing
  const tabStop = rows.find(({ entry }) => entry.path === focused && (!locked || entry.children))
    ?? (locked ? rows.find(({ entry }) => entry.children) : rows.find(({ entry }) => entry.path === selected) ?? rows[0])

  function setFilter(value: string) {
    setQuery(value)
    setMatches(new Map())
  }

  // Following a link may select a file the current search or a collapsed
  // folder hides. Only reveal on a new selection, never while typing.
  const visible = rows.some(row => row.entry.path === selected)
  const reveal = useEffectEvent((path: string) => {
    if (visible) return
    setFilter('')
    setFolders(current => {
      const next = new Map(current)
      for (let index = path.indexOf('/'); index >= 0; index = path.indexOf('/', index + 1)) {
        next.set(path.slice(0, index), true)
      }
      return next
    })
  })
  useEffect(() => {
    if (selected) reveal(selected)
  }, [selected])
  useEffect(() => {
    tree.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, paths, visible])

  function toggle(row: Row) {
    const update = filtering ? setMatches : setFolders
    update((current) => new Map(current).set(row.entry.path, !row.expanded))
  }

  function focus(index: number, step?: 1 | -1) {
    // Files are disabled while editing. Keep the other folders reachable.
    const buttons = tree.current?.children as HTMLCollectionOf<HTMLButtonElement> | undefined
    let button = buttons?.[index]
    while (button?.disabled && step) {
      index += step
      button = buttons?.[index]
    }
    button?.focus()
  }

  function navigate(event: KeyboardEvent, index: number, row: Row) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    switch (event.key) {
      case 'Home': focus(0); break
      case 'End': focus(rows.length - 1, -1); break
      case 'ArrowDown': focus(index + 1, 1); break
      case 'ArrowUp':
        if (index === 0) search.current?.focus()
        else focus(index - 1, -1)
        break
      case 'ArrowRight':
        if (row.expanded) focus(index + 1)
        else if (row.entry.children) toggle(row)
        break
      case 'ArrowLeft':
        if (row.expanded) toggle(row)
        else if (row.level > 1) {
          const parent = row.entry.path.slice(0, row.entry.path.lastIndexOf('/'))
          focus(rows.findIndex(({ entry }) => entry.path === parent))
        }
        break
      default: return
    }
    event.preventDefault()
  }

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border px-2 pointer-coarse:h-12">
        <h2 className="flex min-w-0 flex-1 items-baseline gap-2 pl-1 text-[13px] font-semibold">
          <span className="truncate">{label}</span>
          {paths.length > 0 && <span className="text-xs font-normal tabular-nums text-muted-foreground">{formatCount(paths.length)}</span>}
        </h2>
        {!anonymous && <Button type="button" size="icon" variant="ghost" className="pointer-coarse:size-11"
          title={t('repoBackend.newFile')} aria-label={t('repoBackend.newFile')} disabled={locked || opening || !onCreate}
          onClick={() => { setFilter(''); setFolders(new Map()); onCreate?.() }}>
          <FilePlus2 aria-hidden="true" />
        </Button>}
        <Button type="button" size="icon" variant="ghost" className="pointer-coarse:size-11"
          title={t('repoBackend.reload')} aria-label={t('repoBackend.reload')} disabled={locked || opening} onClick={onReload}>
          <RefreshCw className={loading ? 'motion-safe:animate-spin' : ''} aria-hidden="true" />
        </Button>
      </div>
      {paths.length > 0 && (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-muted-foreground focus-within:border-primary focus-within:text-primary pointer-coarse:h-11">
          <Search className="size-3.5 shrink-0" aria-hidden="true" />
          <input ref={search} type="text" aria-label={t('local.searchFiles')} placeholder={t('local.searchFiles')}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground pointer-coarse:text-base"
            value={query} onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Escape') setFilter('')
              if (event.key === 'ArrowDown') { event.preventDefault(); focus(0) }
              if (event.key === 'Enter' && filtering && !locked) {
                const first = rows.find(({ entry }) => !entry.children)
                if (first) onOpen(first.entry.path)
              }
            }} />
          {query && <Button type="button" variant="ghost" size="icon" className="-mr-2 pointer-coarse:size-11"
            aria-label={t('repoSettings.clearSearch')} onClick={() => { setFilter(''); search.current?.focus() }}>
            <X aria-hidden="true" />
          </Button>}
        </div>
      )}
      {loading && <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{t('common.loading')}</p>}
      {paths.length > 0 && !rows.length && <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{t('local.noFilesFound')}</p>}
      {rows.length > 0 && (
        <div ref={tree} role="tree" aria-label={label} className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          {rows.map((row, index) => {
            const { entry, level, expanded } = row
            const { path, name, children } = entry
            const depth = Math.min(level - 1, 7)
            const notebook = !children && /\.ipynb$/i.test(name)
            const Icon = children ? expanded ? FolderOpen : Folder : notebook ? NotebookText : FileText
            return (
              <button key={path} type="button" role="treeitem" aria-level={level} aria-setsize={row.siblings} aria-posinset={row.position}
                aria-expanded={expanded} aria-selected={children ? undefined : selected === path}
                aria-label={children ? name : path} title={path} disabled={locked && !children}
                tabIndex={row === tabStop ? 0 : -1} onFocus={() => setFocused(path)}
                onKeyDown={(event) => navigate(event, index, row)}
                onClick={() => children ? toggle(row) : onOpen(path)}
                style={{ paddingInlineStart: 8 + depth * 14 + (children ? 0 : 18) }}
                className="relative flex h-[30px] w-full items-center gap-1.5 pr-2 text-left text-[13px] text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-60 aria-selected:bg-selected aria-selected:font-medium aria-selected:text-primary dark:aria-selected:text-foreground pointer-coarse:h-11">
                {depth > 0 && <span aria-hidden="true" className="absolute inset-y-0 w-px bg-border" style={{ insetInlineStart: 15 + (depth - 1) * 14 }} />}
                {children && <ChevronRight aria-hidden="true" className={`-mr-0.5 size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform ${expanded ? 'rotate-90' : ''}`} />}
                <Icon aria-hidden="true" className={`size-4 shrink-0 ${notebook ? 'text-primary' : 'text-muted-foreground'}`} />
                {children ? <span dir="auto" className="truncate font-medium">{name}</span> : <FileName name={name} />}
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}
