import { useRef, useState } from 'react'
import {
  Button, Command, CommandEmpty, CommandInput, CommandItem, CommandList, Input,
} from '@tachyon-sdk/native-ui'
import { Check, LoaderCircle, Pencil, Plus, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { OptionBadge } from '../../lib/libraryTable/libraryPropertyCells'
import { hasOptionLabel, type SavePropertyOption } from '../../lib/libraryTable/propertyDrafts'
import type { LibraryProperty, LibrarySelectOption } from '../../lib/recordsApi'
import { CellPopover, type CellPopoverProps } from './CellPopover'

type OptionEdit = { original?: LibrarySelectOption; label: string }

function optionLabel(option: LibrarySelectOption) {
  return option.name || option.key || option.id
}

export function OptionCellEditor({
  property, value, onCommit, onSaveOption, ...popover
}: CellPopoverProps & {
  property: LibraryProperty
  value: string[]
  onCommit: (ids: string[]) => void
  onSaveOption?: SavePropertyOption
}) {
  const { t } = useI18n()
  const multiple = property.typ === 'MultiSelect'
  const options = property.meta?.options ?? []
  const [draft, setDraft] = useState<string[]>()
  const selected = draft ?? value
  const [query, setQuery] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const [edit, setEdit] = useState<OptionEdit>()
  const [saving, setSaving] = useState(false)
  const dismissAfterSave = useRef(false)
  const [error, setError] = useState<string>()
  const search = query.trim().toLocaleLowerCase()
  const matches = options.filter((option) => [optionLabel(option), option.key].some((word) =>
    word?.toLocaleLowerCase().includes(search)))
  const member = property.typ === 'Member'
  const canEdit = !member && Boolean(onSaveOption || saving)
  const canAdd = canEdit && !hasOptionLabel(options, query)

  function finish(next: string[]) {
    if (value.length === next.length && next.every((id) => value.includes(id))) popover.onCancel()
    else onCommit(next)
  }

  function choose(id: string) {
    if (!multiple) return finish([id])
    setDraft(selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id])
    setQuery('')
    input.current?.focus()
  }

  function back() {
    setEdit(undefined)
    setError(undefined)
  }

  async function save({ original, label }: OptionEdit) {
    if (!onSaveOption || saving || !label.trim()) return
    dismissAfterSave.current = false
    setSaving(true)
    setError(undefined)
    try {
      const id = await onSaveOption(property, label.trim(), original)
      // A click into another cell during the request should apply the draft
      // without focusing this search field again.
      if (dismissAfterSave.current) {
        return finish(original ? selected : multiple ? [...selected, id] : [id])
      }
      back()
      setQuery('')
      if (!original) choose(id)
    } catch (error) {
      setError(error instanceof Error ? error.message : t('dataEditor.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const panel = {
    ...popover,
    onCancel: () => {
      if (!saving) {
        if (edit) back()
        else popover.onCancel()
      }
    },
    onDismiss: () => {
      if (saving) dismissAfterSave.current = true
      else finish(selected)
    },
    className: 'w-[clamp(18rem,var(--radix-popover-trigger-width),24rem)]',
  }

  if (edit) {
    const duplicate = hasOptionLabel(options, edit.label, edit.original?.id)
    const unchanged = edit.original && edit.label.trim() === optionLabel(edit.original)
    const invalid = !edit.label.trim() || unchanged || duplicate || !onSaveOption || saving
    return (
      <CellPopover {...panel}>
        <div className="space-y-2.5 p-3">
          <label className="block space-y-2 text-sm font-medium">
            <span>{t(edit.original ? 'common.rename' : 'repoSettings.addOption')}</span>
            <Input autoFocus value={edit.label} readOnly={saving} aria-invalid={duplicate}
              placeholder={t('repoSettings.optionLabelPlaceholder')}
              className="h-8 px-2 font-normal"
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                setEdit({ ...edit, label: event.target.value })
                setError(undefined)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
                event.preventDefault()
                if (!invalid) void save(edit)
              }} />
          </label>
          {edit.original && <p className="text-xs text-muted-foreground">{t('libraryTable.renameOptionHint')}</p>}
          {(duplicate || error) && (
            <p role="alert" className="break-words text-xs text-destructive">
              {duplicate ? t('libraryTable.optionExists') : error}
            </p>
          )}
          <div className="flex justify-end gap-1.5">
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={back}>
              {t('common.cancel')}
            </Button>
            <Button type="button" variant="primary" size="sm" disabled={invalid} onClick={() => void save(edit)}>
              {saving ? t('common.saving') : t(edit.original ? 'common.save' : 'common.add')}
            </Button>
          </div>
        </div>
      </CellPopover>
    )
  }

  return (
    <CellPopover {...panel}>
      <Command label={popover.label} loop shouldFilter={false} defaultValue={multiple || search ? undefined : value[0]}>
        <CommandInput
          ref={input}
          autoFocus
          readOnly={saving}
          data-testid={`library-editable-input-${property.id}`}
          placeholder={t(member ? 'orgMembers.search' : 'libraryTable.searchOptions')}
          value={query}
          onValueChange={(next) => {
            setQuery(next)
            setError(undefined)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation()
          }}
          className="h-9 min-w-0"
        />
        {multiple && selected.length > 0 && (
          <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto border-b border-border p-2"
            onKeyDown={(event) => event.stopPropagation()}>
            {selected.map((id) => {
              const option = options.find((candidate) => candidate.id === id) ?? { id }
              return (
                <button key={id} type="button" disabled={saving}
                  className="flex min-w-0 max-w-full items-center gap-0.5 rounded-full pr-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={t('detail.removeLabel', { label: optionLabel(option) })}
                  onClick={() => choose(id)}>
                  <OptionBadge property={property} option={option} />
                  <X className="size-3 shrink-0" aria-hidden />
                </button>
              )
            })}
          </div>
        )}
        <CommandList label={popover.label} className="max-h-72 overscroll-contain">
          <CommandEmpty>
            {property.meta?.memberDirectory === 'loading' ? t('orgMembers.loading')
              : property.meta?.memberDirectory === 'failed' ? t('orgMembers.failed')
              : t(options.length ? 'palette.noMatches' : 'repoSettings.noOptions')}
          </CommandEmpty>
          {matches.map((option) => {
            const checked = selected.includes(option.id)
            const rename = t('common.editNamed', { name: optionLabel(option) })
            return (
              <div className="group/option relative" key={option.id}>
                <CommandItem
                  value={option.id}
                  aria-checked={checked}
                  disabled={saving}
                  className={`h-9 cursor-pointer justify-between rounded-md ${canEdit ? 'pr-10' : ''}`}
                  onSelect={() => choose(option.id)}
                >
                  <OptionBadge property={property} option={option} />
                  {checked && <Check aria-hidden />}
                </CommandItem>
                {canEdit && (
                  <button type="button" disabled={saving} title={rename} aria-label={rename}
                    className="absolute inset-y-1 right-1 grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:opacity-0 group-hover/option:opacity-100 group-has-[[aria-selected=true]]/option:opacity-100 focus-visible:opacity-100"
                    onKeyDown={(event) => event.stopPropagation()}
                    onClick={() => {
                      setEdit({ original: option, label: optionLabel(option) })
                      setError(undefined)
                    }}>
                    <Pencil className="size-3.5" aria-hidden />
                  </button>
                )}
              </div>
            )
          })}
          {canAdd && (
            <CommandItem value="create-option" className="h-9 cursor-pointer rounded-md text-muted-foreground"
              disabled={saving} onSelect={() => search ? void save({ label: query }) : setEdit({ label: '' })}>
              {saving ? <LoaderCircle className="animate-spin" aria-hidden /> : <Plus aria-hidden />}
              <span className="truncate">
                {saving ? t('common.saving') : search
                  ? t('libraryTable.addNamedOption', { name: query.trim() })
                  : t('repoSettings.addOption')}
              </span>
            </CommandItem>
          )}
        </CommandList>
      </Command>
      {error && <p role="alert" className="break-words px-3 pb-2 text-xs text-destructive">{error}</p>}
      {(multiple || selected.length > 0) && (
        <div className="flex items-center justify-between gap-2 border-t border-border p-1.5">
          <Button type="button" size="sm" variant="ghost"
            className="gap-1.5 text-xs text-muted-foreground" disabled={saving || !selected.length}
            onClick={() => finish([])}>
            <X className="size-3.5" aria-hidden />
            {t('libraryTable.clearSelection')}
          </Button>
          {multiple && (
            <Button type="button" size="sm" variant="primary" disabled={saving} onClick={() => finish(selected)}>
              {t('common.done')}
            </Button>
          )}
        </div>
      )}
    </CellPopover>
  )
}
