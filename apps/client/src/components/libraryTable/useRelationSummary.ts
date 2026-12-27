import { useEffect, useMemo, useState } from 'react'
import { fetchIncomingRelations, type LibraryDataItem, type LibraryIncomingRelation, type LibraryRelatedCount } from '../../lib/recordsApi'
import type { SummaryColumn } from '../../lib/libraryTable/tableLayout'

type Target = Parameters<typeof fetchIncomingRelations>[0]

export interface RelatedPage {
  key: string
  source?: LibraryIncomingRelation
  counts?: Map<string, LibraryRelatedCount>
  error?: boolean
}

export function useRelationSummary(
  target: Target, settings: SummaryColumn | undefined,
  rows: (LibraryDataItem & { children?: LibraryDataItem[] })[], revision: number, isPending: (id: string) => boolean,
) {
  const [page, setPage] = useState<RelatedPage>()
  const [generation, refresh] = useState(0)
  const ids = useMemo(() => {
    if (!settings) return []
    const all = new Set<string>()
    function visit(records: typeof rows) {
      for (const row of records) {
        if (!isPending(row.id)) all.add(row.id)
        if (row.children) visit(row.children)
      }
    }
    visit(rows)
    return [...all]
  }, [isPending, settings, rows])
  const key = settings && ids.length ? JSON.stringify([target, settings, ids, generation, revision]) : ''
  const enabled = Boolean(settings)
  useEffect(() => {
    if (!enabled) return
    const update = () => refresh((n) => n + 1)
    window.addEventListener('focus', update)
    window.addEventListener('library-auth-change', update)
    return () => {
      window.removeEventListener('focus', update)
      window.removeEventListener('library-auth-change', update)
    }
  }, [enabled])
  useEffect(() => {
    if (!key) return
    const [request, { databaseId, relationId, groupId }, selected] = JSON.parse(key) as [Target, SummaryColumn, string[]]
    let cancelled = false
    async function load() {
      const counts = new Map<string, LibraryRelatedCount>()
      for (let i = 0; i < selected.length; i += 256) {
        const [source] = await fetchIncomingRelations(request, { databaseId, relationId, groupId, recordIds: selected.slice(i, i + 256) })
        if (cancelled) return
        for (const record of source.records) counts.set(record.recordId, record)
        setPage({ key, source, counts: new Map(counts) })
      }
    }
    void load().catch(() => { if (!cancelled) setPage({ key, error: true }) })
    return () => { cancelled = true }
  }, [key])
  return page?.key === key ? page : undefined
}
