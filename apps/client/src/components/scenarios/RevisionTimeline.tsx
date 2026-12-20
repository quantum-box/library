import { GitBranch, GitFork, Plus } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { Scenario, Summary } from '../../lib/scenariosApi'
import { DecisionTimeline, type DecisionPoint } from './DecisionTimeline'
import { Status, Verdict, card, input, link, muted } from './shared'

interface RevisionTimelineProps {
  item: Scenario
  source: Scenario
  adoptedId?: string
  history: Summary[]
  select: (id: string) => void
  tryPlan?: () => void
  compare?: () => void
  loadMore?: () => void
  loading: boolean
}

export function RevisionTimeline({
  item,
  source,
  adoptedId,
  history,
  select,
  tryPlan,
  compare,
  loadMore,
  loading,
}: RevisionTimelineProps) {
  const { t, formatCount, formatDate } = useI18n()
  const { model, version, kind } = source.summary
  if (version === null) return null
  const rows = new Map(history.map((row) => [row.id, row]))

  // Only an assigned version means adoption. Passing the checks, being
  // selected, or sharing the same effective date is not enough.
  const revisions = new Map<number, Summary>()
  const proposals = new Map<number, Summary[]>()
  for (const row of rows.values()) {
    if (row.model !== model) continue
    if (row.version !== null) revisions.set(row.version, row)
    if (row.kind !== 'plan') continue
    const siblings = proposals.get(row.base) ?? []
    siblings.push(row)
    proposals.set(row.base, siblings)
  }

  // An older base can be outside this page. Keep its plans under the known
  // version and wait for the actual record before drawing a continuous line.
  const versions = new Set([...revisions.keys(), ...proposals.keys()])
  const points: DecisionPoint[] = [...versions].sort((a, b) => a - b).map((v) => {
    const row = revisions.get(v)
    const plans = proposals.get(v) ?? []
    const alternatives = plans
      .filter((plan) => plan.version === null)
      .sort((a, b) => b.sequenceId - a.sequenceId)
      .map((plan) => ({
        id: plan.id,
        selected: plan.id === item.summary.id,
        onSelect: () => select(plan.id),
        content: (
          <>
            <span className="decision-row">
              <Status row={plan} />
              <time dateTime={plan.effectiveOn}>
                {formatDate(plan.effectiveOn, { dateStyle: 'short', timeZone: 'UTC' })}
              </time>
            </span>
            <span className="decision-plan-title" title={plan.title}>{plan.title}</span>
            <Verdict passed={plan.passed} />
          </>
        ),
      }))
    return {
      id: row?.id ?? `missing-${v}`,
      base: row?.base ?? 0,
      version: v,
      title: row?.title ?? t('scenario.base'),
      date: row?.effectiveOn,
      adopted: row?.kind === 'plan',
      focusOnMount: !!adoptedId && row?.id === adoptedId,
      planCount: loadMore ? undefined : plans.length,
      alternatives,
    }
  })
  const origin = source.summary.id

  return (
    <div className={`${card} space-y-3 p-4 sm:p-5`} aria-busy={!tryPlan}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
          <GitBranch className="size-4 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden />
          {t('scenario.timeline')}
        </h2>
        <span className="min-w-0 flex-1 basis-24 truncate text-xs text-muted-foreground">
          {source.snapshot.policy.name}
        </span>
        {points.length > 3 && (
          <select
            className={`${input} max-w-80 pr-7 sm:max-w-72`}
            aria-label={t('scenario.origin')}
            value={origin}
            onChange={(event) => select(event.target.value)}
          >
            {points.map((point) => point.date && (
              <option value={point.id} key={point.id}>
                {formatDate(point.date, { dateStyle: 'short', timeZone: 'UTC' })} · v{formatCount(point.version)} · {point.title}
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
      <DecisionTimeline points={points} origin={origin} choosePoint={select} />
      {kind !== 'records' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className={`${muted} min-w-0 flex-1 basis-36 truncate`} title={source.summary.title}>
            {t('scenario.base')} · v{formatCount(version)} · {source.summary.title}
          </span>
          {compare && (
            <button type="button" className="if-action" onClick={compare}>
              <GitFork size={14} aria-hidden />
              {t('scenario.whatIf')}
            </button>
          )}
          <button
            type="button"
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-dashed border-blue-400 px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-500/10 disabled:opacity-50 dark:text-blue-300"
            onClick={tryPlan}
            disabled={!tryPlan}
          >
            <Plus className="size-4" aria-hidden />
            {t('scenario.branch')}
          </button>
        </div>
      )}
    </div>
  )
}
