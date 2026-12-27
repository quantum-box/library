import { useState } from 'react'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@tachyon-sdk/native-ui'
import { X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { propertyDefault } from '../../lib/databaseViews/conditions'
import { canBulkEdit } from '../../lib/libraryTable/bulkEdit'
import { clearedPropertyValue, parseEditablePropertyValue } from '../../lib/libraryTable/libraryPropertyInput'
import type { LibraryRelationRecordLoader } from '../../lib/libraryTable/relationRecords'
import type { LibraryProperty, LibraryDataItem, LibraryPropertyDataValue } from '../../lib/recordsApi'
import { LibraryRelationEditor } from './LibraryRelationEditor'
import { TableSelect } from './TableSelect'

import type { useBulkSelection } from './useBulkSelection'

type Row = LibraryDataItem
function ValueEditor({ field, loader, value, change }: {
  field: LibraryProperty, loader: LibraryRelationRecordLoader, value?: LibraryPropertyDataValue, change: (v?: LibraryPropertyDataValue) => void
}) {
  const { t } = useI18n()
  const options = field.meta?.options ?? []
  if (field.typ === 'Relation' && field.meta?.databaseId) return (
    <div className="rounded-md border border-border p-1.5">
      <LibraryRelationEditor key={field.id} loader={loader} propertyName={field.displayName || field.name}
        propertyId={field.id} databaseId={field.meta.databaseId} value={value?.dataIds ?? []}
        activation="single" onCommit={(dataIds) => change(dataIds.length ? { dataIds } : undefined)} />
    </div>
  )
  if (field.typ === 'MultiSelect') return (
    <div className="max-h-40 overflow-auto">
      {options.map((o) => (
        <label key={o.id} className="flex cursor-pointer items-center gap-2 rounded p-1.5 text-sm hover:bg-muted">
          <input type="checkbox" checked={value?.optionIds?.includes(o.id) ?? false} onChange={(e) => {
            const ids = value?.optionIds ?? []
            const optionIds = e.target.checked ? [...ids, o.id] : ids.filter((id) => id !== o.id)
            change(optionIds.length ? { optionIds } : undefined)
          }} />
          <span className="truncate">{o.name}</span>
        </label>
      ))}
    </div>
  )
  if (field.typ === 'Date') return (
    <Input aria-label={t('viewRule.value')} type={field.meta?.includeTime ? 'datetime-local' : 'date'}
      onChange={(e) => change(e.target.value ? parseEditablePropertyValue(field, e.target.value) ?? undefined : undefined)} />
  )
  return (
    <TableSelect label={t('viewRule.value')}
      value={value?.optionId ?? value?.member ?? String(value?.boolean ?? '')}
      options={[{ value: '', label: t('viewRule.value') }, ...(field.typ === 'Boolean'
        ? [{ value: 'true', label: t('common.yes') }, { value: 'false', label: t('common.no') }]
        : options.map((o) => ({ value: o.id, label: o.name || o.id })))]}
      onChange={(id) => change(id ? propertyDefault(field, id) : undefined)} />
  )
}

export function BulkEditBar({ bulk, items, fields, loader }: {
  bulk: ReturnType<typeof useBulkSelection>, items: Row[], fields: LibraryProperty[], loader: LibraryRelationRecordLoader
}) {
  const { t, formatCount } = useI18n()
  const [open, setOpen] = useState(false)
  const [id, setId] = useState('')
  const [value, setValue] = useState<LibraryPropertyDataValue>()
  const [clear, setClear] = useState(false)
  const { selection, progress, report, locked, busy } = bulk
  const valid = fields.filter(canBulkEdit)
  const field = valid.find((p) => p.id === id)
  const next = clear && field ? clearedPropertyValue(field) : value
  if (!selection) return null
  const n = formatCount(selection.size)
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs">
      {busy ? <>
        <span role="status">{t('common.saving')} {formatCount(progress ?? 0)} / {n}</span>
        <progress className="h-1.5 w-24" max={selection.size} value={progress} />
        <Button size="sm" variant="ghost" onClick={bulk.stop}>{t('bulk.stop')}</Button>
      </> : <>
        <span className="font-medium tabular-nums">{t('bulk.selected', { n })}</span>
        <Button type="button" size="sm" variant="ghost" disabled={locked || !items.length}
          onClick={() => bulk.select(items)}>{t('bulk.all')}</Button>
        {selection.size > 0 && <>
          <Button type="button" size="sm" variant="ghost" onClick={() => bulk.select([])}>{t('bulk.clear')}</Button>
          <Button type="button" size="sm" disabled={locked}
            onClick={() => { setId(''); setClear(false); setValue(undefined); setOpen(true) }}>
            {t('common.edit')}
          </Button>
        </>}
        <button type="button" className="ml-auto rounded p-1 hover:bg-muted" aria-label={t('common.close')} onClick={bulk.close}>
          <X className="size-4" aria-hidden />
        </button>
        {report && <div className="w-full px-0.5 pb-1" role="status">
          {t('bulk.saved', { n: formatCount(report.saved.length) })}
          {report.skipped.length > 0 && <span className="ml-3">{t('bulk.unchanged', { n: formatCount(report.skipped.length) })}</span>}
          {report.remaining.length > 0 && <span className="ml-3">{t('bulk.remaining', { n: formatCount(report.remaining.length) })}</span>}
          {report.failed.length > 0 && <details className="mt-1 text-destructive">
            <summary className="cursor-pointer">{t('bulk.failed', { n: formatCount(report.failed.length) })}</summary>
            <ul className="max-h-28 overflow-auto">
              {report.failed.map(({ item, conflict }) => (
                <li key={item.id}>{item.name} {conflict && t('recordContext.conflict')}</li>
              ))}
            </ul>
          </details>}
        </div>}
      </>}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('bulk.title')}</DialogTitle>
            <DialogDescription>{field ? t('bulk.prompt', { n, field: field.displayName || field.name }) : t('bulk.selected', { n })}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-24 overflow-y-auto rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            {[...selection.values()].map((row) => <li className="truncate py-0.5" key={row.id}>{row.name}</li>)}
          </ul>
          <TableSelect label={t('repoSettings.property')} value={id} onChange={(key) => { setId(key); setValue(undefined); setClear(false) }}
            options={[{ value: '', label: t('repoSettings.property') }, ...valid.map((p) => ({ value: p.id, label: p.displayName || p.name }))]} />
          {field && <>
            {!clear && <ValueEditor key={field.id} field={field} value={value} change={setValue} loader={loader} />}
            {clearedPropertyValue(field) && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={clear} onChange={(e) => { setClear(e.target.checked); setValue(undefined) }} />
              {t('libraryTable.clearValue')}
            </label>}
          </>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
            <Button type="button" disabled={!next || !field || locked || selection.size === 0} onClick={() => {
              if (!field || !next) return
              setOpen(false)
              void bulk.submit(field, next)
            }}>{t('bulk.replace')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
