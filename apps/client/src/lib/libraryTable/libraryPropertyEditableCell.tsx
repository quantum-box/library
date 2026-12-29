import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Pencil } from 'lucide-react'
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
import { CellPopover } from '../../components/libraryTable/CellPopover'
import { DateCellEditor } from '../../components/libraryTable/DateCellEditor'
import { OptionCellEditor } from '../../components/libraryTable/OptionCellEditor'
import type { SavePropertyOption } from './propertyDrafts'
import { QuantityCellEditor } from '../../components/libraryTable/QuantityCellEditor'
import { LibraryRelationEditor } from '../../components/libraryTable/LibraryRelationEditor'
import type { LibraryRelationRecordLoader } from './relationRecords'
import { t } from '../../i18n'
import { isDateTimeValue } from '../propertyDateFormat'

const editableFieldClassName =
  'h-8 w-full min-w-0 rounded-md border border-ring bg-background px-2 text-sm text-foreground shadow-sm outline-none ring-2 ring-ring/20 aria-invalid:border-destructive aria-invalid:ring-destructive/15'

function EditableTextInput({
  value, label, multilineAnchor, decimal, testId, onCommit, onCancel, onReturnFocus,
}: {
  value: string
  label: string
  multilineAnchor?: HTMLDivElement
  decimal?: boolean
  testId?: string
  onCommit: (next: string) => void
  onCancel: () => void
  onReturnFocus?: () => void
}) {
  const [draft, setEditValue] = useState<string>()
  const editValue = draft ?? value
  const finished = useRef(false)
  const fieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const invalid = decimal && editValue.trim() !== '' && !/^-?\d+(?:\.\d+)?$/.test(editValue.trim())

  useEffect(() => {
    fieldRef.current?.focus()
    fieldRef.current?.select()
  }, [])

  function finish(cancel = false) {
    if (finished.current) return
    finished.current = true
    if (cancel || invalid || editValue === value) onCancel()
    else onCommit(editValue)
  }

  if (multilineAnchor) {
    return (
      <CellPopover anchor={multilineAnchor} label={label} onCancel={() => finish(true)}
        onDismiss={() => finish()} className="w-[max(22rem,var(--radix-popover-trigger-width))]">
        <textarea
          ref={(element) => { fieldRef.current = element }}
          aria-label={label}
          data-testid={testId}
          value={editValue}
          rows={Math.min(12, Math.max(3, editValue.split('\n').length))}
          onChange={(event) => setEditValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              finish()
            }
          }}
          className="block w-full resize-y bg-transparent px-3 py-2 text-sm text-foreground outline-none"
        />
      </CellPopover>
    )
  }

  return (
    <input
      ref={(element) => { fieldRef.current = element }}
      aria-label={label}
      data-testid={testId}
      inputMode={decimal ? 'decimal' : undefined}
      aria-invalid={invalid}
      title={invalid ? t('libraryTable.invalidNumber') : undefined}
      value={editValue}
      onChange={(event) => setEditValue(event.target.value)}
      onBlur={() => finish()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape' || !invalid) {
            finish(event.key === 'Escape')
            onReturnFocus?.()
          }
        }
      }}
      className={editableFieldClassName}
    />
  )
}

export function LibraryPropertyEditableCell({
  item,
  property,
  disabled,
  activation = 'double',
  surface,
  relationLoader,
  relationPreview,
  onSaveOption,
  onCommit,
}: {
  item: LibraryDataItem
  property: LibraryProperty
  disabled?: boolean
  /**
   * Both the repository table and page properties use single-click editing.
   * Keep double-click activation for surfaces that reserve a click for navigation.
   */
  activation?: 'single' | 'double'
  surface?: 'table' | 'list' | 'summary'
  relationLoader?: LibraryRelationRecordLoader
  relationPreview?: ReactNode
  onSaveOption?: SavePropertyOption
  onCommit: (item: LibraryDataItem, baseVersion?: string) => void
}) {
  const valueId = useId()
  const [baseVersion, setBaseVersion] = useState<string>()
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null)
  const wasOpen = useRef(false)
  const restoreFocus = useRef(false)
  if (disabled && anchor) setAnchor(null)
  const currentValue = getLibraryDataPropertyValue(item, property.id)

  if (property.typ === 'Parent' || property.typ === 'Relation') {
    const databaseId = property.meta?.databaseId ?? currentValue?.databaseId
    if (!databaseId || !relationLoader) {
      return relationPreview ?? <LibraryPropertyCell item={item} property={property} />
    }
    const hasLinks = Boolean(currentValue?.dataIds?.length)
    return (
      <div className="flex min-w-0 items-center gap-1">
        {hasLinks && (relationPreview ?? (
          <LibraryPropertyCell item={item} property={property} compact={Boolean(surface)} relationLoader={relationLoader} />
        ))}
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
          iconOnly={hasLinks}
          onCommit={(dataIds) => {
            onCommit(mergeLibraryDataProperty(item, property.id, { dataIds }))
          }}
        />
      </div>
    )
  }

  // A checkbox has no edit mode worth entering: the click that would open an
  // editor is the edit. It commits straight from the cell.
  if (property.typ === 'Boolean') {
    const checked = currentValue?.boolean === true
    return (
      <div className="flex min-w-0 items-center" data-testid={`library-editable-cell-${property.id}`}>
        <label className="relative -mx-2 inline-flex size-8 shrink-0 items-center justify-center" onClick={(event) => event.stopPropagation()}>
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
        </label>
      </div>
    )
  }

  if (!isInlineEditableProperty(property) || currentValue?.preview) {
    return <LibraryPropertyCell item={item} property={property} />
  }

  const singleClick = activation === 'single'
  const label = t('common.editNamed', { name: property.displayName ?? property.name })
  const member = property.typ === 'Member'
  const isOption = member || property.typ === 'Select' || property.typ === 'MultiSelect'
  const hasPicker = isOption || property.typ === 'Date' || property.typ === 'Quantity'
  const active = anchor !== null && !disabled
  const testId = `library-editable-input-${property.id}`
  const onCancel = () => setAnchor(null)
  const handleCommitRaw = (raw: string) => {
    setAnchor(null)
    // updateData patches individual fields. Only an intentionally empty input
    // can clear a value. A failed parse must never erase the previous one.
    const parsed = raw === '' ? clearedPropertyValue(property) : parseEditablePropertyValue(property, raw)
    if (parsed) onCommit(mergeLibraryDataProperty(item, property.id, parsed), baseVersion)
  }

  let editor: ReactNode
  if (active) {
    const popover = { anchor, label, onCancel }
    if (isOption) {
      const multiple = property.typ === 'MultiSelect'
      const single = member ? currentValue?.member : currentValue?.optionId
      const ids = multiple ? currentValue?.optionIds ?? [] : single ? [single] : []
      editor = (
        <OptionCellEditor {...popover} property={property} value={ids} onSaveOption={member ? undefined : onSaveOption} onCommit={(next) => {
          setAnchor(null)
          onCommit(mergeLibraryDataProperty(item, property.id,
            member ? { member: next[0] ?? '' } : multiple ? { optionIds: next } : { optionId: next[0] ?? '' }), baseVersion)
        }} />
      )
    } else {
      const value = currentValue ? propertyValueEditText(property, currentValue) ?? '' : ''
      if (property.typ === 'Date') {
        const includeTime = property.meta?.includeTime === true
          && (!currentValue?.date || isDateTimeValue(currentValue.date))
        editor = <DateCellEditor {...popover} value={value} testId={testId} includeTime={includeTime} onCommit={handleCommitRaw} />
      } else if (property.typ === 'Quantity') {
        editor = <QuantityCellEditor {...popover} value={value} property={property} onCommit={handleCommitRaw} />
      } else {
        const multiline = isMultilineEditableProperty(property, value)
        editor = (
          <EditableTextInput
            value={value} label={label} testId={testId}
            decimal={property.typ === 'Decimal'}
            multilineAnchor={multiline ? anchor : undefined}
            onCommit={handleCommitRaw} onCancel={onCancel}
            onReturnFocus={() => { restoreFocus.current = true }}
          />
        )
        if (!multiline) return <div className={`-mx-2 ${surface === 'list' ? 'min-w-20' : 'min-w-0'}`}>{editor}</div>
      }
    }
  }

  const beginEditing = (event: { currentTarget: HTMLDivElement; stopPropagation: () => void }) => {
    event.stopPropagation()
    if (disabled || active) return
    setBaseVersion(item.recordVersion)
    setAnchor(event.currentTarget)
  }

  return (
    <>
      <div
        ref={(element) => {
          if (element && restoreFocus.current) {
            restoreFocus.current = false
            element.focus({ preventScroll: true })
          }
        }}
        className={`group/cell relative -mx-2 flex min-h-8 min-w-0 items-center rounded-md px-2 text-left
          transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60
          aria-expanded:bg-selected/60 aria-expanded:ring-2 aria-expanded:ring-ring/70
          ${disabled ? 'cursor-default' : 'hover:bg-muted/80'} ${disabled ? '' : hasPicker ? 'cursor-pointer' : 'cursor-text'}`}
        data-testid={`library-editable-cell-${property.id}`}
        title={surface === 'list' ? property.displayName ?? property.name
          : disabled ? undefined : t(singleClick ? 'common.clickToEdit' : 'table.doubleClickToEdit')}
        role={disabled ? undefined : 'button'}
        tabIndex={disabled ? undefined : 0}
        aria-label={disabled ? undefined : label}
        aria-describedby={disabled ? undefined : valueId}
        aria-haspopup={hasPicker && !disabled ? 'dialog' : undefined}
        aria-expanded={hasPicker && !disabled ? active : active || undefined}
        // Radix dismisses on pointerdown, before the anchor receives its click.
        onPointerDown={() => { wasOpen.current = active }}
        onClick={singleClick ? (event) => {
          if (event.detail && wasOpen.current) event.stopPropagation()
          else beginEditing(event)
        } : undefined}
        onDoubleClick={singleClick ? undefined : beginEditing}
        onKeyDown={(event) => {
          if (disabled || event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key !== 'Enter' && event.key !== ' ' && !(isOption && event.key === 'ArrowDown')) return
          event.preventDefault()
          beginEditing(event)
        }}
      >
        <div id={valueId} className="min-w-0 flex-1">
          {singleClick && (!currentValue || isEmptyPropertyValue(currentValue)) ? (
            surface === 'list' ? (
              <span className="block truncate text-xs text-subtle-foreground">
                <span aria-hidden>{property.displayName ?? property.name}</span>
                <span className="sr-only">{t('libraryTable.emptyValue')}</span>
              </span>
            ) : surface === 'table' ? (
              <span className="block text-xs text-subtle-foreground before:content-['—'] group-hover/cell:before:content-none group-focus-visible/cell:before:content-none">
                <span className="sr-only group-hover/cell:not-sr-only group-focus-visible/cell:not-sr-only">{t('libraryTable.emptyValue')}</span>
              </span>
            ) : (
              <span className="block text-sm text-subtle-foreground">{t('libraryTable.emptyValue')}</span>
            )
          ) : (
            <LibraryPropertyCell item={item} property={property} compact />
          )}
        </div>
        {isOption && !disabled && surface !== 'list' && (
          <ChevronDown className="ml-1 hidden size-3.5 shrink-0 text-muted-foreground group-hover/cell:block group-focus-visible/cell:block group-aria-expanded/cell:block" aria-hidden />
        )}
      </div>
      {editor}
    </>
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
        label={t('common.editNamed', { name: item.name })}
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
