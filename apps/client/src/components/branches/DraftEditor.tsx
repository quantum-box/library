import { useId, useMemo, useState, type ReactNode } from 'react'
import { Button, Input } from '@tachyon-sdk/native-ui'
import { ChevronDown, GitBranch, RotateCcw } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { BranchDetail, BranchField, BranchRecord, RecordEdit } from '../../lib/recordBranches'
import type { LibraryPropertyDataValue, LibraryProperty } from '../../lib/recordsApi'
import type { LibraryRelationRecordLoader } from '../../lib/libraryTable/relationRecords'
import { branchRelationLoader, branchValue, editValue, fieldLabel, includesTime } from '../../lib/libraryTable/branchValues'
import { LibraryPropertyCell } from '../../lib/libraryTable/libraryPropertyCells'
import type { CellPopoverProps } from '../libraryTable/CellPopover'
import { DateCellEditor } from '../libraryTable/DateCellEditor'
import { OptionCellEditor } from '../libraryTable/OptionCellEditor'
import { LibraryRelationEditor } from '../libraryTable/LibraryRelationEditor'
import { StoredValue } from '../RecordContextDialog'
import { RecordBodyEditor } from '../RecordBodyEditor'

interface FieldProps {
  field: BranchField
  property?: LibraryProperty
  value: unknown
  onChange: (value: unknown) => void
  loader: LibraryRelationRecordLoader
  record: BranchRecord
  detail: BranchDetail
  busy: boolean
}

const fieldClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** The record page's value and editor, committing to the draft instead of the record. */
function PickerField({ label, property, value, disabled, editor }: {
  label: string
  property: LibraryProperty
  value: LibraryPropertyDataValue | null
  disabled: boolean
  editor: (popover: CellPopoverProps, close: () => void) => ReactNode
}) {
  const { t } = useI18n()
  const valueId = useId()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = () => setAnchor(null)
  return (
    <>
      <button type="button" className={`${fieldClass} flex min-h-9 items-center gap-2 text-left disabled:opacity-50`}
        aria-label={label} aria-describedby={valueId} aria-haspopup="dialog" aria-expanded={Boolean(anchor)} disabled={disabled}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}>
        <span id={valueId} className="min-w-0 flex-1">
          {value ? (
            <LibraryPropertyCell property={property} compact
              item={{ id: '', name: '', propertyData: [{ propertyId: property.id, value }] }} />
          ) : <span className="text-subtle-foreground">{t('libraryTable.emptyValue')}</span>}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
      {anchor && !disabled && editor({ anchor, label, onCancel: close }, close)}
    </>
  )
}

function DraftField({ field, property, value, onChange, loader, record, detail, busy }: FieldProps) {
  const { t } = useI18n()
  const label = fieldLabel(field, t('detail.body'))
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  const fallback = <StoredValue type={field.typeKey} value={field.proposed} property={property} names={detail.relationNames} />
  if (!field.editable) return fallback
  switch (field.typeKey) {
    case 'relation': {
      if (!field.relationDatabaseId) return fallback
      const ids = value && typeof value === 'object' && 'data_ids' in value && Array.isArray(value.data_ids)
        ? value.data_ids.map(String) : []
      return (
        <div className="rounded-md border border-border p-2">
          <LibraryRelationEditor propertyName={label} propertyId={field.propertyId} databaseId={field.relationDatabaseId}
            recordVersion={detail.branch.revision} value={ids} activation="single" disabled={busy} loader={loader}
            childPageId={property?.typ === 'Parent' ? record.dataId : undefined}
            onCommit={(data_ids) => onChange(data_ids.length ? { database_id: field.relationDatabaseId, data_ids } : null)} />
        </div>
      )
    }
    case 'rich_text':
      return (
        <div className="overflow-hidden rounded-md border border-border bg-background" role="group" aria-label={label}>
          {/* No main Live room, child-page writer or upload target is attached to a proposal. */}
          <RecordBodyEditor format="richText" value={text} editable={!busy} surface="panel"
            onDraftChange={onChange} onCommit={() => {}} />
        </div>
      )
    case 'markdown':
    case 'html':
      return <textarea className={`${fieldClass} min-h-40 resize-y font-mono`} aria-label={label} value={text}
        disabled={busy} onChange={(e) => onChange(e.target.value)} />
    case 'boolean':
      return (
        <select className={fieldClass} aria-label={label} value={value == null ? '' : String(value)}
          disabled={busy} onChange={(e) => onChange(e.target.value ? e.target.value === 'true' : null)}>
          <option value="">{t('libraryTable.emptyValue')}</option>
          <option value="true">{t('common.yes')}</option>
          <option value="false">{t('common.no')}</option>
        </select>
      )
    case 'select':
    case 'multi_select': {
      if (!property?.meta?.options?.length) return fallback
      const multiple = field.typeKey === 'multi_select'
      const ids = multiple ? (Array.isArray(value) ? value.map(String) : []) : text ? [text] : []
      return (
        <PickerField label={label} property={property} disabled={busy}
          value={!ids.length ? null : multiple ? { optionIds: ids } : { optionId: ids[0] }}
          editor={(popover, close) => (
            <OptionCellEditor {...popover} property={property} value={ids} onCommit={(next) => {
              close()
              onChange(!next.length ? null : multiple ? next : next[0])
            }} />
          )} />
      )
    }
    case 'date': {
      const stored = branchValue(field, value, property)
      return (
        <PickerField label={label} disabled={busy}
          property={property ?? { id: field.propertyId, name: label, typ: 'Date', meta: null }}
          value={typeof stored === 'string' ? { date: stored } : null}
          editor={(popover, close) => (
            <DateCellEditor {...popover} value={text} testId={`branch-date-${field.propertyId}`}
              includeTime={Boolean(includesTime(field, property))} onCommit={(raw) => {
                close()
                onChange(raw || null)
              }} />
          )} />
      )
    }
    case 'integer':
    case 'decimal':
    case 'quantity':
    case 'image':
    case 'location':
    case 'string':
      return <Input aria-label={label} value={text} disabled={busy}
        inputMode={field.typeKey === 'integer' ? 'numeric' : field.typeKey === 'decimal' ? 'decimal' : 'text'}
        placeholder={field.typeKey === 'location' ? t('branch.coordinates') : undefined}
        onChange={(e) => onChange(e.target.value)} />
    default: return fallback
  }
}

interface EditorProps {
  record: BranchRecord
  detail: BranchDetail
  properties?: LibraryProperty[]
  busy: boolean
  onSave: (edit: RecordEdit) => void
  onCancel: () => void
  onDirty: (dirty: boolean) => void
}

export function DraftEditor({ record, detail, properties, busy, onSave, onCancel, onDirty }: EditorProps) {
  const { t } = useI18n()
  const titleId = useId()
  const [name, setName] = useState(record.name)
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [resets, setResets] = useState<Record<string, number>>({})
  const loader = useMemo(() => branchRelationLoader(detail), [detail])
  const metadata = new Map(properties?.map((p) => [p.id, p]))
  const fields = record.fields.map((field) => {
    const property = metadata.get(field.propertyId)
    const dirty = Object.hasOwn(values, field.propertyId)
    const value = dirty ? values[field.propertyId] : editValue(field, property)
    return { field, property, dirty, value, payload: dirty ? branchValue(field, value, property) : null }
  })
  const invalid = fields.some(({ payload }) => payload === undefined)
  const changed = name !== record.name || fields.some((field) => field.dirty)
  const update = (next: Record<string, unknown>) => {
    setValues(next)
    onDirty(name !== record.name || Object.keys(next).length > 0)
  }
  const save = () => onSave({
    operation: 'edit', repo: record.repo, dataId: record.dataId,
    ...(name !== record.name ? { name } : {}),
    values: fields.filter((f) => f.dirty).map(({ field, payload }) => ({ propertyId: field.propertyId, value: payload })),
  })
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-5 px-5 py-5 text-sm">
          <p className="flex items-center gap-2 text-muted-foreground">
            <GitBranch className="size-4 shrink-0" aria-hidden="true" />
            {t('branch.isolated', { name: detail.branch.name })}
          </p>
          <div className="space-y-1.5">
            <label className="font-medium" htmlFor={titleId}>{t('table.column.title')}</label>
            <Input id={titleId} maxLength={255} required value={name} disabled={busy} onChange={(e) => {
              setName(e.target.value)
              onDirty(e.target.value !== record.name || Object.keys(values).length > 0)
            }} />
          </div>
          {fields.map(({ field, property, dirty, value, payload }) => (
            <div className="space-y-1.5" key={field.propertyId}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{fieldLabel(field, t('detail.body'))}</span>
                {dirty && (
                  <Button variant="ghost" size="sm" className="h-6 text-xs" disabled={busy} onClick={() => {
                    const next = { ...values }
                    delete next[field.propertyId]
                    update(next)
                    setResets({ ...resets, [field.propertyId]: (resets[field.propertyId] ?? 0) + 1 })
                  }}><RotateCcw aria-hidden="true" />{t('common.reset')}</Button>
                )}
              </div>
              <DraftField key={resets[field.propertyId] ?? 0} {...{ record, detail, field, property, value, loader, busy }}
                onChange={(next) => update({ ...values, [field.propertyId]: next })} />
              {payload === undefined && <p className="text-xs text-destructive" role="alert">{t('branch.invalidField')}</p>}
            </div>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border p-4">
        <Button variant="ghost" disabled={busy} onClick={onCancel}>{t(changed ? 'common.cancel' : 'common.back')}</Button>
        <Button variant="primary" disabled={busy || invalid || !changed || !name.trim()} onClick={save}>
          {t('branch.saveDraft')}
        </Button>
      </div>
    </>
  )
}
