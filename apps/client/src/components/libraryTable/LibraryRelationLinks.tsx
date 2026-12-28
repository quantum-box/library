import { Popover, PopoverContent, PopoverTrigger } from '@tachyon-sdk/native-ui'
import { Link2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import type { LibraryRelationRecordLoader, RelationRecordOption } from '../../lib/libraryTable/relationRecords'
import { DataLink } from '../DataLink'

interface Target {
  databaseId: string
  loader: LibraryRelationRecordLoader
}

const PAGE_SIZE = 20

/** Each visible reference resolves independently. A missing record must not
 * prevent its neighbours from opening. The screen loader shares lookups. */
function RelationLink({ databaseId, id, loader }: Target & { id: string }) {
  const { t } = useI18n()
  const [record, setRecord] = useState<RelationRecordOption | null>()
  useEffect(() => {
    let active = true
    void loader.loadSelected(databaseId, [id]).then(([option]) => {
      if (active) setRecord(option ?? null)
    }).catch(() => {
      if (active) setRecord(null)
    })
    return () => { active = false }
  }, [databaseId, id, loader])

  if (!record || record.unavailable) {
    return (
      <span className="block truncate text-sm text-muted-foreground">
        {t(record === undefined ? 'common.loading' : 'repoSettings.relationUnavailable')}
      </span>
    )
  }
  const name = record.name || t('common.untitled')
  if (!record.repository) return <span className="truncate text-sm">{name}</span>
  return (
    <DataLink databaseId={record.repository} recordId={record.id} title={name}
      onClick={(event) => event.stopPropagation()}
      className="flex min-h-8 min-w-0 max-w-full items-center gap-1 rounded px-1 text-sm text-primary hover:bg-muted hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6">
      <Link2 className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{name}</span>
    </DataLink>
  )
}

export function LibraryRelationLinks({ databaseId, loader, value, label, compact }: Target & {
  value: readonly string[]
  label: string
  compact: boolean
}) {
  const { t, formatCount } = useI18n()
  const [shown, setShown] = useState(PAGE_SIZE)
  const ids = [...new Set(value)]
  const limit = compact ? 1 : 2
  const remaining = ids.length - limit
  const link = (id: string) => (
    <RelationLink key={`${databaseId}:${id}`} databaseId={databaseId} id={id} loader={loader} />
  )
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className={`flex min-w-0 gap-1 ${compact ? '' : 'flex-wrap'}`}>
        {ids.slice(0, limit).map(link)}
      </div>
      {remaining > 0 && (
        <Popover onOpenChange={(open) => { if (!open) setShown(PAGE_SIZE) }}>
          <PopoverTrigger asChild>
            <button type="button" className="min-h-8 shrink-0 rounded px-1 text-xs text-muted-foreground hover:bg-muted md:min-h-6"
              aria-label={t('linkedRecords.more', { count: formatCount(remaining) })}
              onClick={(event) => event.stopPropagation()}>
              +{formatCount(remaining)}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" aria-label={label} onClick={(event) => event.stopPropagation()}
            className="max-h-72 max-w-[calc(100vw-1rem)] space-y-1 overflow-auto p-2">
            {ids.slice(limit, limit + shown).map(link)}
            {remaining > shown && (
              <button type="button" className="w-full rounded py-1 text-sm text-primary hover:bg-muted"
                onClick={() => setShown((count) => count + PAGE_SIZE)}>
                {t('libraryTable.loadMore')}
              </button>
            )}
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}
