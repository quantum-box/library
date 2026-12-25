import type { ReactNode } from 'react'
import { Popover, PopoverTrigger, PopoverContent } from '@tachyon-sdk/native-ui'
import { ViewConditions } from './ViewConditions'
import type { LibraryRelationRecordLoader } from '../../lib/libraryTable/relationRecords'
import { TableSelect } from './TableSelect'
import { ArrowDown, ArrowUp, ListFilter } from 'lucide-react'
import { statusConfig, priorityConfig } from '../../data/mock'
import { recordFilterCount, RECORD_PROPERTIES } from '../../lib/databaseViews/databaseViews'
import { useI18n } from '../../i18n'
import type { DatabaseViewDefinition } from '../../lib/databaseViews/types'
import type { LibraryProperty } from '../../lib/recordsApi'
import type { LibraryTableLayout } from '../../lib/libraryTable/tableLayout'

export function RepositoryFilters({
  view, properties, sortable, sort, onChange, onSort, relationLoader, summarySettings,
}: {
  view: DatabaseViewDefinition
  properties: LibraryProperty[]
  sortable: LibraryProperty[]
  relationLoader: LibraryRelationRecordLoader
  summarySettings?: ReactNode
  sort: LibraryTableLayout['sort']
  onChange: (view: DatabaseViewDefinition) => void
  onSort: (sort: LibraryTableLayout['sort']) => void
}) {
  const { t, formatCount } = useI18n()
  const filters = view.filters.options ?? {}
  const { status, priority, assignee, project, labels } = view.filters
  const legacy = [status && t(statusConfig[status].labelKey), priority && t(priorityConfig[priority].labelKey),
    assignee, project, ...labels].filter(Boolean)
  const count = Object.keys(filters).length + recordFilterCount(view.filters) + (view.filters.conditions?.length ?? 0)
  const savedSort = RECORD_PROPERTIES.find(({ id }) => id === view.sorting?.id)
  const sorted = sort || savedSort
  const fields = properties.filter(({ typ, meta }) => typ === 'Member' || typ === 'Boolean' || (typ === 'Select' && meta?.options?.length))
  function apply(options: Record<string, string>) {
    onChange({ ...view, filters: { ...view.filters, options: Object.keys(options).length ? options : undefined } })
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" data-testid="repository-filter" aria-label={t('databaseHeader.filter')} title={t('databaseHeader.filter')}
          className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs hover:bg-muted ${count || sorted ? 'bg-selected text-foreground' : 'text-muted-foreground'}`}>
          <ListFilter className="size-4" aria-hidden />{count > 0 && formatCount(count)}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[min(80vh,var(--radix-popover-content-available-height))] w-[min(23rem,calc(100vw-1rem))] space-y-3 overflow-auto p-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">{t('databaseHeader.filter')}</p>
          {(count > 0 || sorted) && (
            <button type="button" className="rounded p-1 text-xs text-muted-foreground hover:bg-muted"
              onClick={() => {
                if (count || view.sorting) onChange({ ...view, sorting: null, filters: { labels: [], search: view.filters.search } })
                if (sort) onSort(undefined)
              }}>
              {t('common.reset')}
            </button>
          )}
        </div>
        {legacy.length > 0 && <p className="break-words rounded-md bg-muted p-2 text-xs">{legacy.join(' · ')}</p>}
        <ViewConditions fields={properties} filters={view.filters} loader={relationLoader}
          onChange={(next) => onChange({ ...view, filters: next })} />
        {fields.length > 0 && <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
          {fields.map((field) => (
          <div key={field.id} className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            <span className="truncate">{field.displayName || field.name}</span>
            <TableSelect
              label={field.displayName || field.name}
              value={filters[field.id] ?? ''}
              options={[
                { value: '', label: t('common.all') },
                ...(field.typ === 'Member' ? [{ value: 'unassigned', label: t('detail.unassigned') }] : []),
                ...(field.typ === 'Boolean' ? [{ value: 'true', label: t('common.yes') }, { value: 'false', label: t('common.no') }] : []),
                ...(field.meta?.options ?? []).map((option) => ({
                  value: option.id, label: option.name || option.key || option.id,
                })),
              ]}
              onChange={(value) => {
                const options = { ...filters }
                if (value) options[field.id] = value
                else delete options[field.id]
                apply(options)
              }}
            />
          </div>
          ))}
        </div>}
        <div className="grid gap-1 border-t border-border pt-3 text-xs text-muted-foreground">
          {t('viewSettings.sort')}
          <div className="flex items-center gap-1">
            <TableSelect
              label={t('viewSettings.sort')} value={sort?.id ?? ''} className="flex-1"
              onChange={(id) => onSort(id ? { id, desc: id === 'updatedAt' } : undefined)}
              options={[
                { value: '', label: savedSort ? t(savedSort.labelKey) : t('viewSettings.sortDefault') },
                { value: 'name', label: t('apiKeys.nameLabel') },
                { value: 'updatedAt', label: t('table.column.updated') },
                ...sortable.map((p) => ({ value: `property:${p.id}`, label: p.displayName || p.name })),
              ]}
            />
            {sort && <button type="button" className="rounded-md p-2 hover:bg-muted" onClick={() => onSort({ ...sort, desc: !sort.desc })}
              aria-label={t(sort.desc ? 'libraryTable.sortAscending' : 'libraryTable.sortDescending')}>
              {sort.desc ? <ArrowDown className="size-4" aria-hidden /> : <ArrowUp className="size-4" aria-hidden />}
            </button>}
          </div>
        </div>
        {summarySettings}
      </PopoverContent>
    </Popover>
  )
}
