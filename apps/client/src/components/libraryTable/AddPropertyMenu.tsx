import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@tachyon-sdk/native-ui'
import { TableSelect } from './TableSelect'
import {
  availablePropertyTypeChoices,
  propertyTypeLabel,
} from '../../lib/repositoryPropertyTypes'
import { tablePropertyTypeChoices, validPropertyKey, validPropertyLabel } from '../../lib/libraryTable/propertyDrafts'
import type { RepositoryPropertyType } from '../../lib/repositorySettingsApi'
import { useI18n } from '../../i18n'
import {
  DEFAULT_DATE_PROPERTY_OPTIONS,
  type DatePropertyOptions,
} from '../../lib/propertyDateFormat'
import { DatePropertyOptionsFields } from './DatePropertyOptionsFields'

/**
 * The `+` that ends the header row: a key, a display name, a type, and the column exists.
 *
 * Anything richer -- Select options, a Relation target -- is left to the
 * repository's Properties screen; this is the two-field version that keeps a
 * column one gesture away while reading the table.
 */
export function AddPropertyMenu({
  busy,
  error,
  onCreate,
}: {
  busy: boolean
  error: string | null
  onCreate: (
    name: string,
    displayName: string,
    type: RepositoryPropertyType,
    dateOptions?: DatePropertyOptions,
  ) => Promise<boolean>
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [type, setType] = useState<RepositoryPropertyType>('STRING')
  const [dateOptions, setDateOptions] = useState<DatePropertyOptions>(
    DEFAULT_DATE_PROPERTY_OPTIONS,
  )
  const trimmedName = name.trim()
  const validKey = validPropertyKey(trimmedName)
  const trimmedDisplayName = displayName.trim()
  const validDisplayName = validPropertyLabel(trimmedDisplayName)

  const submit = async () => {
    if (!validKey || !validDisplayName || busy) return
    const created = await onCreate(
      name,
      displayName,
      type,
      type === 'DATE' ? dateOptions : undefined,
    )
    if (!created) return
    setName('')
    setDisplayName('')
    setType('STRING')
    setDateOptions(DEFAULT_DATE_PROPERTY_OPTIONS)
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="library-table-add-column"
          className="flex size-6 items-center justify-center rounded text-subtle-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
          aria-label={t('libraryTable.addColumn')}
          title={t('libraryTable.addColumn')}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} data-testid="library-table-add-column-panel"
        aria-label={t('libraryTable.addColumn')} className="max-h-[var(--radix-popover-content-available-height)] w-64 overflow-y-auto p-1">
        <div className="p-1">
          <p className="px-1 pb-1.5 text-2xs font-semibold uppercase tracking-wide text-subtle-foreground">
            {t('libraryTable.newColumnTitle')}
          </p>
          <input
            data-testid="library-table-add-column-name"
            value={name}
            aria-label={t('repoSettings.propertyKey')}
            aria-invalid={Boolean(trimmedName) && !validKey}
            placeholder={t('repoSettings.propertyKey')}
            className="h-8 w-full rounded-md border border-border-strong bg-background px-2 text-xs font-normal normal-case text-foreground outline-none focus-visible:border-primary"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit()
            }}
          />
          <p className={`px-1 pt-1 text-2xs ${trimmedName && !validKey ? 'text-destructive' : 'text-muted-foreground'}`}>
            {trimmedName && !validKey
              ? t('repoSettings.propertyKeyInvalid')
              : t('repoSettings.propertyKeyHint')}
          </p>
          <input
            data-testid="library-table-add-column-display-name"
            value={displayName}
            aria-label={t('repoSettings.propertyDisplayName')}
            aria-invalid={Boolean(trimmedDisplayName) && !validDisplayName}
            placeholder={t('repoSettings.propertyDisplayName')}
            className="mt-1.5 h-8 w-full rounded-md border border-border-strong bg-background px-2 text-xs font-normal normal-case text-foreground outline-none focus-visible:border-primary"
            onChange={(event) => setDisplayName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit()
            }}
          />
          {trimmedDisplayName && !validDisplayName ? (
            <p className="px-1 pt-1 text-2xs text-destructive" role="alert">
              {t('repoSettings.propertyDisplayNameInvalid')}
            </p>
          ) : null}
          <TableSelect<RepositoryPropertyType>
            testId="library-table-add-column-type"
            value={type}
            label={t('repoSettings.typeLabel')}
            className="mt-1.5 text-xs"
            onChange={setType}
            options={tablePropertyTypeChoices(availablePropertyTypeChoices(undefined)).map(({ value }) => ({
              value, label: propertyTypeLabel(value),
            }))}
          />
          {type === 'DATE' ? (
            <div className="mt-2">
              <DatePropertyOptionsFields
                options={dateOptions}
                disabled={busy}
                onChange={setDateOptions}
              />
            </div>
          ) : null}

          {error && (
            <p className="mt-1.5 text-2xs font-normal normal-case leading-4 text-destructive" role="alert">
              {error}
            </p>
          )}

          <div className="mt-2 flex justify-end gap-1">
            <button
              type="button"
              className="rounded px-2 py-1 text-2xs font-normal normal-case text-muted-foreground hover:text-foreground"
              onClick={() => setOpen(false)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="library-table-add-column-submit"
              className="rounded bg-primary px-2 py-1 text-2xs font-medium normal-case text-primary-foreground disabled:opacity-50"
              disabled={busy || !validKey || !validDisplayName}
              onClick={() => void submit()}
            >
              {busy ? t('common.creating') : t('common.create')}
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
