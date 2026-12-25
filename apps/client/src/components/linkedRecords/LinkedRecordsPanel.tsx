import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { Maximize2, Minimize2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import { collator } from '../../i18n/format'
import { linkSections, type LinkSort } from '../../lib/linkedRecords/linkedRows'
import type { RecordLink } from '../../lib/recordsApi'
import { DataLink } from '../DataLink'
import { LinkStatusBadge } from './LinkStatusBadge'

const control = 'h-8 rounded-md border border-border bg-background px-2 text-sm'

/** A table of linked records beside the page they belong to. */
export function LinkedRecordsPanel({ org, title, recordName, links, truncated, onClose }: {
  org: string
  title: string
  recordName: string
  links: RecordLink[]
  truncated: boolean
  onClose: () => void
}) {
  const { t, locale, formatCount } = useI18n()
  const hasParent = links.some((link) => link.details?.parent)
  const [status, setStatus] = useState('')
  const [sort, setSort] = useState<LinkSort>('status')
  const [grouped, setGrouped] = useState(true)
  const [wide, setWide] = useState(false)
  const statuses = [...new Map(
    links.flatMap((link) => link.details?.status ? [[link.details.status.name, link.details.status]] : []),
  ).values()].sort((left, right) => left.index - right.index)
  const compare = collator(locale).compare
  const sections = linkSections(links, { status, sort, byParent: hasParent && grouped }, compare)
  const FullScreen = wide ? Minimize2 : Maximize2
  const fullScreenLabel = wide ? t('linkedRecords.exitFullScreen') : t('linkedRecords.fullScreen')
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent data-testid="linked-records-panel"
        className={`left-auto right-0 top-0 flex h-[100dvh] max-w-full translate-x-0 translate-y-0 flex-col gap-3 overflow-hidden rounded-none border-y-0 border-r-0 p-0 data-[state=open]:zoom-in-100 ${wide ? 'sm:max-w-full' : 'sm:max-w-2xl'}`}>
        <DialogHeader className="min-w-0 shrink-0 border-b border-border px-5 py-4 pr-20 text-left">
          <DialogTitle className="truncate">{title} · {formatCount(links.length)}</DialogTitle>
          <DialogDescription className="truncate">{recordName || t('common.untitled')}</DialogDescription>
        </DialogHeader>
        <button type="button" aria-label={fullScreenLabel} title={fullScreenLabel} onClick={() => setWide(!wide)}
          className="absolute right-11 top-3 hidden size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:flex">
          <FullScreen className="size-3.5" aria-hidden />
        </button>
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-5">
          {statuses.length > 0 && (
            <select className={control} aria-label={t('linkedRecords.status')} value={status}
              onChange={(event) => setStatus(event.target.value)}>
              <option value="">{t('linkedRecords.allStatuses')}</option>
              {statuses.map((option) => <option key={option.name} value={option.name}>{option.name}</option>)}
            </select>
          )}
          <select className={control} aria-label={t('linkedRecords.sort')} value={sort}
            onChange={(event) => setSort(event.target.value as LinkSort)}>
            <option value="status">{t('linkedRecords.sortStatus')}</option>
            <option value="name">{t('linkedRecords.sortName')}</option>
          </select>
          {hasParent && (
            <label className="flex h-8 items-center gap-1.5 text-sm">
              <input type="checkbox" checked={grouped} onChange={(event) => setGrouped(event.target.checked)} />
              {t('linkedRecords.groupByParent')}
            </label>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
          <table className="w-full min-w-[30rem] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">{t('linkedRecords.name')}</th>
                <th className="py-1.5 pr-3 font-medium">{t('linkedRecords.status')}</th>
                <th className="py-1.5 font-medium">{t('linkedRecords.dependsOn')}</th>
              </tr>
            </thead>
            {sections.map((section) => (
              <tbody key={section.parent ?? 'all'}>
                {section.parent !== null && (
                  <tr className="border-b border-border bg-muted/50">
                    <th colSpan={3} scope="rowgroup" className="px-2 py-1.5 text-left font-semibold">
                      {section.parent || t('linkedRecords.noParent')}
                    </th>
                  </tr>
                )}
                {section.rows.map((link) => (
                  <tr key={`${link.databaseId}:${link.propertyId}:${link.dataId}`} className="border-b border-border align-top">
                    <td className="py-2 pr-3">
                      {link.name === null ? (
                        <span className="text-muted-foreground">{t('repoSettings.relationUnavailable')}</span>
                      ) : (
                        <DataLink databaseId={`${org}/${link.repo}`} recordId={link.dataId} onClick={onClose}
                          className="rounded font-medium hover:underline">
                          {link.name || t('common.untitled')}
                        </DataLink>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {link.details?.status ? <LinkStatusBadge status={link.details.status} /> : '—'}
                    </td>
                    <td className="py-2 text-muted-foreground">
                      {link.details?.blockedBy.map((record) => record.name).join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
          {sections.length === 0 && <p className="py-5 text-center text-sm text-muted-foreground">{t('linkedRecords.empty')}</p>}
          {truncated && <p className="pt-3 text-xs text-muted-foreground">{t('linkedRecords.truncated')}</p>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
