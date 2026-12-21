import { CalendarDays, Clock3, FileText, Folder, FolderOpen, Plus, RefreshCw } from 'lucide-react'
import { Fragment, type ReactNode, type RefObject } from 'react'
import type { Row } from '@tanstack/react-table'
import { useI18n } from '../../i18n'
import type { LibraryProperty } from '../../lib/recordsApi'
import type { BranchMap, LibraryTableRow } from '../../lib/libraryTable/useLibraryTableTree'
import { getLibraryDataPropertyValue, propertyCellText } from '../../lib/libraryTable/libraryPropertyFormat'

// A consistent measure per field lines up values across rows. In narrow
// panes the values flow onto the next line and use their natural widths.
function fieldWidth(property: LibraryProperty) {
  if (property.typ === 'Id') return '@min-[680px]/contents:w-16 @min-[1050px]/contents:w-20'
  if (property.typ === 'Date') return property.meta?.includeTime ? '@min-[680px]/contents:w-48' : '@min-[680px]/contents:w-32'
  if (property.typ === 'Member' || property.typ === 'Select' || property.typ === 'MultiSelect') return '@min-[680px]/contents:w-24 @min-[1050px]/contents:w-28'
  return '@min-[680px]/contents:w-20 @min-[1050px]/contents:w-24'
}

export function RepositoryContents({
  rows, body, properties, open, branches, saving, renderBranch, renderProperty, renderSideButton, renderSummary, renderCheckbox,
  onSelect, onAdd, isBusy, scrollRef, searching, selectedId, quickRow, showUpdatedAt,
}: {
  rows: Row<LibraryTableRow>[]
  body: LibraryProperty | null
  properties: LibraryProperty[]
  renderProperty: (item: LibraryTableRow, property: LibraryProperty) => ReactNode
  renderSideButton: (item: LibraryTableRow) => ReactNode
  renderSummary?: (item: LibraryTableRow) => ReactNode
  renderCheckbox?: (item: LibraryTableRow) => ReactNode
  selectedId?: string
  showUpdatedAt: boolean
  quickRow?: ReactNode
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
  const hasBranches = !searching && rows.some((row) => row.original.hasChildren)
  const preview = body && properties.includes(body) ? body : null
  const metadata = properties.filter((p) => p.id !== body?.id)
  // An identifier in first position can share the title line on a phone.
  const identifier = metadata[0]?.typ === 'Id' ? metadata[0] : undefined
  const fields = identifier ? metadata.slice(1) : metadata
  return (
    <div ref={scrollRef} data-testid="repository-contents" className="@container/contents min-h-0 flex-1 overflow-auto px-2 pb-16 pt-1 md:px-4">
      {rows.map((row, index) => {
        const { original: item, depth } = row
        const branch = branches.get(item.id)
        const nextDepth = rows[index + 1]?.depth ?? 0
        const completed = depth > nextDepth ? row.getParentRows().slice(nextDepth).reverse() : []
        const value = preview && getLibraryDataPropertyValue(item, preview.id)
        const text = preview && value ? propertyCellText(preview, value)?.text : undefined
        const expanded = !searching && open.has(item.id)
        const Icon = item.hasChildren ? (expanded ? FolderOpen : Folder) : FileText
        const busy = isBusy(item)
        const writing = saving.has(item.id)
        const selected = item.id === selectedId
        const updated = showUpdatedAt && item.updatedAt && (
          <time dateTime={item.updatedAt} title={t('table.column.updated')}
            className="flex shrink-0 items-center justify-end gap-1.5 whitespace-nowrap text-xs tabular-nums text-subtle-foreground @min-[680px]/contents:min-w-20">
            <Clock3 className="size-3.5" aria-hidden />
            <span className="sr-only">{t('table.column.updated')} </span>
            {formatDate(item.updatedAt, { month: 'short', day: 'numeric' })}
          </time>
        )
        const count = branch && branch.failedPage === undefined && !branch.cached
          ? formatCount(branch.items.length) + (branch.nextPage === undefined ? '' : '+') : null
        return (
          <Fragment key={item.id}>
            <div
              data-testid={`repository-list-row-${item.id}`}
              aria-current={selected || undefined}
              aria-busy={writing || undefined}
              className={`group/entry relative flex items-center gap-2 border-b border-border/65 px-2 py-1.5
                ${selected ? 'bg-selected' : 'hover:bg-surface-hover focus-within:bg-surface-hover'}`}
              style={{ marginInlineStart: `calc(${Math.min(5, depth)} * clamp(12px, 3cqw, 28px))` }}
            >
              {depth > 0 && (
                <span aria-hidden className="pointer-events-none absolute inset-y-0 left-6 border-l border-border">
                  {item.hasChildren
                    ? <span className="absolute -left-1 top-1/2 h-6 w-2 -translate-y-1/2 bg-background" />
                    : <span className="absolute top-1/2 w-4 border-t border-border" />}
                </span>
              )}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-0.5">
                <div className={`flex min-w-0 flex-1 items-center gap-1 @max-[680px]/contents:basis-full
                  ${identifier ? 'basis-72' : 'basis-56'} ${onAdd && fields.length ? '@max-[680px]/contents:pr-9' : ''}`}>
                  {renderCheckbox?.(item)}
                  {hasBranches && renderBranch(item, true)}
                  <button type="button" disabled={busy} onClick={() => onSelect(item)}
                    className="flex min-h-8 min-w-0 flex-1 items-center gap-2.5 rounded py-1 text-left focus-visible:ring-2 focus-visible:ring-ring">
                    <Icon className={`size-4 shrink-0 ${item.hasChildren ? 'text-foreground' : 'text-muted-foreground'}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={`line-clamp-2 wrap-anywhere text-sm @min-[680px]/contents:block @min-[680px]/contents:truncate ${item.hasChildren ? 'font-semibold' : 'font-medium'}`} title={item.name}>
                          {item.name}
                        </span>
                        {item.hasChildren && count && !searching && (
                          <span className="shrink-0 rounded bg-muted px-1.5 text-xs tabular-nums leading-5 text-muted-foreground">{count}</span>
                        )}
                      </span>
                      {text && !expanded && <span className="mt-0.5 block truncate text-xs leading-4 text-muted-foreground">{text}</span>}
                    </span>
                    {writing && <RefreshCw className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />}
                  </button>
                  {renderSummary?.(item)}
                  {renderSideButton(item)}
                  {identifier && (
                    <dl className={`ml-2 mr-2 min-w-0 max-w-20 shrink-0 @min-[680px]/contents:mr-0 ${fieldWidth(identifier)}`}>
                      <dt className="sr-only">{identifier.displayName ?? identifier.name}</dt>
                      <dd className="min-w-0">{renderProperty(item, identifier)}</dd>
                    </dl>
                  )}
                </div>
                {fields.length > 0 && (
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-0.5 px-2 @max-[680px]/contents:basis-full @min-[1050px]/contents:gap-x-5">
                    {fields.map((property) => {
                      const label = property.displayName || property.name
                      return (
                        <dl key={property.id} title={label}
                          className={`flex min-w-0 max-w-full items-center gap-1.5 text-xs @max-[680px]/contents:max-w-48 ${fieldWidth(property)}`}>
                          <dt className={property.typ === 'Boolean' ? 'order-last truncate text-muted-foreground' : 'sr-only'}>{label}</dt>
                          <dd className="flex min-w-0 flex-1 items-center gap-1.5">
                            {property.typ === 'Date' && <CalendarDays className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                            <div className="min-w-0 flex-1">{renderProperty(item, property)}</div>
                          </dd>
                        </dl>
                      )
                    })}
                    {updated}
                  </div>
                )}
              </div>
              {!fields.length && updated}
              {onAdd && <button type="button" disabled={busy || writing} title={t('editor.childPageTitle')}
                aria-label={t('editor.childPageTitle')} onClick={() => onAdd(item)}
                className={`flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:opacity-100 pointer-fine:opacity-0 group-hover/entry:opacity-100
                  ${fields.length ? '@max-[680px]/contents:absolute @max-[680px]/contents:right-1 @max-[680px]/contents:top-1.5' : ''}`}>
                <Plus className="size-4" aria-hidden />
              </button>}
            </div>
            {onAdd && completed.map((parent) => (
              <div key={parent.id} className="relative pb-2 pl-10" style={{ marginInlineStart: `calc(${Math.min(parent.depth + 1, 5)} * clamp(12px, 3cqw, 28px))` }}>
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
      {quickRow}
      {!rows.length && <p className="py-12 text-center text-sm text-muted-foreground">{t(searching ? 'public.noSearchMatch' : 'libraryTable.empty')}</p>}
    </div>
  )
}
