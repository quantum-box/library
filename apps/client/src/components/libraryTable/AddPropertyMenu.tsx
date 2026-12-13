import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { AnchoredPanel } from './AnchoredPanel'
import {
  availablePropertyTypeChoices,
  propertyTypeLabel,
} from '../../lib/repositoryPropertyTypes'
import { newPropertyDraft, tablePropertyTypeChoices, validPropertyKey, validPropertyLabel } from '../../lib/libraryTable/propertyDrafts'
import { useRelationRepositories } from '../../lib/libraryTable/useRelationRepositories'
import type { RepositoryPropertyDraft, RepositoryPropertyType, RepositorySettingsTarget } from '../../lib/repositorySettingsApi'
import { useI18n } from '../../i18n'
import {
  DEFAULT_DATE_PROPERTY_OPTIONS,
  type DatePropertyOptions,
} from '../../lib/propertyDateFormat'
import { DatePropertyOptionsFields } from './DatePropertyOptionsFields'

/**
 * The `+` that ends the header row: a key, a display name, a type, and the column exists.
 *
 * Only load target repositories after the user chooses Relation.
 */
export function AddPropertyMenu({
  target,
  busy,
  error,
  onCreate,
}: {
  target: RepositorySettingsTarget
  busy: boolean
  error: string | null
  onCreate: (draft: RepositoryPropertyDraft) => Promise<boolean>
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [type, setType] = useState<RepositoryPropertyType>('STRING')
  const [relationId, setRelationId] = useState('')
  const repositories = useRelationRepositories(target, open && type === 'RELATION')
  const validTarget = type !== 'RELATION' || repositories.options.some((option) => option.value === relationId)
  const [dateOptions, setDateOptions] = useState<DatePropertyOptions>(
    DEFAULT_DATE_PROPERTY_OPTIONS,
  )
  const triggerRef = useRef<HTMLButtonElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const trimmedName = name.trim()
  const validKey = validPropertyKey(trimmedName)
  const trimmedDisplayName = displayName.trim()
  const validDisplayName = validPropertyLabel(trimmedDisplayName)

  useEffect(() => {
    if (open) nameRef.current?.focus()
  }, [open])

  const submit = async () => {
    if (!validKey || !validDisplayName || !validTarget || busy) return
    const draft = newPropertyDraft(name, type, displayName, dateOptions)
    if (type === 'RELATION') draft.relationDatabaseId = relationId
    const created = await onCreate(draft)
    if (!created) return
    setName('')
    setDisplayName('')
    setType('STRING')
    setRelationId('')
    setDateOptions(DEFAULT_DATE_PROPERTY_OPTIONS)
    setOpen(false)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-testid="library-table-add-column"
        className="flex size-6 items-center justify-center rounded text-subtle-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
        aria-label={t('libraryTable.addColumn')}
        title={t('libraryTable.addColumn')}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </button>

      <AnchoredPanel
        anchorRef={triggerRef}
        open={open}
        onClose={() => setOpen(false)}
        width={256}
        testId="library-table-add-column-panel"
      >
        <div className="p-1">
          <p className="px-1 pb-1.5 text-2xs font-semibold uppercase tracking-wide text-subtle-foreground">
            {t('libraryTable.newColumnTitle')}
          </p>
          <input
            ref={nameRef}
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
          <select
            data-testid="library-table-add-column-type"
            value={type}
            aria-label={t('repoSettings.typeLabel')}
            className="mt-1.5 h-8 w-full rounded-md border border-border-strong bg-background px-2 text-xs font-normal normal-case text-foreground outline-none focus-visible:border-primary"
            onChange={(event) => setType(event.target.value as RepositoryPropertyType)}
          >
            {tablePropertyTypeChoices(availablePropertyTypeChoices(undefined)).map((choice) => (
              <option key={choice.value} value={choice.value}>
                {propertyTypeLabel(choice.value)}
              </option>
            ))}
          </select>

          {type === 'RELATION' && (
            <div className="mt-2 space-y-1 text-xs font-normal normal-case">
              <label className="block text-muted-foreground">
                {t('repoSettings.relationLabel')}
                <select
                  aria-label={t('repoSettings.relationLabel')}
                  className="mt-1 h-8 w-full rounded-md border border-border-strong bg-background px-2 text-foreground focus-visible:border-primary"
                  disabled={busy || !repositories.options.length}
                  value={validTarget ? relationId : ''}
                  onChange={(event) => setRelationId(event.target.value)}
                >
                  <option value="" disabled>
                    {repositories.loading ? t('common.loading') : repositories.options.length
                      ? t('repoSettings.relationPlaceholder') : t('repoSettings.relationUnavailable')}
                  </option>
                  {repositories.options.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              {repositories.failed && (
                <div role="alert" className="text-destructive">
                  {t('repoSettings.relationLoadFailed')}{' '}
                  <button type="button" onClick={repositories.retry} className="underline">{t('common.retry')}</button>
                </div>
              )}
            </div>
          )}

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
              disabled={busy || !validKey || !validDisplayName || !validTarget}
              onClick={() => void submit()}
            >
              {busy ? t('common.creating') : t('common.create')}
            </button>
          </div>
        </div>
      </AnchoredPanel>
    </>
  )
}
