import { ArrowDownLeft } from 'lucide-react'
import { useI18n } from '../../i18n'
import { linkedGroupLabel, type LinkedGroup } from '../../lib/linkedRecords/linkedRows'
import { DataLink } from '../DataLink'
import { LinkStatusBadge } from './LinkStatusBadge'

/** How many records a row names before the rest go behind the table. */
const SHOWN = 2

/** The reverse side of each relation, listed like any other property. */
export function LinkedRecordRows({ org, groups, rowClassName, onOpen }: {
  org: string
  groups: LinkedGroup[]
  rowClassName: string
  onOpen: (groupKey: string) => void
}) {
  const { t, formatCount } = useI18n()
  return groups.map((group) => {
    const label = linkedGroupLabel(group, t)
    const rest = group.links.length - SHOWN
    return (
      <div key={group.key} className={rowClassName} data-testid="linked-record-row">
        <span className="flex min-w-0 items-center gap-1 pt-0.5 text-sm text-muted-foreground" title={label}>
          <ArrowDownLeft className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {group.links.slice(0, SHOWN).map((link) => link.name !== null && (
            <DataLink key={link.dataId} databaseId={`${org}/${link.repo}`} recordId={link.dataId}
              className="flex min-h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/40 px-1.5 text-sm hover:bg-muted">
              <span className="truncate">{link.name || t('common.untitled')}</span>
              {link.details?.status && <LinkStatusBadge status={link.details.status} />}
            </DataLink>
          ))}
          {group.links.length > 1 && (
            <button type="button" onClick={() => onOpen(group.key)}
              className="min-h-6 whitespace-nowrap rounded-md px-1.5 text-sm font-medium text-primary hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
              {rest > 0 && `${t('linkedRecords.more', { count: formatCount(rest) })} · `}{t('linkedRecords.openList')}
            </button>
          )}
        </div>
      </div>
    )
  })
}
