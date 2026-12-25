import { useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@tachyon-sdk/native-ui'
import { ChevronDown, ChevronUp, Clock3, Columns3, Eye, EyeOff, Pin, RotateCcw, SlidersHorizontal } from 'lucide-react'
import type { LibraryProperty } from '../../lib/recordsApi'
import { retainNewFocus } from '../../lib/ui/retainNewFocus'
import { PropertyTypeIcon } from './propertyTypeIcon'
import { useI18n } from '../../i18n'

/** Each reader can arrange the visible fields independently in each view. */
export function ColumnVisibilityMenu({
  properties,
  hidden,
  onToggle,
  onReset,
  onReorder,
  list,
  shared,
  previewId,
  showUpdatedAt,
  onToggleUpdatedAt,
  pinnedColumns,
  onTogglePin,
}: {
  /** In display order, hidden ones included. */
  properties: LibraryProperty[]
  hidden: string[]
  onToggle: (propertyId: string) => void
  onReset: () => void
  onReorder: (id: string, overId: string) => void
  list: boolean
  shared?: boolean
  previewId?: string
  showUpdatedAt: boolean
  onToggleUpdatedAt: () => void
  pinnedColumns: ReadonlySet<string>
  onTogglePin?: (id: string) => void
}) {
  const { t, formatCount } = useI18n()
  const [open, setOpen] = useState(false)
  const hiddenSet = new Set(hidden)
  const shown = properties.filter((p) => !hiddenSet.has(p.id)).length
  const title = t(list ? 'viewSettings.properties' : 'libraryTable.columns')
  const Icon = list ? SlidersHorizontal : Columns3
  // The page excerpt always sits below the title, regardless of field order.
  const fields = properties.filter((p) => p.id !== previewId)
  const preview = properties.find((p) => p.id === previewId)
  const entries = preview ? [...fields, preview] : fields

  const pinButton = (id: string, label: string) => {
    if (!onTogglePin) return null
    const active = pinnedColumns.has(id)
    return (
      <button
        type="button"
        aria-label={t('libraryTable.pinColumn', { name: label })}
        aria-pressed={active}
        title={t(active ? 'libraryTable.unpinColumn' : 'libraryTable.pinColumn', { name: label })}
        onClick={() => onTogglePin(id)}
        className={`flex size-8 shrink-0 items-center justify-center rounded hover:bg-muted ${active ? 'text-primary' : 'text-subtle-foreground hover:text-foreground'}`}
      >
        <Pin className={`size-3.5 ${active ? 'fill-current' : ''}`} aria-hidden />
      </button>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="library-table-columns-menu"
          className="flex h-8 items-center gap-1.5 rounded-md px-2 text-2xs text-subtle-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
          aria-label={title}
          title={title}
        >
          <Icon className="size-3.5 shrink-0" aria-hidden />
          <span className="hidden @min-[740px]:inline">{title}</span>
          {shown < properties.length && (
            <span className="hidden rounded-full bg-muted px-1.5 py-0.5 text-2xs tabular-nums text-muted-foreground @min-[480px]:inline">
              {formatCount(shown)}/{formatCount(properties.length)}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={title} data-testid="library-table-columns-panel"
        onCloseAutoFocus={retainNewFocus}
        className="max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto p-1 data-[state=closed]:animate-none!">
        <div>
          <p className="px-2 py-1 text-2xs font-semibold uppercase tracking-wide text-subtle-foreground">
            {title}
          </p>
          {onTogglePin && (
            <div className="flex items-center justify-between rounded pl-2 text-xs text-muted-foreground hover:bg-surface-hover">
              {t('apiKeys.nameLabel')}
              {pinButton('name', t('apiKeys.nameLabel'))}
            </div>
          )}
          {!list && properties.length > 0 && shown === 0 && (
            <p className="px-2 pb-1 text-2xs leading-4 text-subtle-foreground">
              {t('libraryTable.allColumnsHidden')}
            </p>
          )}
          <div className="max-h-64 overflow-y-auto">
            {entries.map((property, index) => {
              const isHidden = hiddenSet.has(property.id)
              const label = property.displayName ?? property.name
              return (
                <div key={property.id} className="group/field flex items-center rounded hover:bg-surface-hover focus-within:bg-surface-hover">
                  <button
                    type="button"
                    data-testid={`library-table-column-toggle-${property.id}`}
                    aria-pressed={!isHidden}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2 text-left text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => onToggle(property.id)}
                  >
                    {isHidden ? (
                      <EyeOff className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
                    ) : (
                      <Eye className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    )}
                    <PropertyTypeIcon typ={property.typ} className="size-3.5 shrink-0 opacity-70" />
                    <span className={`min-w-0 flex-1 truncate ${isHidden ? 'opacity-50' : ''}`} title={label}>
                      {label}
                    </span>
                  </button>
                  {property !== preview && fields.length > 1 && (
                    <div className="flex shrink-0 text-muted-foreground pointer-fine:opacity-0 group-focus-within/field:opacity-100 group-hover/field:opacity-100">
                      {([-1, 1] as const).map((step) => {
                        const adjacent = fields[index + step]
                        const Move = step < 0 ? ChevronUp : ChevronDown
                        const action = t(step < 0 ? 'libraryTable.moveUp' : 'libraryTable.moveDown', { name: label })
                        return (
                          <button key={step} type="button" aria-label={action} title={action}
                            disabled={!adjacent} onClick={() => onReorder(property.id, adjacent.id)}
                            className="flex size-8 items-center justify-center rounded hover:bg-muted hover:text-foreground disabled:opacity-30">
                            <Move className="size-3.5" aria-hidden />
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {pinButton(`property:${property.id}`, label)}
                </div>
              )
            })}
            <div className="flex items-center rounded hover:bg-surface-hover focus-within:bg-surface-hover">
              <button
                type="button" data-testid="library-table-toggle-updated" aria-pressed={showUpdatedAt}
                className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2 text-left text-xs text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                onClick={onToggleUpdatedAt}
              >
                {showUpdatedAt
                  ? <Eye className="size-3.5 shrink-0 text-primary" aria-hidden />
                  : <EyeOff className="size-3.5 shrink-0 opacity-60" aria-hidden />}
                <Clock3 className="size-3.5 shrink-0 opacity-70" aria-hidden />
                <span className={showUpdatedAt ? '' : 'opacity-50'}>{t('table.column.updated')}</span>
              </button>
              {pinButton('updatedAt', t('table.column.updated'))}
            </div>
          </div>
          <div className="mt-1 border-t border-border pt-1">
            <button
              type="button"
              data-testid="library-table-reset-layout"
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
              onClick={() => {
                onReset()
                setOpen(false)
              }}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              {t('libraryTable.resetLayout')}
            </button>
            <p className="px-2 pb-1 pt-1.5 text-2xs leading-4 text-subtle-foreground">
              {t(shared ? 'viewTabs.sharedColumns' : list ? 'libraryTable.listPropertiesHint' : 'libraryTable.columnsHint')}
            </p>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
