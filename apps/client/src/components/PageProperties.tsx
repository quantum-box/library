import { useMemo, useRef, useState } from 'react'
import { ChevronRight, Clock3, Paperclip, UserRound } from 'lucide-react'
import { appKitConfig, namespacedKey } from '../app/kitConfig'
import { useI18n } from '../i18n'
import type { LibraryDataItem, LibraryProperty } from '../lib/recordsApi'
import { isStatusField, isOwnerField } from '../lib/databaseViews/presentation'
import { LibraryPropertyEditableCell } from '../lib/libraryTable/libraryPropertyEditableCell'
import { createLibraryRelationRecordLoader } from '../lib/libraryTable/relationRecords'
import { FileChip } from './files/FileChip'
import type { FileAttachment } from './files/types'
import type { LibraryRepoTarget } from '../lib/libraryTable/libraryDataCrud'
import { getLibraryDataPropertyValue } from '../lib/libraryTable/libraryPropertyFormat'
import { incomingGroups, linkedGroupLabel } from '../lib/linkedRecords/linkedRows'
import { useLinkedRecords } from '../lib/linkedRecords/useLinkedRecords'
import { LinkedRecordRows } from './linkedRecords/LinkedRecordRows'
import { LinkedRecordsPanel } from './linkedRecords/LinkedRecordsPanel'

const action = 'inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'
const row = '-mx-2 grid min-h-9 grid-cols-[minmax(0,112px)_minmax(0,1fr)] items-start gap-3 rounded px-2 py-1.5 hover:bg-muted/40 sm:grid-cols-[132px_minmax(0,1fr)]'

export function PageProperties({
  repository, target, item, properties, attachments, confirmed, compact, onSave, onAttach, onPreview,
}: {
  repository: string
  target?: LibraryRepoTarget
  item: LibraryDataItem
  properties: LibraryProperty[]
  attachments: FileAttachment[]
  confirmed: boolean
  compact: boolean
  onSave: (item: LibraryDataItem, property: LibraryProperty, baseVersion?: string) => void
  onAttach: (files: FileList) => void
  onPreview: (file: FileAttachment) => void
}) {
  const { t, formatCount, formatDate } = useI18n()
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
  const pinned = compact ? properties.filter((p) => p === status || p === owner) : []
  const details = properties.filter((p) => !pinned.includes(p))
  const expanded = !compact || open
  const updated = item.updatedAt
    ? formatDate(item.updatedAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : t('home.time.recently')
  const cell = (property: LibraryProperty) => (
    <LibraryPropertyEditableCell item={item} property={property} disabled={!confirmed}
      activation="single" relationLoader={relationLoader} onCommit={(next, baseVersion) => onSave(next, property, baseVersion)} />
  )
  const linked = useLinkedRecords(target, item.id, item.recordVersion)
  const groups = linked ? incomingGroups(linked.links) : []
  // Either an incoming group, or an outgoing property of this record.
  const [listed, setListed] = useState<{ record: string; group?: string; property?: string }>()
  const listedGroup = groups.find((group) => group.key === listed?.group)
  const listedProperty = properties.find((property) => property.id === listed?.property)
  const listedLinks = listedGroup?.links
    ?? (listedProperty && linked?.links.filter((link) => !link.incoming && link.propertyId === listedProperty.id))
  const listedTitle = listedGroup
    ? linkedGroupLabel(listedGroup, t)
    : listedProperty?.displayName ?? listedProperty?.name
  const openList = (property: LibraryProperty) => {
    if (!linked || (getLibraryDataPropertyValue(item, property.id)?.dataIds?.length ?? 0) < 2) return null
    return (
      <button type="button" onClick={() => setListed({ record: item.id, property: property.id })}
        className="min-h-6 shrink-0 whitespace-nowrap rounded-md px-1.5 text-sm font-medium text-primary hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
        {t('linkedRecords.openList')}
      </button>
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
        <div className="-mx-1 flex flex-wrap items-center gap-x-1 gap-y-1" data-testid="data-page-summary">
          {[status, owner].map((property) => property && (
            <div key={property.id} className="flex min-h-8 min-w-0 max-w-[46%] items-center gap-1.5 rounded px-1.5 hover:bg-muted sm:max-w-52"
              title={property.displayName || property.name}>
              {property === owner && <UserRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
              <div className="min-w-0 has-[input]:w-36">{cell(property)}</div>
            </div>
          ))}
          {pinned.length > 0 && <span className="mx-1 hidden h-4 border-l border-border sm:block" aria-hidden />}
          <button type="button" data-testid="data-page-toggle-properties" className={action}
            aria-expanded={expanded} aria-controls="data-page-details" onClick={toggle}>
            <ChevronRight className={`size-3.5 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`} aria-hidden />
            {t('viewSettings.properties')}
          </button>
          {attach}
        </div>
      )}
      <div id="data-page-details" hidden={!expanded} className={compact ? 'mt-2 space-y-0.5 border-y border-border/70 py-2' : 'space-y-0.5'}>
        {details.map((property) => (
          <div key={property.id} className={row}>
            <span className="truncate pt-0.5 text-sm text-muted-foreground" title={property.displayName ?? property.name}>
              {property.displayName ?? property.name}
            </span>
            {linked && openList(property) ? (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">{cell(property)}{openList(property)}</div>
            ) : cell(property)}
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
