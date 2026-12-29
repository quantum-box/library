import { Button, Command, CommandInput, CommandItem, CommandList } from '@tachyon-sdk/native-ui'
import { Check, ChevronDown, Link2, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LibraryRelationRecordLoader, RelationRecordOption } from '../../lib/libraryTable/relationRecords'
import { useI18n } from '../../i18n'
import { CellPopover } from './CellPopover'

function mergeOptions(
  current: readonly RelationRecordOption[],
  incoming: readonly RelationRecordOption[],
): RelationRecordOption[] {
  const byId = new Map(current.map((item) => [item.id, item]))
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()]
}

export function LibraryRelationEditor({
  propertyName,
  propertyId,
  recordVersion,
  databaseId,
  value,
  childPageId,
  disabled,
  activation,
  iconOnly,
  loader,
  onCommit,
}: {
  propertyName: string
  propertyId: string
  recordVersion?: string
  databaseId: string
  value: readonly string[]
  childPageId?: string
  disabled?: boolean
  activation: 'single' | 'double'
  /** The selected names are separate navigation links beside this picker. */
  iconOnly?: boolean
  loader: LibraryRelationRecordLoader
  onCommit: (dataIds: string[]) => void
}) {
  const { t } = useI18n()
  const valueKey = value.join('\u0000')
  const canonicalValue = useMemo(
    () => valueKey ? [...new Set(valueKey.split('\u0000'))] : [],
    [valueKey],
  )
  // Keep the draft through unrelated re-renders, but never save it on top
  // of a revision or target the user did not see when they opened the picker.
  const source = JSON.stringify([recordVersion, databaseId, propertyId, valueKey])
  const [editor, setEditor] = useState<{ source: string; anchor: HTMLButtonElement }>()
  const changed = Boolean(editor && editor.source !== source)
  const wasOpen = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const [options, setOptions] = useState<RelationRecordOption[]>([])
  const [selected, setSelected] = useState<string[]>(canonicalValue)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)
  const [selectedLoadFailed, setSelectedLoadFailed] = useState(false)
  const [nextPage, setNextPage] = useState<number | undefined>()
  const [repositoryLabel, setRepositoryLabel] = useState('')
  const [loadedFirstPage, setLoadedFirstPage] = useState(false)

  useEffect(() => {
    setOptions([])
    setNextPage(undefined)
    setRepositoryLabel('')
    setLoadedFirstPage(false)
    setPageError(null)
    setSelectedLoadFailed(false)
  }, [databaseId])

  const loadSelected = useCallback(async () => {
    if (canonicalValue.length === 0) return
    try {
      const resolved = await loader.loadSelected(databaseId, canonicalValue)
      setOptions((current) => mergeOptions(current, resolved))
      setSelectedLoadFailed(false)
    } catch {
      // Let the picker retry a transient failure without losing the selection.
      setSelectedLoadFailed(true)
    }
  }, [canonicalValue, databaseId, loader])

  useEffect(() => {
    if (!iconOnly) void loadSelected()
  }, [iconOnly, loadSelected])

  const loadPage = useCallback(async (page = 1) => {
    setLoading(true)
    setPageError(null)
    try {
      const result = await loader.loadPage(databaseId, page)
      setOptions((current) => mergeOptions(current, result.items))
      setRepositoryLabel(result.repositoryLabel)
      setNextPage(result.nextPage)
      if (page === 1) setLoadedFirstPage(true)
    } catch (loadError) {
      setPageError(loadError instanceof Error ? loadError.message : t('relationPicker.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [databaseId, loader, t])

  const beginEditing = (event: { currentTarget: HTMLButtonElement; stopPropagation: () => void }) => {
    event.stopPropagation()
    if (disabled || editor) return
    setSelected(canonicalValue)
    setQuery('')
    setEditor({ source, anchor: event.currentTarget })
    if (!loadedFirstPage || pageError) void loadPage()
    if (iconOnly || selectedLoadFailed) void loadSelected()
  }

  function choose(id: string) {
    if (changed) return
    setSelected((current) => current.includes(id)
      ? current.filter((other) => other !== id)
      : childPageId ? [id] : [...current, id])
    setQuery('')
    input.current?.focus()
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const byId = useMemo(() => new Map(options.map((option) => [option.id, option])), [options])
  const checkedIds = useMemo(() => new Set(selected), [selected])
  const optionName = (option: RelationRecordOption) => option.unavailable
    ? t('repoSettings.relationUnavailable') : option.name || t('common.untitled')
  const filteredOptions = useMemo(() => options.filter((option) =>
    option.id !== childPageId &&
    (!normalizedQuery || `${option.name} ${option.id}`.toLocaleLowerCase().includes(normalizedQuery))
  ), [childPageId, normalizedQuery, options])

  const editLabel = t('common.editNamed', { name: propertyName })
  const title = t('relationPicker.title', { property: propertyName })
  const first = byId.get(canonicalValue[0])
  const firstLabel = first ? optionName(first) : canonicalValue[0]
  const summary = firstLabel
    ? canonicalValue.length > 1
      ? t('relationPicker.summaryMore', { name: firstLabel, count: canonicalValue.length - 1 })
      : firstLabel
    : t(childPageId ? 'workflow.noParent' : 'relationPicker.empty')

  // Removing all references only needs edit access to the source record.
  // Do not mistake a failed read for an empty selection.
  const clearing = canonicalValue.length > 0 && selected.length === 0
  const saveDisabled = disabled || loading || changed ||
    (!clearing && (Boolean(pageError) || selectedLoadFailed))
  const save = () => {
    if (saveDisabled) return
    onCommit([...new Set(selected)])
    setEditor(undefined)
  }

  return (
    <>
      <button
        type="button"
        data-testid={`library-relation-cell-${propertyId}`}
        className={`flex min-h-6 max-w-full items-center gap-1.5 rounded px-1 text-left text-sm
          ${iconOnly ? 'size-8 shrink-0 justify-center text-muted-foreground md:size-7' : ''}
          ${disabled ? '' : 'hover:bg-muted hover:text-foreground aria-expanded:bg-muted'}`}
        disabled={disabled}
        title={disabled ? undefined : iconOnly ? editLabel : t('relationPicker.edit')}
        aria-label={iconOnly ? editLabel : undefined}
        aria-haspopup="dialog"
        aria-expanded={Boolean(editor)}
        onPointerDown={() => { wasOpen.current = Boolean(editor) }}
        onClick={(event) => {
          if (event.detail && wasOpen.current) event.stopPropagation()
          else if (!event.detail || activation === 'single') beginEditing(event)
        }}
        onDoubleClick={activation === 'double' ? beginEditing : undefined}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown') return
          event.preventDefault()
          beginEditing(event)
        }}
      >
        {!iconOnly && (
          <>
            <Link2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{summary}</span>
          </>
        )}
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </button>

      {editor && (
        <CellPopover anchor={editor.anchor} label={title} className="w-96" onCancel={() => setEditor(undefined)}>
          <Command label={title} loop shouldFilter={false}>
            <CommandInput ref={input} autoFocus value={query} onValueChange={setQuery}
              placeholder={t('relationPicker.search')} className="h-10 min-w-0"
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation()
              }} />
            {selected.length > 0 && !childPageId && (
              <div className="flex max-h-20 flex-wrap gap-1 overflow-y-auto px-2 pt-2"
                onKeyDown={(event) => event.stopPropagation()}>
                {selected.map((id) => {
                  const option = byId.get(id)
                  if (!option) return null
                  const name = optionName(option)
                  return (
                    <button key={id} type="button" disabled={changed} onClick={() => choose(id)}
                      aria-label={t('relationPicker.unlink', { name })}
                      className="flex min-h-6 min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-1.5 text-xs hover:bg-foreground/10">
                      <span className="truncate">{name}</span>
                      <X className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                    </button>
                  )
                })}
              </div>
            )}
            <div className="truncate px-3 pt-2 text-xs text-muted-foreground">
              {repositoryLabel || t(pageError ? 'repoSettings.relationUnavailable' : 'relationPicker.targetLoading')}
            </div>
            <CommandList label={title} aria-multiselectable={!childPageId}
              className="max-h-60 overscroll-contain" data-testid="library-relation-options">
              {loading && options.length === 0 ? (
                <div className="flex items-center justify-center gap-2 px-3 py-5 text-sm text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                  {t('common.loading')}
                </div>
              ) : filteredOptions.length > 0 ? filteredOptions.map((option) => {
                const checked = checkedIds.has(option.id)
                return (
                  <CommandItem key={option.id} value={option.id} aria-checked={checked}
                    disabled={changed} onSelect={() => choose(option.id)}
                    className="min-h-10 cursor-pointer gap-2 rounded-md px-2 md:min-h-9">
                    <span className="flex-1 truncate text-sm" title={optionName(option)}>{optionName(option)}</span>
                    <span className="max-w-[35%] truncate font-mono text-2xs text-muted-foreground" title={option.id}>{option.id}</span>
                    <Check className={`size-4 shrink-0 text-primary ${checked ? '' : 'invisible'}`} aria-hidden />
                  </CommandItem>
                )
              }) : !pageError && (
                <div className="px-3 py-5 text-center text-sm text-muted-foreground">{t('relationPicker.noResults')}</div>
              )}
            </CommandList>
          </Command>
          {changed ? (
            <p className="px-3 py-2 text-sm text-destructive" role="alert">{t('recordContext.conflict')}</p>
          ) : pageError || selectedLoadFailed ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
              <span>{pageError ?? t('relationPicker.loadFailed')}</span>
              <Button type="button" size="sm" onClick={() => {
                if (pageError) void loadPage()
                if (selectedLoadFailed) void loadSelected()
              }}>
                <RefreshCw aria-hidden="true" />
                {t('common.retry')}
              </Button>
            </div>
          ) : null}

          {nextPage ? (
            <Button type="button" size="sm" variant="ghost" className="w-full" disabled={loading} onClick={() => void loadPage(nextPage)}>
              {loading ? t('common.loading') : t('relationPicker.loadMore')}
            </Button>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-1 border-t border-border p-1.5">
            {selected.length > 0 && (
              <Button type="button" size="sm" variant="ghost" className="mr-auto text-xs text-muted-foreground"
                onClick={() => setSelected([])} disabled={changed}>
                {t(childPageId ? 'workflow.noParent' : 'recordContext.clearLinks')}
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditor(undefined)}>
              {t('common.cancel')}
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={save} disabled={saveDisabled}>
              {childPageId ? t('common.save') : t('relationPicker.save', { count: selected.length })}
            </Button>
          </div>
        </CellPopover>
      )}
    </>
  )
}
