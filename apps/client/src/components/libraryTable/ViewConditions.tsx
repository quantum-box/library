import { useEffect, useState } from 'react'
import { Button, Input } from '@tachyon-sdk/native-ui'
import { Plus, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { isPeriod, operatorsFor, supportsListing, takesValues } from '../../lib/databaseViews/conditions'
import type { DatabaseViewFilters, ViewCondition } from '../../lib/databaseViews/types'
import type { LibraryRelationRecordLoader } from '../../lib/libraryTable/relationRecords'
import type { LibraryProperty } from '../../lib/recordsApi'
import { LibraryRelationEditor } from './LibraryRelationEditor'
import { TableSelect } from './TableSelect'

const label = (field: LibraryProperty) => field.displayName || field.name
const choice = (field: LibraryProperty) => ({ value: field.id, label: label(field) })

function useDateFields(loader: LibraryRelationRecordLoader, db?: string) {
  const [result, setResult] = useState<{ db: string, dates: LibraryProperty[], error?: boolean }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!db || !loader.loadProperties) return
    let cancelled = false
    void loader.loadProperties(db).then((fields) => {
      if (!cancelled) setResult({ db, dates: fields.filter(({ typ }) => typ === 'Date') })
    }).catch(() => {
      if (!cancelled) setResult({ db, dates: [], error: true })
    })
    return () => { cancelled = true }
  }, [db, loader, attempt])
  return {
    dates: result?.db === db ? result?.dates : undefined,
    error: result?.db === db && result?.error,
    retry: () => { setResult(undefined); retry((n) => n + 1) },
  }
}

function Choices({ field, values, change }: {
  field: LibraryProperty, values: string[], change: (ids: string[]) => void
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const options = field.typ === 'Boolean'
    ? [{ id: 'true', name: t('common.yes') }, { id: 'false', name: t('common.no') }]
    : field.meta?.options ?? []
  return (
    <fieldset className="min-w-0 space-y-1">
      <legend className="sr-only">{t('viewRule.value')}</legend>
      {options.length > 8 && <Input className="h-8 text-xs" type="search" value={query}
        placeholder={t('common.search')} aria-label={t('common.search')} onChange={(e) => setQuery(e.target.value)} />}
      <div className="max-h-36 overflow-y-auto">
        {!options.length && <p className="p-1 text-xs text-muted-foreground">{field.meta?.memberDirectory === 'loading'
          ? t('common.loading') : t('viewRule.missing')}</p>}
        {options.filter(({ name }) => !query || name?.toLowerCase().includes(query.trim().toLowerCase())).map(({ id, name }) => (
          <label key={id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted">
            <input type="checkbox" checked={values.includes(id)} disabled={values.length >= 64 && !values.includes(id)}
              onChange={(e) => change(e.target.checked ? [...values, id] : values.filter((value) => value !== id))} />
            <span className="truncate">{name || id}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function RuleEditor({ fields, initial, loader, onSave, onCancel, periodsAllowed, fixedField }: {
  fields: LibraryProperty[]
  initial?: ViewCondition
  loader: LibraryRelationRecordLoader
  onSave: (condition: ViewCondition) => void
  onCancel: () => void
  periodsAllowed: boolean
  /** The property is already chosen, by the column it was opened from. */
  fixedField?: boolean
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState<ViewCondition | undefined>(initial)
  const field = fields.find((f) => f.id === draft?.propertyId)
  const db = field?.meta?.databaseId
  const period = draft && isPeriod(draft.op)
  const { dates, error, retry } = useDateFields(loader, period ? db : undefined)
  const start = draft?.startId ?? dates?.find((p) => /start|from|開始/i.test(p.name))?.id
  const end = draft?.endId ?? dates?.find((p) => /end|until|終了/i.test(p.name))?.id
  const values = draft?.values ?? []
  const ready = field && draft && (period
    ? dates?.some((p) => p.id === start) && dates.some((p) => p.id === end)
    : !takesValues(draft.op) || (values.length > 0 && values.length <= 64))
  return (
    <div className="grid gap-2 rounded-lg border border-border p-2">
      {!fixedField && <TableSelect label={t('repoSettings.property')} value={field?.id ?? ''}
        options={[{ value: '', label: t('repoSettings.property') }, ...fields.map(choice)]}
        onChange={(id) => {
          const next = fields.find((p) => p.id === id)
          setDraft(next ? { propertyId: id, op: operatorsFor(next)[0] } : undefined)
        }} />}
      {field && draft && <>
        <TableSelect label={t('viewRule.operator')} value={draft.op}
          options={operatorsFor(field).filter((op) => !isPeriod(op) || (periodsAllowed && db))
            .map((op) => ({ value: op, label: t(`viewRule.${op}`) }))}
          onChange={(op) => setDraft({ propertyId: field.id, op, ...(takesValues(op) ? { values } : {}) })} />
        {period && (error ? <Button size="sm" variant="ghost" onClick={retry}>{t('common.retry')}</Button>
          : !dates ? <span role="status">{t('common.loading')}</span>
            : !dates.length ? <p className="text-xs text-muted-foreground">{t('viewRule.needDates')}</p>
              : <div className="grid grid-cols-2 gap-2">
                {(['start', 'end'] as const).map((side) => (
                  <div key={side} className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                    {t(`viewRule.${side}`)}
                    <TableSelect label={t(`viewRule.${side}`)} value={(side === 'start' ? start : end) ?? ''}
                      options={[{ value: '', label: t('viewRule.value') }, ...dates.map(choice)]}
                      onChange={(id) => setDraft({ ...draft, [`${side}Id`]: id })} />
                  </div>
                ))}
              </div>)}
        {takesValues(draft.op) && (field.typ === 'Relation' && db
          ? <LibraryRelationEditor propertyName={label(field)} propertyId={field.id} databaseId={db}
              value={values} activation="single" loader={loader} onCommit={(ids) => setDraft({ ...draft, values: ids })} />
          : <Choices key={field.id} field={field} values={values} change={(ids) => setDraft({ ...draft, values: ids })} />)}
      </>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t('common.cancel')}</Button>
        <Button type="button" size="sm" disabled={!ready} onClick={() => {
          if (ready && draft) onSave(period ? { ...draft, startId: start, endId: end } : draft)
        }}>{t('common.apply')}</Button>
      </div>
    </div>
  )
}

function RuleValue({ rule, field, loader }: {
  rule: ViewCondition, field: LibraryProperty, loader: LibraryRelationRecordLoader
}) {
  const { t } = useI18n()
  const [labels, setLabels] = useState<string[]>()
  const db = field.typ === 'Relation' && field.meta?.databaseId
  const ids = rule.values
  useEffect(() => {
    if (!db || !ids?.length) return
    let cancelled = false
    void loader.loadSelected(db, ids).then((options) => {
      if (!cancelled) setLabels(options.map((o) => o.unavailable ? t('viewRule.missing') : o.name))
    }).catch(() => { if (!cancelled) setLabels([t('viewRule.missing')]) })
    return () => { cancelled = true }
  }, [db, ids, loader, t])
  if (!ids?.length) return null
  if (db) return labels?.join(', ') ?? t('common.loading')
  return ids.map((id) => field.typ === 'Boolean' ? t(id === 'true' ? 'common.yes' : 'common.no')
    : field.meta?.options?.find((o) => o.id === id)?.name || t('viewRule.missing')).join(', ')
}

export function ViewConditions({ fields, filters, loader, onChange }: {
  fields: LibraryProperty[], filters: DatabaseViewFilters, loader: LibraryRelationRecordLoader
  onChange: (next: DatabaseViewFilters) => void
}) {
  const { t } = useI18n()
  const [editing, setEditing] = useState<number>()
  const available = fields.filter(supportsListing)
  if (!available.length) return null
  const rules = filters.conditions ?? []
  function update(conditions: ViewCondition[]) {
    setEditing(undefined)
    onChange({ ...filters, conditions, matchAny: conditions.length > 1 && filters.matchAny })
  }
  return (
    <div data-testid="view-conditions" className="grid gap-1.5">
      {rules.length > 1 && (
        <div className="flex gap-1 rounded-md bg-muted p-1">
          {(['all', 'any'] as const).map((mode) => (
            <button key={mode} type="button" aria-pressed={Boolean(filters.matchAny) === (mode === 'any')}
              className="flex-1 rounded px-2 py-1 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
              onClick={() => onChange({ ...filters, matchAny: mode === 'any' })}>
              {t(`viewRule.${mode}`)}
            </button>
          ))}
        </div>
      )}
      {rules.map((rule, i) => {
        const field = fields.find((p) => p.id === rule.propertyId)
        return (
          <div key={JSON.stringify([i, rule])} className="flex min-w-0 items-center rounded-md border border-border text-xs">
            <button type="button" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 rounded px-2 py-1.5 text-left hover:bg-muted"
              onClick={() => setEditing(i)}>
              <span className="max-w-full truncate font-medium">{field ? label(field) : t('viewRule.missing')}</span>
              <span className="text-muted-foreground">{t(`viewRule.${rule.op}`)}</span>
              {field && <span className="max-w-full truncate"><RuleValue field={field} loader={loader} rule={rule} /></span>}
            </button>
            <button type="button" aria-label={t('common.remove')} className="flex size-7 shrink-0 items-center justify-center rounded hover:bg-muted"
              onClick={() => update(rules.filter((_, index) => index !== i))}>
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
        )
      })}
      {editing !== undefined
        ? <RuleEditor key={editing} fields={available} initial={rules[editing]} loader={loader}
            periodsAllowed={rules.filter((v, i) => i !== editing && isPeriod(v.op)).length < 4}
            onCancel={() => setEditing(undefined)} onSave={(rule) => {
              const next = [...rules]
              next.splice(editing, 1, rule)
              update(next)
            }} />
        : rules.length < 32 && <button className="flex items-center gap-1 rounded-md px-1 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            type="button" onClick={() => setEditing(rules.length)}>
            <Plus className="size-3.5" aria-hidden />{t('viewRule.add')}
          </button>}
    </div>
  )
}

/** The rule of one column, edited from its header. It is the same rule the
 * filter menu lists, so either place shows and changes what the other did. */
export function ColumnFilter({ field, filters, loader, onChange, onDone }: {
  field: LibraryProperty, filters: DatabaseViewFilters, loader: LibraryRelationRecordLoader
  onChange: (next: DatabaseViewFilters) => void
  onDone: () => void
}) {
  const { t } = useI18n()
  const rules = filters.conditions ?? []
  const index = rules.findIndex((rule) => rule.propertyId === field.id)
  const option = filters.options?.[field.id]
  const at = index < 0 ? rules.length : index
  function save(conditions: ViewCondition[], options = filters.options) {
    onChange({
      ...filters, conditions, matchAny: conditions.length > 1 && filters.matchAny,
      options: options && Object.keys(options).length ? options : undefined,
    })
    onDone()
  }
  function clear() {
    const { [field.id]: _, ...options } = filters.options ?? {}
    save(rules.filter((rule) => rule.propertyId !== field.id), options)
  }
  return (
    <div className="grid gap-1.5 text-xs font-normal">
      <RuleEditor fields={[field]} fixedField initial={rules[index] ?? { propertyId: field.id, op: operatorsFor(field)[0],
              ...(option && option !== 'unassigned' ? { values: [option] } : {}) }}
            loader={loader} onCancel={onDone}
            periodsAllowed={rules.filter((rule, i) => i !== at && isPeriod(rule.op)).length < 4}
            onSave={(rule) => {
              const next = [...rules]
              next.splice(at, 1, rule)
              // The new rule replaces what the quick select had for this column.
              const { [field.id]: _, ...options } = filters.options ?? {}
              save(next, options)
            }} />
      {(index >= 0 || option) && (
        <button type="button" className="rounded px-2 py-1.5 text-left text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={clear}>
          {t('libraryTable.clearFilter')}
        </button>
      )}
    </div>
  )
}
