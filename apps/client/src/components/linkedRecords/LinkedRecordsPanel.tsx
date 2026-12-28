import { useRef, useState, type ReactNode } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { ChevronDown, Maximize2, Minimize2 } from 'lucide-react'
import { useI18n } from '../../i18n'
import { collator } from '../../i18n/format'
import { linkSections, type LinkSort } from '../../lib/linkedRecords/linkedRows'
import type { RecordLink, RecordLinkDetails } from '../../lib/recordsApi'
import { useIsMobileViewport } from '../../lib/ui/useIsMobileViewport'
import { DataLink } from '../DataLink'
import { TableSelect } from '../libraryTable/TableSelect'
import { LinkStatusBadge } from './LinkStatusBadge'

const control = 'h-10 px-3 text-base md:h-8 md:px-2 md:text-sm'

function linkKey(link: RecordLink) {
  return `${link.databaseId}:${link.propertyId}:${link.dataId}`
}

function MobileLinkedRecord({ details, children }: { details?: RecordLinkDetails; children: ReactNode }) {
  const { t, formatCount } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const blockedBy = details?.blockedBy ?? []
  return (
    <li className="border-b border-border">
      <div className="relative py-3">
        <div className="text-[15px] leading-[1.5]">{children}</div>
        {(details?.status || blockedBy.length > 0) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            {details?.status && <LinkStatusBadge status={details.status} />}
            {blockedBy.length > 0 && (
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
                className="relative -my-1.5 flex min-h-10 items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                {t('linkedRecords.dependencyCount', { count: formatCount(blockedBy.length) })}
                <ChevronDown className={`size-3.5 ${expanded ? 'rotate-180' : ''}`} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
      {expanded && blockedBy.length > 0 && (
        <ul className="mb-3 space-y-1.5 border-l-2 border-border pl-3 text-sm text-muted-foreground">
          {blockedBy.map((record) => <li key={record.dataId}>{record.name || t('common.untitled')}</li>)}
        </ul>
      )}
    </li>
  )
}

/** Linked records beside the page they belong to. */
export function LinkedRecordsPanel({ org, title, recordName, links, truncated, onClose }: {
  org: string
  title: string
  recordName: string
  links: RecordLink[]
  truncated: boolean
  onClose: () => void
}) {
  const { t, locale, formatCount } = useI18n()
  const mobile = useIsMobileViewport()
  const titleRef = useRef<HTMLHeadingElement>(null)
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
  const linkName = (link: RecordLink) => link.name === null ? (
    <span className="text-muted-foreground">{t('repoSettings.relationUnavailable')}</span>
  ) : (
    <DataLink databaseId={`${org}/${link.repo}`} recordId={link.dataId} onClick={onClose}
      className={`rounded font-medium hover:underline ${mobile ? 'block after:absolute after:inset-0' : ''}`}>
      {link.name || t('common.untitled')}
    </DataLink>
  )
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent data-testid="linked-records-panel"
        onOpenAutoFocus={(event) => {
          if (mobile && titleRef.current) {
            event.preventDefault()
            titleRef.current.focus()
          }
        }}
        className={`left-auto right-0 top-[env(safe-area-inset-top)] flex h-[100dvh] max-w-full translate-x-0 translate-y-0 flex-col gap-3 overflow-hidden rounded-none border-y-0 border-r-0 p-0 data-[state=open]:zoom-in-100 md:top-0 ${wide ? 'md:max-w-full' : 'md:max-w-2xl'}`}>
        <DialogHeader className="min-w-0 shrink-0 border-b border-border px-5 py-4 pr-12 text-left md:pr-20">
          <DialogTitle ref={titleRef} tabIndex={-1} className="truncate outline-none">{title} · {formatCount(links.length)}</DialogTitle>
          <DialogDescription className="truncate">{recordName || t('common.untitled')}</DialogDescription>
        </DialogHeader>
        <button type="button" aria-label={fullScreenLabel} title={fullScreenLabel} onClick={() => setWide(!wide)}
          className="absolute right-11 top-3 hidden size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:flex">
          <FullScreen className="size-3.5" aria-hidden />
        </button>
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-5">
          {statuses.length > 0 && (
            <TableSelect label={t('linkedRecords.status')} value={status} onChange={setStatus}
              className={`${control} flex-[3] md:max-w-44`}
              options={[
                { value: '', label: t('linkedRecords.allStatuses') },
                ...statuses.map(({ name }) => ({ value: name, label: name })),
              ]}
            />
          )}
          <TableSelect<LinkSort> label={t('linkedRecords.sort')} value={sort} onChange={setSort}
            className={`${control} flex-[2] md:max-w-32`}
            options={[
              { value: 'status', label: t('linkedRecords.sortStatus') },
              { value: 'name', label: t('linkedRecords.sortName') },
            ]}
          />
          {hasParent && (
            <label className="flex h-8 w-full items-center gap-1.5 text-sm md:w-auto">
              <input type="checkbox" checked={grouped} onChange={(event) => setGrouped(event.target.checked)} />
              {t('linkedRecords.groupByParent')}
            </label>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
          {mobile ? sections.map((section) => (
            <section key={section.parent ?? 'all'} className="wrap-anywhere">
              {section.parent !== null && (
                <h3 className="bg-muted/50 px-2 py-1.5 text-sm font-semibold">
                  {section.parent || t('linkedRecords.noParent')}
                </h3>
              )}
              <ul>
                {section.rows.map((link) => (
                  <MobileLinkedRecord key={linkKey(link)} details={link.details}>
                    {linkName(link)}
                  </MobileLinkedRecord>
                ))}
              </ul>
            </section>
          )) : (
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
                    <tr key={linkKey(link)} className="border-b border-border align-top">
                      <td className="py-2 pr-3">{linkName(link)}</td>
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
          )}
          {sections.length === 0 && <p className="py-5 text-center text-sm text-muted-foreground">{t('linkedRecords.empty')}</p>}
          {truncated && <p className="pt-3 text-xs text-muted-foreground">{t('linkedRecords.truncated')}</p>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
