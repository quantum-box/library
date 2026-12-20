import { useState } from 'react'
import { ChevronLeft, ChevronRight, GitBranch, Plus } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { Scenario, Summary } from '../../lib/scenariosApi'
import type { RevisionData } from './requests'
import { ScenarioTimeline, type Branch } from './ScenarioTimeline'
import { Status, Verdict, card, input, link, muted, quiet } from './shared'

const pageSize = 3

interface RevisionTimelineProps {
  data: RevisionData
  source: Scenario
  history: Summary[]
  filtered: boolean
  select: (id: string, origin: string) => void
  tryPlan?: () => void
  loadMore?: () => void
  loading: boolean
}

export function RevisionTimeline({
  data,
  source,
  history,
  filtered,
  select,
  tryPlan,
  loadMore,
  loading,
}: RevisionTimelineProps) {
  const { t, formatCount, formatDate } = useI18n()
  const { item, parent, head } = data
  const { model, version, kind } = source.summary
  // Direct links and as-of searches can land outside the loaded history page.
  const rows = new Map(history.map((row) => [row.id, row]))
  if (head && !filtered) rows.set(head.id, head)
  if (parent) rows.set(parent.summary.id, parent.summary)
  rows.set(item.summary.id, item.summary)
  const revisions = Array.from(rows.values()).filter((row) => row.model === model)
  // Dates place the points on the axis. Only the model and base version
  // establish lineage, even when two approvals take effect on the same day.
  const branchesByVersion = new Map<number, Summary[]>()
  for (const row of revisions) {
    if (row.kind !== 'plan') continue
    const siblings = branchesByVersion.get(row.base) ?? []
    siblings.push(row)
    branchesByVersion.set(row.base, siblings)
  }
  const points = revisions
    .filter((row): row is Summary & { version: number } => row.version !== null)
    .sort((a, b) => a.effectiveOn.localeCompare(b.effectiveOn) || a.version - b.version)
    .map((row) => ({
      id: row.id,
      date: row.effectiveOn,
      caption: `v${formatCount(row.version)} · ${row.title}`,
      detail: row.title,
      planCount: loadMore ? undefined : branchesByVersion.get(row.version)?.length,
    }))
  const plans = (branchesByVersion.get(version!) ?? []).sort((a, b) => b.sequenceId - a.sequenceId)

  const selected = plans.findIndex((plan) => plan.id === item.summary.id)
  const [paging, setPaging] = useState<{ origin: string; item: string; page: number }>()
  const count = Math.ceil(plans.length / pageSize)
  const origin = source.summary.id
  const page =
    paging?.origin === origin && paging.item === item.summary.id
      ? Math.min(paging.page, Math.max(0, count - 1))
      : Math.floor(Math.max(0, selected) / pageSize)
  const setPage = (page: number) => setPaging({ origin, item: item.summary.id, page })
  const choosePoint = (id: string) => select(id, id)
  const branches: Branch[] = plans.slice(page * pageSize, (page + 1) * pageSize).map((plan) => ({
    id: plan.id,
    selected: plan.id === item.summary.id,
    onSelect: () => select(plan.id, origin),
    content: (
      <>
        <span className="flex w-full flex-wrap items-center justify-between gap-1">
          <Status row={plan} />
          <time className={`${muted} tabular-nums`} dateTime={plan.effectiveOn}>
            {formatDate(plan.effectiveOn, { dateStyle: 'short', timeZone: 'UTC' })}
          </time>
        </span>
        <span className="line-clamp-2 text-sm font-semibold" title={plan.title}>
          {plan.title}
        </span>
        <Verdict passed={plan.passed} />
      </>
    ),
  }))
  if (kind !== 'records') {
    branches.push({
      id: 'add-plan',
      action: t('scenario.branch'),
      onSelect: tryPlan,
      content: (
        <>
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <Plus aria-hidden className="size-4 shrink-0" />
            {t('scenario.branch')}
          </span>
          <span className={muted}>
            {t('scenario.base')} · v{formatCount(version!)}
          </span>
        </>
      ),
    })
  }
  return (
    <div className={`${card} space-y-4 p-4 sm:p-5`} aria-busy={!tryPlan}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
          <GitBranch className="size-4 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden />
          {t('scenario.timeline')}
        </h2>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {source.snapshot.policy.name}
        </span>
        {points.length > 3 && (
          <select
            className={`${input} max-w-48 pr-7`}
            aria-label={t('scenario.origin')}
            value={origin}
            onChange={(event) => choosePoint(event.target.value)}
          >
            {points.map((point) => (
              <option value={point.id} key={point.id}>
                {formatDate(point.date, { dateStyle: 'short', timeZone: 'UTC' })} · {point.caption}
              </option>
            ))}
          </select>
        )}
        {loadMore && (
          <button type="button" disabled={loading} className={link} onClick={loadMore}>
            {t('libraryTable.loadMore')}
          </button>
        )}
      </div>
      <ScenarioTimeline points={points} origin={origin} choosePoint={choosePoint} branches={branches} />
      {count > 1 && (
        <div className="flex items-center justify-end gap-2">
          <span className={`${muted} mr-auto`}>
            {t('scenario.branches')} · {formatCount(plans.length)}
          </span>
          <button
            type="button"
            className={quiet}
            aria-label={t('common.previous')}
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <span className="text-xs tabular-nums">
            {formatCount(page + 1)} / {formatCount(count)}
          </span>
          <button
            type="button"
            className={quiet}
            aria-label={t('common.next')}
            disabled={page + 1 === count}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
      )}
    </div>
  )
}
