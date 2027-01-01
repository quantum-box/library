import { useMemo, useRef, useState } from 'react'
import { Button, Popover, PopoverContent, PopoverTrigger } from '@tachyon-sdk/native-ui'
import { ChevronRight, Clock3, Paperclip, SlidersHorizontal, UserRound } from 'lucide-react'
import { appKitConfig, namespacedKey } from '../app/kitConfig'
import { useI18n } from '../i18n'
import type { LibraryDataItem, LibraryProperty } from '../lib/recordsApi'
import { isStatusField, isOwnerField } from '../lib/databaseViews/presentation'
import { LibraryPropertyEditableCell } from '../lib/libraryTable/libraryPropertyEditableCell'
import { createLibraryRelationRecordLoader } from '../lib/libraryTable/relationRecords'
import { FileChip } from './files/FileChip'
import type { FileAttachment } from './files/types'
import type { SavePropertyOption } from '../lib/libraryTable/propertyDrafts'
import type { LibraryRepoTarget } from '../lib/libraryTable/libraryDataCrud'
import { getLibraryDataPropertyValue } from '../lib/libraryTable/libraryPropertyFormat'
import { incomingGroups, linkedGroupLabel } from '../lib/linkedRecords/linkedRows'
import { useLinkedRecords } from '../lib/linkedRecords/useLinkedRecords'
import { LinkedRecordChips, LinkedRecordRows } from './linkedRecords/LinkedRecordRows'
import { LinkedRecordsPanel } from './linkedRecords/LinkedRecordsPanel'

const action = 'inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'
const row = '-mx-2 grid min-h-9 grid-cols-[minmax(0,112px)_minmax(0,1fr)] items-start gap-3 rounded px-2 py-1.5 hover:bg-muted/40 sm:grid-cols-[132px_minmax(0,1fr)]'

function readSummary(key: string): string[] | undefined {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) return ids
  } catch { /* Use the default summary. */ }
}

function SummarySettings({ properties, selected, onChange }: {
  properties: LibraryProperty[]
  selected: string[]
  onChange: (ids?: string[]) => void
}) {
  const { t } = useI18n()
  const title = t('viewSettings.compactProperties')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={action} aria-label={title} title={title}>
          <SlidersHorizontal className="size-3.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={title} collisionPadding={8}
        className="w-64 max-w-[calc(100vw-1rem)] overflow-hidden p-1.5">
        <div className="flex items-center justify-between gap-1 pl-2">
          <span className="text-xs font-medium text-muted-foreground">{title}</span>
          <Button type="button" variant="ghost" size="sm" className="text-xs" onClick={() => onChange()}>
            {t('common.reset')}
          </Button>
        </div>
        <div className="max-h-[min(18rem,50dvh)] overflow-y-auto">
          {properties.map((property) => (
            <label key={property.id} className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-2 text-sm hover:bg-muted">
              <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected.includes(property.id)}
                onChange={(event) => onChange(event.target.checked
                  ? [...selected, property.id] : selected.filter((id) => id !== property.id))} />
              <span className="truncate">{property.displayName || property.name}</span>
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function PageProperties({
  repository, target, item, properties, attachments, confirmed, compact, onSave, onSaveOption, onAttach, onPreview,
}: {
  repository: string
  target?: LibraryRepoTarget
  item: LibraryDataItem
  properties: LibraryProperty[]
  attachments: FileAttachment[]
  confirmed: boolean
  compact: boolean
  onSave: (item: LibraryDataItem, property: LibraryProperty, baseVersion?: string) => void
  /** Absent while options cannot be added or renamed. */
  onSaveOption?: SavePropertyOption
  onAttach: (files: FileList) => void
  onPreview: (file: FileAttachment) => void
}) {
  const { t, tPlural, formatCount, formatDate } = useI18n()
  const relationLoader = useMemo(() => createLibraryRelationRecordLoader(), [])
  const input = useRef<HTMLInputElement>(null)
  const key = namespacedKey(appKitConfig.storage.pagePropertiesKeyPrefix, repository)
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(key) === 'open' } catch { return false }
  })
  const toggle = () => {
    setOpen(!open)
    try { localStorage.setItem(key, open ? 'closed' : 'open') } catch { /* Session only. */ }
  }
  const status = properties.find(isStatusField)
  const owner = properties.find(isOwnerField)
  const expanded = !compact || open
  const summaryKey = namespacedKey(appKitConfig.storage.pagePropertiesKeyPrefix, `summary:${repository}`)
  const [custom, setCustom] = useState(() => readSummary(summaryKey))
  const changeSummary = (ids?: string[]) => {
    setCustom(ids)
    try {
      if (ids) localStorage.setItem(summaryKey, JSON.stringify(ids))
      else localStorage.removeItem(summaryKey)
    } catch { /* Session only. */ }
  }
  const primary = [status, owner].filter((p): p is LibraryProperty => Boolean(p))
  const selected = custom ?? properties.filter((p) => primary.includes(p) ||
    ((p.typ === 'Relation' || p.typ === 'Parent') && getLibraryDataPropertyValue(item, p.id)?.dataIds?.length)
  ).map((p) => p.id)
  // Expanded pages give each relation its full row, with no duplicate links.
  const pinned = compact ? primary.filter((p) => expanded || selected.includes(p.id)) : []
  const extra = expanded ? [] : properties.filter((p) => !primary.includes(p) && selected.includes(p.id))
  const details = properties.filter((p) => !pinned.includes(p) && !extra.includes(p))
  const updated = item.updatedAt
    ? formatDate(item.updatedAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : t('home.time.recently')
  const linked = useLinkedRecords(target, item.id, item.recordVersion)
  const groups = linked ? incomingGroups(linked.links) : []
  // The current selection can change before a refreshed links page arrives.
  // Only use a complete match, in the order stored on the record.
  const outgoing = (property: LibraryProperty) => {
    if (!linked || (property.typ !== 'Relation' && property.typ !== 'Parent')) return
    const value = getLibraryDataPropertyValue(item, property.id)
    if (!value?.dataIds?.length) return
    const databaseId = property.meta?.databaseId ?? value.databaseId
    const byId = new Map(linked.links.filter((link) => !link.incoming && link.propertyId === property.id
      && (!databaseId || link.databaseId === databaseId)).map((link) => [link.dataId, link]))
    const ids = [...new Set(value.dataIds)]
    const links = ids.flatMap((id) => byId.get(id) ?? [])
    return links.length === ids.length ? links : undefined
  }
  // Either an incoming group, or an outgoing property of this record.
  const [listed, setListed] = useState<{ record: string; group?: string; property?: string }>()
  const listedGroup = groups.find((group) => group.key === listed?.group)
  const listedProperty = properties.find((property) => property.id === listed?.property)
  const listedLinks = listedGroup?.links ?? (listedProperty && outgoing(listedProperty))
  const listedTitle = listedGroup
    ? linkedGroupLabel(listedGroup, t)
    : listedProperty?.displayName ?? listedProperty?.name
  const cell = (property: LibraryProperty, summary = false) => {
    const links = outgoing(property)
    return (
      <LibraryPropertyEditableCell item={item} property={property} disabled={!confirmed}
        surface={summary ? 'summary' : undefined}
        activation="single" relationLoader={relationLoader} onSaveOption={onSaveOption}
        onCommit={(next, baseVersion) => onSave(next, property, baseVersion)}
        relationPreview={target && links && <LinkedRecordChips org={target.org} links={links} compact={summary}
          onOpen={() => setListed({ record: item.id, property: property.id })} />} />
    )
  }
  const summaryField = (property: LibraryProperty) => {
    const label = property.displayName || property.name
    const short = primary.includes(property) && property.typ !== 'Relation' && property.typ !== 'Parent'
    return (
      <div key={property.id} title={label}
        className={`flex min-h-8 min-w-0 items-center gap-1.5 rounded px-1.5 hover:bg-muted ${short ? 'max-w-[46%] sm:max-w-52' : 'max-w-full sm:max-w-96'}`}>
        {property === owner && <UserRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        {!primary.includes(property) && (
          <span className="max-w-24 shrink-0 truncate text-xs text-muted-foreground">{label}</span>
        )}
        <div className="min-w-0 has-[input:not([type=checkbox])]:w-36">{cell(property, !expanded)}</div>
      </div>
    )
  }
  const attach = (
    <button type="button" className={action + ' disabled:opacity-50'} title={t('dataEditor.attachFile')}
      aria-label={t('dataEditor.attachFile')} disabled={!confirmed} onClick={() => input.current?.click()}>
      <Paperclip className="size-4" aria-hidden />
      {attachments.length > 0 ? formatCount(attachments.length) : <span className="max-sm:hidden">{t('detail.attach')}</span>}
    </button>
  )

  return (
    <section aria-labelledby="data-page-properties" className={compact ? 'mt-3' : 'mt-6'}>
      <h2 id="data-page-properties" className="sr-only">{t('viewSettings.properties')}</h2>
      <input ref={input} data-testid="record-attach-file" type="file" multiple disabled={!confirmed}
        accept={appKitConfig.attachments.acceptedTypes} className="hidden"
        onChange={(event) => {
          if (event.currentTarget.files) onAttach(event.currentTarget.files)
          event.currentTarget.value = ''
        }} />
      {compact && (
        <div className="-mx-1 flex flex-wrap items-center gap-1" data-testid="data-page-summary">
          {pinned.map(summaryField)}
          <div className="flex items-center gap-0.5">
            {pinned.length > 0 && <span className="mx-1 hidden h-4 border-l border-border sm:block" aria-hidden />}
            <button type="button" data-testid="data-page-toggle-properties" className={action}
              aria-expanded={expanded} aria-controls="data-page-details" onClick={toggle}>
              <ChevronRight className={`size-3.5 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`} aria-hidden />
              {t('viewSettings.properties')}
              {!expanded && details.length > 0 && ' '}
              {!expanded && details.length > 0 && (
                <span className="text-xs tabular-nums" data-testid="data-page-hidden-properties"
                  title={tPlural('dataEditor.hiddenProperties', details.length)}>
                  <span aria-hidden>+{formatCount(details.length)}</span>
                  <span className="sr-only">{tPlural('dataEditor.hiddenProperties', details.length)}</span>
                </span>
              )}
            </button>
            <SummarySettings properties={properties} selected={selected} onChange={changeSummary} />
            {attach}
          </div>
          {extra.length > 0 && (
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1">
              {extra.map(summaryField)}
            </div>
          )}
        </div>
      )}
      <div id="data-page-details" hidden={!expanded} className={compact ? 'mt-2 space-y-0.5 border-y border-border/70 py-2' : 'space-y-0.5'}>
        {details.map((property) => (
          <div key={property.id} className={row}>
            <span className="truncate pt-0.5 text-sm text-muted-foreground" title={property.displayName ?? property.name}>
              {property.displayName ?? property.name}
            </span>
            {/* Avoid title requests for relations inside a closed section. */}
            {(expanded || (property.typ !== 'Relation' && property.typ !== 'Parent')) && cell(property)}
          </div>
        ))}
        {!properties.length && !compact && <p className="py-1.5 text-sm text-muted-foreground">{t('dataEditor.noProperties')}</p>}
        <div className={row}>
          <span className="pt-0.5 text-sm text-muted-foreground">{t('table.column.updated')}</span>
          <span className="flex min-h-6 items-center gap-1.5 text-sm">
            <Clock3 className="size-3.5 text-muted-foreground" aria-hidden />{updated}
          </span>
        </div>
        {!compact && <div className={row}>
          <span className="pt-1 text-sm text-muted-foreground">{t('detail.attachments')}</span>
          <div>{attach}</div>
        </div>}
      </div>
      {/* Outside the collapsible block: a page opens with its linked records in view. */}
      {target && groups.length > 0 && (
        <div className="mt-2 space-y-0.5">
          <LinkedRecordRows org={target.org} groups={groups} rowClassName={row}
            onOpen={(group) => setListed({ record: item.id, group })} />
        </div>
      )}
      {target && linked && listed?.record === item.id && listedLinks && (
        <LinkedRecordsPanel org={target.org} title={listedTitle ?? ''} recordName={item.name}
          links={listedLinks} truncated={linked.truncated} onClose={() => setListed(undefined)} />
      )}
      {attachments.length > 0 && (
        <div className="mt-2 flex min-w-0 flex-wrap gap-2" data-testid="record-attachments">
          {attachments.map((file) => <FileChip key={file.id} file={file} onPreview={onPreview} />)}
        </div>
      )}
    </section>
  )
}
