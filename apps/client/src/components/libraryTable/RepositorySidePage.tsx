import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Expand, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { LibraryDataItem } from '../../lib/recordsApi'

export type RenderSidePage = (props: {
  dataId: string
  sideActions: ReactNode
  onBack: () => void
  onDeleted: () => void
}) => ReactNode

/** Keep the real editor and the current filtered table mounted together. */
export function RepositorySidePage({
  item, items, render, onClose, onChange, onExpand, onDeleted,
}: {
  item: LibraryDataItem
  items: LibraryDataItem[]
  render: RenderSidePage
  onClose: () => void
  onChange: (item: LibraryDataItem) => void
  onExpand: (item: LibraryDataItem) => void
  onDeleted: () => void
}) {
  const { t, formatCount } = useI18n()
  const ref = useRef<HTMLElement>(null)
  const index = items.findIndex((row) => row.id === item.id)
  const current = items[index] ?? item
  const previous = index > 0 ? items[index - 1] : null
  const next = index >= 0 ? items[index + 1] : null
  const button = 'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30'
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [item.id])

  const actions = (
    <div className="flex min-w-0 items-center gap-0.5">
      <button type="button" className={button} aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
        <X className="size-4" aria-hidden />
      </button>
      <button type="button" className={button} aria-label={t('libraryTable.openFull')} title={t('libraryTable.openFull')}
        onClick={() => onExpand(current)}>
        <Expand className="size-4" aria-hidden />
      </button>
      <div aria-hidden className="mx-1 h-4 border-l border-border" />
      <button type="button" className={button} disabled={!previous} aria-label={t('common.previous')} title={previous?.name}
        onClick={() => { if (previous) onChange(previous) }}>
        <ArrowUp className="size-4" aria-hidden />
      </button>
      <button type="button" className={button} disabled={!next} aria-label={t('common.next')} title={next?.name}
        onClick={() => { if (next) onChange(next) }}>
        <ArrowDown className="size-4" aria-hidden />
      </button>
      {index >= 0 && <span className="ml-1 truncate text-xs tabular-nums text-muted-foreground">
        {formatCount(index + 1)} / {formatCount(items.length)}
      </span>}
    </div>
  )

  return (
    <aside ref={ref} data-testid="repository-side-page" tabIndex={-1} aria-label={current.name}
      className="flex h-full min-w-0 w-full shrink-0 flex-col border-l border-border bg-background outline-none @min-[980px]/repo:w-[48%] @min-[980px]/repo:max-w-[720px]"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        if (!(event.target instanceof Element) || event.target.closest('input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]')) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}>
      {render({ dataId: item.id, sideActions: actions, onBack: onClose, onDeleted })}
    </aside>
  )
}
