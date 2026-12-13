import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Pencil } from 'lucide-react'
import type { LibraryDataItem, LibraryProperty } from '../recordsApi'
import { getLibraryDataPropertyValue, propertyValueEditText } from './libraryPropertyFormat'
import {
  clearedPropertyValue,
  isEmptyPropertyValue,
  isInlineEditableProperty,
  isMultilineEditableProperty,
  mergeLibraryDataProperty,
  parseEditablePropertyValue,
} from './libraryPropertyInput'
import { LibraryPropertyCell, checkboxClassName } from './libraryPropertyCells'
import { LibraryRelationEditor } from '../../components/libraryTable/LibraryRelationEditor'
import type { LibraryRelationRecordLoader } from './relationRecords'
import { t } from '../../i18n'
import { isDateTimeValue } from '../propertyDateFormat'

const editableFieldClassName =
  'w-full rounded-md border border-primary bg-background px-1.5 py-1 text-sm text-foreground outline-none ring-2 ring-ring/30'

function EditableTextInput({
  value,
  inputType = 'text',
  multiline = false,
  testId,
  onCommit,
  onCancel,
}: {
  value: string
  inputType?: 'text' | 'date' | 'datetime-local'
  multiline?: boolean
  testId?: string
  onCommit: (next: string) => void
  onCancel: () => void
}) {
  const [editValue, setEditValue] = useState(value)
  const [dirty, setDirty] = useState(false)
  const finished = useRef(false)
  const fieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)

  useEffect(() => {
    fieldRef.current?.focus()
    fieldRef.current?.select()
  }, [])

  const commit = useCallback(() => {
    if (finished.current) return
    finished.current = true
    if (dirty) onCommit(editValue)
    else onCancel()
  }, [dirty, editValue, onCancel, onCommit])

  const cancel = () => {
    finished.current = true
    onCancel()
  }

  if (multiline) {
    return (
      <textarea
        ref={(element) => {
          fieldRef.current = element
        }}
        data-testid={testId}
        value={editValue}
        rows={Math.min(12, Math.max(2, editValue.split('\n').length))}
        onChange={(event) => {
          setDirty(true)
          setEditValue(event.target.value)
        }}
        onBlur={commit}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          // Enter has to insert a newline here, so committing needs a modifier.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape') cancel()
        }}
        className={`${editableFieldClassName} resize-y`}
      />
    )
  }

  return (
    <input
      ref={(element) => {
        fieldRef.current = element
      }}
      data-testid={testId}
      type={inputType}
      value={editValue}
      onChange={(event) => {
        setDirty(true)
        setEditValue(event.target.value)
      }}
      onBlur={commit}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        }
        if (event.key === 'Escape') cancel()
      }}
      className={editableFieldClassName}
    />
  )
}

function EditableSelect({
  property,
  value,
  testId,
  onCommit,
  onCancel,
}: {
  property: LibraryProperty
  value: string
  testId?: string
  onCommit: (optionId: string) => void
  onCancel: () => void
}) {
  const selectRef = useRef<HTMLSelectElement>(null)

  useEffect(() => {
    selectRef.current?.focus()
  }, [])

  return (
    <select
      ref={selectRef}
      data-testid={testId}
      defaultValue={value}
      className="w-full rounded-md border border-primary bg-background px-1.5 py-1 text-sm text-foreground outline-none ring-2 ring-ring/30"
      onClick={(event) => event.stopPropagation()}
      onBlur={onCancel}
      onKeyDown={(event) => { if (event.key === 'Escape') onCancel() }}
      onChange={(event) => {
        onCommit(event.target.value)
      }}
    >
      <option value="">—</option>
      {(property.meta?.options ?? []).map((option) => (
        <option key={option.id} value={option.id}>
          {option.name ?? option.key ?? option.id}
        </option>
      ))}
    </select>
  )
}

export function LibraryPropertyEditableCell({
  item,
  property,
  disabled,
  activation = 'double',
  relationLoader,
  onCommit,
}: {
  item: LibraryDataItem
  property: LibraryProperty
  disabled?: boolean
  /**
   * How the editor opens. A table row uses `double` so a click can still
   * select the row; a property list has nothing else to click, so it uses
   * `single` -- a value nobody can find how to edit reads as read-only.
   */
  activation?: 'single' | 'double'
  relationLoader?: LibraryRelationRecordLoader
  onCommit: (item: LibraryDataItem, baseVersion?: string) => void
}) {
  // Refreshing a row must not advance the base revision of an open input.
  const [editing, setEditing] = useState<{ version?: string }>()
  const currentValue = getLibraryDataPropertyValue(item, property.id)

  if (property.typ === 'Parent' || property.typ === 'Relation') {
    const databaseId = property.meta?.databaseId
    if (!databaseId || !relationLoader) {
      return <LibraryPropertyCell item={item} property={property} />
    }
    return (
      <LibraryRelationEditor
        propertyName={property.displayName ?? property.name}
        propertyId={property.id}
        recordVersion={item.recordVersion}
        databaseId={databaseId}
        value={currentValue?.dataIds ?? []}
        childPageId={property.typ === 'Parent' ? item.id : undefined}
        disabled={disabled}
        activation={activation}
        loader={relationLoader}
        onCommit={(dataIds) => {
          onCommit(mergeLibraryDataProperty(item, property.id, { dataIds }))
        }}
      />
    )
  }

  // A checkbox has no edit mode worth entering: the click that would open an
  // editor is the edit. It commits straight from the cell.
  if (property.typ === 'Boolean') {
    const checked = currentValue?.boolean === true
    return (
      <div className="min-w-0" data-testid={`library-editable-cell-${property.id}`}>
        <span className="relative inline-flex">
          <input
            type="checkbox"
            data-testid={`library-editable-input-${property.id}`}
            checked={checked}
            disabled={disabled}
            aria-label={t('common.editNamed', { name: property.displayName ?? property.name })}
            className={`${checkboxClassName} cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-50`}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => {
              onCommit(
                mergeLibraryDataProperty(item, property.id, {
                  boolean: event.target.checked,
                }),
              )
            }}
          />
          <Check
            className="pointer-events-none absolute inset-0 m-auto size-3 text-primary-foreground opacity-0 peer-checked:opacity-100"
            aria-hidden="true"
          />
        </span>
      </div>
    )
  }

  if (!isInlineEditableProperty(property)) {
    return <LibraryPropertyCell item={item} property={property} />
  }

  const editText = currentValue ? propertyValueEditText(property, currentValue) ?? '' : ''
  const useDateTimeInput = property.typ === 'Date'
    && property.meta?.includeTime === true
    && (!currentValue?.date || isDateTimeValue(currentValue.date))

  const handleCommitRaw = (raw: string) => {
    setEditing(undefined)
    // An emptied field has to keep travelling as an explicit empty value:
    // updateData patches, so dropping the entry would leave the old value on
    // the server while the screen showed the field as cleared.
    const parsed = parseEditablePropertyValue(property, raw) ?? clearedPropertyValue(property)
    if (!parsed) {
      onCommit({
        ...item,
        propertyData: item.propertyData.filter((entry) => entry.propertyId !== property.id),
      }, editing?.version)
      return
    }
    onCommit(mergeLibraryDataProperty(item, property.id, parsed), editing?.version)
  }

  if (editing) {
    if (property.typ === 'Select') {
      return (
        <EditableSelect
          property={property}
          value={currentValue?.optionId ?? ''}
          testId={`library-editable-input-${property.id}`}
          onCommit={(optionId) => handleCommitRaw(optionId)}
          onCancel={() => setEditing(undefined)}
        />
      )
    }

    if (property.typ === 'Quantity') {
      let allowedUnits = ['g', 'kg']
      try { allowedUnits = JSON.parse(property.meta?.json ?? '{}').allowed_units ?? allowedUnits } catch { /* legacy metadata */ }
      return <EditableQuantity value={editText} units={allowedUnits} onCommit={handleCommitRaw} onCancel={() => setEditing(undefined)} />
    }
    return (
      <EditableTextInput
        value={editText}
        testId={`library-editable-input-${property.id}`}
        inputType={property.typ === 'Date'
          ? useDateTimeInput ? 'datetime-local' : 'date'
          : 'text'}
        multiline={isMultilineEditableProperty(property, editText)}
        onCommit={handleCommitRaw}
        onCancel={() => setEditing(undefined)}
      />
    )
  }

  const singleClick = activation === 'single'
  const beginEditing = (event: { stopPropagation: () => void }) => {
    if (disabled) return
    event.stopPropagation()
    setEditing({ version: item.recordVersion })
  }

  return (
    <div
      className={`-mx-1 min-w-0 rounded px-1 ${disabled ? '' : 'cursor-text'} ${singleClick ? 'transition-colors hover:bg-muted/60' : ''}`}
      data-testid={`library-editable-cell-${property.id}`}
      title={disabled
        ? undefined
        : singleClick
          ? t('common.clickToEdit')
          : t('table.doubleClickToEdit')}
      role={singleClick && !disabled ? 'button' : undefined}
      tabIndex={singleClick && !disabled ? 0 : undefined}
      aria-label={singleClick && !disabled
        ? t('common.editNamed', { name: property.displayName ?? property.name })
        : undefined}
      onClick={singleClick ? beginEditing : undefined}
      onKeyDown={singleClick ? (event) => {
        if (disabled) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        beginEditing(event)
      } : undefined}
      onDoubleClick={singleClick ? undefined : beginEditing}
    >
      {singleClick && (!currentValue || isEmptyPropertyValue(currentValue)) ? (
        <span className="block text-sm text-subtle-foreground">
          {t('libraryTable.emptyValue')}
        </span>
      ) : (
        <LibraryPropertyCell item={item} property={property} />
      )}
    </div>
  )
}

export function LibraryNameEditableCell({
  item,
  disabled,
  onCommit,
  children,
  showActions,
}: {
  children: ReactNode
  showActions: boolean
  item: LibraryDataItem
  disabled?: boolean
  onCommit: (name: string, baseVersion?: string) => void
}) {
  const [editing, setEditing] = useState<{ version?: string }>()

  if (editing) {
    return (
      <EditableTextInput
        value={item.name}
        onCommit={(next) => {
          setEditing(undefined)
          onCommit(next.trim() || item.name, editing.version)
        }}
        onCancel={() => setEditing(undefined)}
      />
    )
  }

  return (
    <div className="relative flex min-w-0 flex-1 items-center gap-1">
      <span className="block min-w-0 flex-1 truncate text-sm font-medium text-foreground" title={item.name}>
        {item.name}
      </span>
      <div className={`right-0 flex shrink-0 items-center gap-1 ${showActions ? '' : 'pointer-fine:absolute pointer-fine:opacity-0 group-hover/row:static group-hover/row:opacity-100 group-focus-within/row:static group-focus-within/row:opacity-100'}`}>
        {!disabled && <button type="button"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          data-testid={`library-table-rename-${item.id}`}
          title={t('dataEditor.clickToRename')}
          aria-label={t('common.editNamed', { name: item.name })}
          onClick={(event) => {
            event.stopPropagation()
            setEditing({ version: item.recordVersion })
          }}>
          <Pencil className="size-3.5" aria-hidden />
        </button>}
        {children}
      </div>
    </div>
  )
}

function EditableQuantity({ value, units, onCommit, onCancel }: { value: string; units: string[]; onCommit: (value: string) => void; onCancel: () => void }) {
  const parts = value.trim().split(/\s+/)
  const [amount, setAmount] = useState(parts[0] ?? '')
  const [unit, setUnit] = useState(parts[1] ?? units[0])
  return <div className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
    <input autoFocus aria-label={t('propertyType.decimal')} inputMode="decimal" className={editableFieldClassName} value={amount} onChange={(event) => setAmount(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') onCommit(`${amount} ${unit}`); if (event.key === 'Escape') onCancel() }} />
    <select aria-label={t('numeric.unit')} className="rounded border bg-background" value={unit} onChange={(event) => setUnit(event.target.value)}>{units.map((id) => <option key={id}>{id}</option>)}</select>
    <button type="button" aria-label={t('common.save')} onClick={() => onCommit(`${amount} ${unit}`)}><Check className="size-4" /></button>
  </div>
}
