import { Popover, PopoverTrigger, PopoverContent } from '@tachyon-sdk/native-ui'
import { ArrowDown, ArrowUp, ListFilter } from 'lucide-react'
import { statusConfig, priorityConfig } from '../../data/mock'
import { recordFilterCount, RECORD_PROPERTIES } from '../../lib/databaseViews/databaseViews'
import { useI18n } from '../../i18n'
import type { DatabaseViewDefinition } from '../../lib/databaseViews/types'
import type { LibraryProperty } from '../../lib/recordsApi'
import type { LibraryTableLayout } from '../../lib/libraryTable/tableLayout'

export function RepositoryFilters({
  view, properties, sortable, sort, onChange, onSort,
}: {
  view: DatabaseViewDefinition
  properties: LibraryProperty[]
  sortable: LibraryProperty[]
  sort: LibraryTableLayout['sort']
  onChange: (view: DatabaseViewDefinition) => void
  onSort: (sort: LibraryTableLayout['sort']) => void
}) {
  const { t, formatCount } = useI18n()
  const filters = view.filters.options ?? {}
  const { status, priority, assignee, project, labels } = view.filters
  const legacy = [status && t(statusConfig[status].labelKey), priority && t(priorityConfig[priority].labelKey),
    assignee, project, ...labels].filter(Boolean)
  const count = Object.keys(filters).length + recordFilterCount(view.filters)
  const savedSort = RECORD_PROPERTIES.find(({ id }) => id === view.sorting?.id)
  const sorted = sort || savedSort
  const fields = properties.filter((property) => property.typ === 'Select' && property.meta?.options?.length)
  const select = 'min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground'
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
      <PopoverContent align="end" className="max-h-[70vh] w-72 space-y-3 overflow-auto p-3">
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
        {fields.map((field) => (
          <label key={field.id} className="grid gap-1 text-xs text-muted-foreground">
            {field.displayName || field.name}
            <select value={filters[field.id] ?? ''} className={select}
              onChange={(event) => {
                const options = { ...filters }
                if (event.currentTarget.value) options[field.id] = event.currentTarget.value
                else delete options[field.id]
                apply(options)
              }}>
              <option value="">{t('common.all')}</option>
              {field.meta?.options?.map((option) =>
                <option key={option.id} value={option.id}>{option.name || option.key || option.id}</option>)}
            </select>
          </label>
        ))}
        <div className="grid gap-1 text-xs text-muted-foreground">
          {t('viewSettings.sort')}
          <div className="flex items-center gap-1">
            <select aria-label={t('viewSettings.sort')} className={select} value={sort?.id ?? ''}
              onChange={(event) => {
                const id = event.currentTarget.value
                onSort(id ? { id, desc: id === 'updatedAt' } : undefined)
              }}>
              <option value="">{savedSort ? t(savedSort.labelKey) : t('viewSettings.sortDefault')}</option>
              <option value="name">{t('apiKeys.nameLabel')}</option>
              <option value="updatedAt">{t('table.column.updated')}</option>
              {sortable.map((p) => <option key={p.id} value={`property:${p.id}`}>{p.displayName || p.name}</option>)}
            </select>
            {sort && <button type="button" className="rounded-md p-2 hover:bg-muted" onClick={() => onSort({ ...sort, desc: !sort.desc })}
              aria-label={t(sort.desc ? 'libraryTable.sortAscending' : 'libraryTable.sortDescending')}>
              {sort.desc ? <ArrowDown className="size-4" aria-hidden /> : <ArrowUp className="size-4" aria-hidden />}
            </button>}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
