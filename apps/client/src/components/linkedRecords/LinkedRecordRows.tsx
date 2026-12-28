import { ArrowDownLeft } from 'lucide-react'
import { useI18n } from '../../i18n'
import { linkedGroupLabel, type LinkedGroup } from '../../lib/linkedRecords/linkedRows'
import type { RecordLink } from '../../lib/recordsApi'
import { DataLink } from '../DataLink'
import { LinkStatusBadge } from './LinkStatusBadge'

export function LinkedRecordChips({ org, links, onOpen, compact }: {
  org: string
  links: RecordLink[]
  onOpen: () => void
  compact?: boolean
}) {
  const { t, formatCount } = useI18n()
  const shown = compact ? 1 : 2
  const rest = links.length - shown
  const more = rest > 0 ? t('linkedRecords.more', { count: formatCount(rest) }) : ''
  return (
    <div className={`flex min-w-0 items-center gap-1.5 ${compact ? '' : 'flex-wrap'}`}>
      {links.slice(0, shown).map((link) => link.name === null ? (
        <span key={link.dataId} className="truncate text-sm text-muted-foreground">{t('repoSettings.relationUnavailable')}</span>
      ) : (
        <DataLink key={link.dataId} databaseId={`${org}/${link.repo}`} recordId={link.dataId} title={link.name}
          className="flex min-h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/40 px-1.5 text-sm hover:bg-muted hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <span className="truncate">{link.name || t('common.untitled')}</span>
          {!compact && link.details?.status && <LinkStatusBadge status={link.details.status} />}
        </DataLink>
      ))}
      {links.length > 1 && (
        <button type="button" onClick={onOpen} aria-label={compact ? more : undefined}
          className="min-h-6 shrink-0 whitespace-nowrap rounded-md px-1.5 text-sm font-medium text-primary hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
          {compact ? `+${formatCount(rest)}` : <>{more && `${more} · `}{t('linkedRecords.openList')}</>}
        </button>
      )}
    </div>
  )
}

/** The reverse side of each relation, listed like any other property. */
export function LinkedRecordRows({ org, groups, rowClassName, onOpen }: {
  org: string
  groups: LinkedGroup[]
  rowClassName: string
  onOpen: (groupKey: string) => void
}) {
  const { t } = useI18n()
  return groups.map((group) => {
    const label = linkedGroupLabel(group, t)
    return (
      <div key={group.key} className={rowClassName} data-testid="linked-record-row">
        <span className="flex min-w-0 items-center gap-1 pt-0.5 text-sm text-muted-foreground" title={label}>
          <ArrowDownLeft className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
        </span>
        <LinkedRecordChips org={org} links={group.links} onOpen={() => onOpen(group.key)} />
      </div>
    )
  })
}
