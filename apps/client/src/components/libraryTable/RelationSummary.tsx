import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Button, Popover, PopoverContent, PopoverTrigger } from '@tachyon-sdk/native-ui'
import { ChartNoAxesColumn, Check, ChevronRight, LoaderCircle } from 'lucide-react'
import { useI18n } from '../../i18n'
import {
  fetchIncomingRelations, fetchLibraryRepoTableData,
  type LibraryDataItem, type LibraryIncomingRelation,
} from '../../lib/recordsApi'
import type { SummaryColumn } from '../../lib/libraryTable/tableLayout'
import { TableSelect } from './TableSelect'

import type { RelatedPage } from './useRelationSummary'

type Target = Parameters<typeof fetchIncomingRelations>[0]

export function SummarySettings({ target, value, change }: {
  target: Target, value?: SummaryColumn, change: (summary?: SummaryColumn) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [sources, setSources] = useState<LibraryIncomingRelation[]>()
  const [failed, setFailed] = useState(false)
  const [draft, setDraft] = useState(value)
  const source = sources?.find((s) => s.databaseId === draft?.databaseId && s.relationId === draft.relationId)
  const group = source?.groups.find((p) => p.id === draft?.groupId)
  useEffect(() => {
    if (!open || failed) return
    let cancelled = false
    void fetchIncomingRelations(target).then((list) => {
      if (!cancelled) setSources(list)
    }).catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [open, failed, target])
  return (
    <div className="grid gap-2 border-t border-border pt-2 text-xs">
      <button type="button" className="flex items-center gap-2 rounded px-1 py-1.5 hover:bg-muted" aria-expanded={open}
        onClick={() => { setOpen(!open); setDraft(value) }}>
        <ChartNoAxesColumn className="size-4 text-muted-foreground" aria-hidden />
        {t('relatedStats.configure')}
        {value && <Check className="size-3.5" aria-hidden />}
        <ChevronRight className={`ml-auto size-3.5 ${open ? 'rotate-90' : ''}`} aria-hidden />
      </button>
      {open && <>
        {failed ? <Button size="sm" variant="ghost" onClick={() => setFailed(false)}>{t('common.retry')}</Button>
          : !sources ? <p role="status">{t('common.loading')}</p>
          : !sources.length ? <p className="text-muted-foreground">{t('relatedStats.noSources')}</p>
          : <TableSelect label={t('relatedStats.source')} value={source?.relationId ?? ''}
              options={[{ value: '', label: t('relatedStats.source') }, ...sources.map((s) =>
                ({ value: s.relationId, label: `${s.name} / ${s.label}` }))]}
              onChange={(relationId) => {
                const next = sources.find((s) => s.relationId === relationId)
                setDraft(next ? { relationId, databaseId: next.databaseId } : undefined)
              }} />}
        {source && draft && <>
          <div className="grid gap-1 text-muted-foreground">
            {t('relatedStats.group')}
            <TableSelect label={t('relatedStats.group')} value={draft.groupId ?? ''}
              options={[{ value: '', label: t('relatedStats.total') }, ...source.groups.map((g) =>
                ({ value: g.id, label: g.displayName || g.name }))]}
              onChange={(id) => setDraft({ ...draft, groupId: id || undefined, completeId: undefined })} />
          </div>
          {group && <div className="grid gap-1 text-muted-foreground">
            {t('relatedStats.completed')}
            <TableSelect label={t('relatedStats.completed')} value={draft.completeId ?? ''}
              options={[{ value: '', label: t('relatedStats.none') }, ...(group.meta?.options ?? []).map((o) =>
                ({ value: o.id, label: o.name || o.id }))]}
              onChange={(id) => setDraft({ ...draft, completeId: id || undefined })} />
          </div>}
        </>}
        <div className="flex justify-end gap-2">
          {value && <Button type="button" variant="ghost" size="sm" onClick={() => { change(); setOpen(false) }}>
            {t('common.remove')}</Button>}
          <Button type="button" size="sm" disabled={!source || failed} onClick={() => { change(draft); setOpen(false) }}>
            {t('common.apply')}</Button>
        </div>
      </>}
    </div>
  )
}

function RelatedRows({ target, source, recordId, groupId, optionId }: {
  target: Target, source: LibraryIncomingRelation, recordId: string, groupId?: string, optionId?: string
}) {
  const { t } = useI18n()
  const [items, setItems] = useState<LibraryDataItem[]>([])
  const [page, setPage] = useState(1)
  const [more, setMore] = useState<number>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [attempt, retry] = useState(0)
  const { org, operatorId } = target
  const { repo, relationId } = source
  useEffect(() => {
    let cancelled = false
    const conditions = [{ propertyId: relationId, op: 'is' as const, values: [recordId] }]
    if (optionId && groupId) conditions.push({ propertyId: groupId, op: 'is', values: [optionId] })
    void fetchLibraryRepoTableData({ org, repo, operatorId }, page, { view: { conditions } }).then((result) => {
      if (cancelled) return
      setItems((old) => page === 1 ? result.items : [...old, ...result.items.filter((r) => !old.some((v) => v.id === r.id))])
      setMore(result.nextPage)
    }).catch(() => { if (!cancelled) setError(true) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [org, repo, operatorId, relationId, recordId, groupId, optionId, page, attempt])
  return (
    <div className="grid max-h-56 overflow-y-auto border-t border-border pt-1">
      {items.map((row) => (
        <Link key={row.id} className="truncate rounded px-2 py-1.5 text-xs hover:bg-muted" title={row.name}
          to="/$organization/$repository/data/$recordId" params={{ organization: org, repository: repo, recordId: row.id }}>
          {row.name}
        </Link>
      ))}
      {loading ? <p role="status" className="p-1 text-xs text-muted-foreground">{t('common.loading')}</p>
        : error ? <Button variant="ghost" size="sm" onClick={() => { setError(false); setLoading(true); retry((v) => v + 1) }}>{t('common.retry')}</Button>
        : more && <Button size="sm" variant="ghost" onClick={() => { setLoading(true); setPage(more) }}>{t('relatedStats.more')}</Button>}
    </div>
  )
}

export function SummaryCell({ target, settings, page, recordId }: {
  target: Target, settings: SummaryColumn, page?: RelatedPage, recordId: string
}) {
  const { t, formatCount } = useI18n()
  const [option, setOption] = useState<string>()
  if (page?.error) return <span className="text-xs text-muted-foreground">{t('viewRule.missing')}</span>
  const source = page?.source
  const result = page?.counts?.get(recordId)
  if (!source || !result) return <LoaderCircle className="size-3 animate-spin text-muted-foreground" aria-label={t('common.loading')} />
  const group = source.groups.find((g) => g.id === settings.groupId)
  const options = group?.meta?.options ?? []
  const count = (id: string) => result.counts.find((c) => c.optionId === id)?.count ?? 0
  const complete = options.find((o) => o.id === settings.completeId)
  const done = complete && count(complete.id)
  const total = result.total
  const text = done === undefined ? formatCount(total) : t('relatedStats.label', { done: formatCount(done), total: formatCount(total) })
  const remaining = total - options.reduce((sum, o) => sum + count(o.id), 0)
  return (
    <Popover onOpenChange={() => setOption(undefined)}>
      <PopoverTrigger asChild>
        <button type="button" onClick={(e) => e.stopPropagation()} disabled={total === 0}
          title={`${source.name} / ${source.label}`} aria-label={`${t('relatedStats.records')} ${text}`}
          className="relative z-10 flex shrink-0 items-center gap-2 rounded px-1 py-1 text-xs tabular-nums hover:bg-muted">
          {done !== undefined && total > 0 && (
            <span className="h-1.5 w-12 overflow-hidden rounded-full bg-muted-foreground/15" title={complete?.name ?? undefined}>
              <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${100 * done / total}%` }} />
            </span>
          )}
          {text}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[min(75vh,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1rem))] space-y-2 overflow-auto p-3"
        onClick={(event) => event.stopPropagation()}>
        <p className="truncate text-sm font-medium">{source.name} / {source.label}</p>
        {group && <div className="grid grid-cols-2 gap-1">
          {[{ id: '', name: t('common.all') }, ...options].map((o) => {
            const n = o.id ? count(o.id) : total
            return (
              <button className="flex min-w-0 items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-muted aria-pressed:bg-selected"
                disabled={!n} type="button" key={o.id} onClick={() => setOption(o.id || undefined)}
                aria-pressed={(option ?? '') === o.id}>
                <span className="truncate">{o.name}</span><span className="tabular-nums">{formatCount(n)}</span>
              </button>
            )
          })}
          {remaining > 0 && <span className="px-2 py-1 text-xs text-muted-foreground">{t('viewRule.empty')} {formatCount(remaining)}</span>}
        </div>}
        <RelatedRows key={option ?? ''} target={target} source={source} recordId={recordId} groupId={settings.groupId} optionId={option} />
      </PopoverContent>
    </Popover>
  )
}
