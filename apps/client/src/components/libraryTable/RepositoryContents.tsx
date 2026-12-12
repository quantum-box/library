import { FileText, Folder, FolderOpen, Plus, RefreshCw } from 'lucide-react'
import { Fragment, type ReactNode, type RefObject } from 'react'
import type { Row } from '@tanstack/react-table'
import { useI18n } from '../../i18n'
import type { LibraryProperty } from '../../lib/recordsApi'
import type { BranchMap, LibraryTableRow } from '../../lib/libraryTable/useLibraryTableTree'
import { getLibraryDataPropertyValue, propertyCellText } from '../../lib/libraryTable/libraryPropertyFormat'

export function RepositoryContents({
  rows, body, open, branches, saving, renderBranch, onSelect, onAdd, isBusy, scrollRef, searching,
}: {
  rows: Row<LibraryTableRow>[]
  body: LibraryProperty | null
  open: Set<string>
  branches: BranchMap
  saving: ReadonlySet<string>
  renderBranch: (row: LibraryTableRow, mobile?: boolean) => ReactNode
  onSelect: (row: LibraryTableRow) => void
  onAdd?: (row: LibraryTableRow) => void
  isBusy: (row: LibraryTableRow) => boolean
  scrollRef: RefObject<HTMLDivElement | null>
  searching: boolean
}) {
  const { t, formatDate, formatCount } = useI18n()
  return (
    <div ref={scrollRef} data-testid="repository-contents" className="min-h-0 flex-1 overflow-auto px-3 pb-16 pt-2 md:px-7">
      {rows.map((row, index) => {
        const { original: item, depth } = row
        const branch = branches.get(item.id)
        const nextDepth = rows[index + 1]?.depth ?? 0
        const completed = depth > nextDepth ? row.getParentRows().slice(nextDepth).reverse() : []
        const value = body && getLibraryDataPropertyValue(item, body.id)
        const text = body && value ? propertyCellText(body, value)?.text : undefined
        const expanded = !searching && open.has(item.id)
        const Icon = item.hasChildren ? (expanded ? FolderOpen : Folder) : FileText
        const busy = isBusy(item)
        const writing = saving.has(item.id)
        const count = branch && branch.failedPage === undefined && !branch.cached
          ? formatCount(branch.items.length) + (branch.nextPage === undefined ? '' : '+') : null
        return (
          <Fragment key={item.id}>
            <div aria-busy={writing || undefined} className={`group/entry flex items-center gap-1 py-1 ${depth ? 'relative' : 'border-t border-border/70 first:border-0'}`}
              style={{ marginInlineStart: Math.min(5, depth) * 28 }}>
              {depth > 0 && (
                <span aria-hidden className="pointer-events-none absolute inset-y-0 left-4 border-l border-border">
                  {item.hasChildren
                    ? <span className="absolute -left-1 top-1/2 h-6 w-2 -translate-y-1/2 bg-background" />
                    : <span className="absolute top-1/2 w-4 border-t border-border" />}
                </span>
              )}
              {renderBranch(item, true)}
              <button type="button" disabled={busy} onClick={() => onSelect(item)}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-2.5 text-left hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring">
                <Icon className={`${item.hasChildren ? 'size-5 text-foreground' : 'size-4 text-muted-foreground'} shrink-0`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={`truncate ${item.hasChildren && !depth ? 'text-base font-semibold md:text-lg' : 'text-sm font-medium md:text-[15px]'}`}>
                      {item.name}
                    </span>
                    {item.hasChildren && count && !searching && (
                      <span className="rounded-md bg-muted px-1.5 text-xs tabular-nums leading-5 text-muted-foreground">{count}</span>
                    )}
                  </span>
                  {text && (!item.hasChildren || !expanded) && <span className="mt-0.5 block truncate text-xs text-muted-foreground md:text-[13px] md:leading-5">{text}</span>}
                </span>
                {writing && <RefreshCw className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />}
                {item.updatedAt && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatDate(item.updatedAt, { month: 'short', day: 'numeric' })}</span>}
              </button>
              {onAdd && <button type="button" disabled={busy || writing} title={t('editor.childPageTitle')}
                aria-label={t('editor.childPageTitle')} onClick={() => onAdd(item)}
                className="flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:opacity-100 md:opacity-0 md:group-hover/entry:opacity-100">
                <Plus className="size-4" aria-hidden />
              </button>}
            </div>
            {onAdd && completed.map((parent) => (
              <div key={parent.id} className="relative pb-2 pl-10" style={{ marginInlineStart: Math.min(parent.depth + 1, 5) * 28 }}>
                <span aria-hidden className="absolute left-4 top-0 h-4 w-4 border-b border-l border-border" />
                <button type="button" className="flex h-8 items-center gap-2 rounded-md px-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                  disabled={isBusy(parent.original) || saving.has(parent.id)}
                  onClick={() => onAdd(parent.original)}>
                  <Plus className="size-4" aria-hidden />{t('editor.childPageTitle')}
                </button>
              </div>
            ))}
          </Fragment>
        )
      })}
      {!rows.length && <p className="py-12 text-center text-sm text-muted-foreground">{t(searching ? 'public.noSearchMatch' : 'libraryTable.empty')}</p>}
    </div>
  )
}
