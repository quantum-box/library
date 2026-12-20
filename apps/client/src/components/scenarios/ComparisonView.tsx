import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, GitBranch, GitFork } from 'lucide-react'
import { useI18n } from '../../i18n'
import {
  ScenarioError,
  type Scenario,
  type ScenarioApi,
  type ScenarioBranch,
  type Values,
} from '../../lib/scenariosApi'
import {
  asOf,
  choiceAt,
  invalidChoice,
  lineage,
  project,
  repositoryComparison,
  type Comparison,
  type Moment,
} from './comparison'
import { ComparisonResults, Score, type Outcome } from './ComparisonResults'
import { amount, today } from './model'
import { errorMessage } from './requests'
import { Warning, card, input, link, muted, quiet } from './shared'
import './comparison.css'

function unauthorized(error: unknown) {
  return error instanceof ScenarioError && [401, 403].includes(error.status)
}

export function RepositoryComparison({
  api,
  item,
  close,
  deny,
  selected,
  choose,
}: {
  api: ScenarioApi
  item: Scenario
  selected: string
  choose: (id: string) => void
  close: () => void
  deny: (error: unknown) => void
}) {
  const { t } = useI18n()
  const [comparison, setComparison] = useState<Comparison>()
  const [error, setError] = useState<unknown>()
  const report = useCallback((err: unknown) => {
    if (unauthorized(err)) deny(err)
  }, [deny])
  useEffect(() => {
    const controller = new AbortController()
    void repositoryComparison(api, item, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setComparison(result)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        report(err)
        setError(err)
      })
    return () => controller.abort()
  }, [api, item, report])
  if (comparison)
    return (
      <ComparisonView
        comparison={comparison}
        close={close}
        report={report}
        initial={selected}
        onChoose={choose}
      />
    )
  return (
    <div className="space-y-3">
      <button type="button" className={quiet} onClick={close}>
        {t('scenario.backToHistory')}
      </button>
      {error ? <Warning>{errorMessage(error, t)}</Warning> : <p role="status">{t('common.loading')}</p>}
    </div>
  )
}

const ignore = () => {}
const pageSize = 4

async function compare(comparison: Comparison, point: Moment, choice: ScenarioBranch, signal: AbortSignal) {
  const conditions = await comparison.load(point, signal)
  const { values, changed, comparable } = project(conditions, choice.variables)
  const result = comparable
    ? await conditions.simulate(values, signal).catch((err) => {
        if (!invalidChoice(err)) throw err
        return undefined
      })
    : undefined
  return { point, choice, conditions, values, changed, result }
}

type Reading = { point: Moment; choice: ScenarioBranch; outcome?: Outcome; error?: unknown }

type Measure = { id: string; key: string; title: string; unit: string }

// Never draw a value under the same label after a unit or role change.
function measures(outcome?: Outcome): Measure[] {
  if (!outcome) return []
  const { inputs, formulas } = outcome.conditions.policy
  return [...formulas, ...inputs.filter((row) => row.kind === 'variable')].map((row) => ({
    id: JSON.stringify([row.key, row.unit, 'kind' in row ? row.kind : 'formula']),
    key: row.key,
    title: [row.label, row.unit].filter(Boolean).join(' · '),
    unit: row.unit,
  }))
}

function ReadingValue({ outcome, measure, actual }: {
  outcome?: Outcome
  measure?: Measure
  actual?: boolean
}) {
  const { locale } = useI18n()
  const result = actual ? outcome?.conditions.actual : outcome?.result
  if (!measure) return <Score result={result} />
  const value = measures(outcome).some((m) => m.id === measure.id)
    ? amount(locale, result?.values[measure.key], measure.unit) : '—'
  return <span className="max-w-full truncate font-medium tabular-nums" title={value}>{value}</span>
}

export function ComparisonView({
  comparison,
  close,
  report = ignore,
  initial,
  onChoose,
}: {
  comparison: Comparison
  close: () => void
  report?: (error: unknown) => void
  initial?: string
  onChoose?: (id: string) => void
}) {
  const { t, formatDate, formatCount } = useI18n()
  const { origin, moments } = comparison
  const now = today()
  const current = asOf(moments, now)
  const [point, setPoint] = useState(() => {
    const fork = comparison.branches.find((b) => b.id === initial)
    return fork && fork.forkVersion > current.version
      ? (moments.find((m) => m.version === fork.forkVersion) ?? current)
      : current
  })
  const [branches, setBranches] = useState(comparison.branches)
  const [selected, setSelected] = useState(initial ?? origin.id)
  const [editing, setEditing] = useState(false)
  const [measure, setMeasure] = useState<Measure>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [readings, setReadings] = useState(new Map<number, Reading>())
  const [reload, setReload] = useState(0)
  const root = useRef<HTMLElement>(null)
  const path = useMemo(() => lineage(origin, branches, selected), [origin, branches, selected])
  // The last page can overlap the previous one. Keep a visible date in
  // place while it is inspected, including when the user forks from it.
  const [offset, setOffset] = useState(() => Math.min(
    Math.floor(moments.indexOf(point) / pageSize) * pageSize,
    Math.max(0, moments.length - pageSize),
  ))
  const page = useMemo(() => moments.slice(offset, offset + pageSize), [moments, offset])
  const date = (value: string, short = false) =>
    formatDate(value, {
      year: short ? undefined : 'numeric',
      month: short ? 'short' : 'numeric',
      day: 'numeric',
      timeZone: 'UTC',
    }) ?? value
  const version = (n: number) => 'v' + formatCount(n)
  const active = choiceAt(path, point.version)
  const reading = (moment: Moment) => {
    const row = readings.get(moment.version)
    return row?.point === moment && row.choice === choiceAt(path, moment.version) ? row : undefined
  }
  const row = reading(point)
  const options = new Map<string, Measure>()
  for (const marker of page) {
    for (const metric of measures(reading(marker)?.outcome)) options.set(metric.id, metric)
  }
  if (measure && !options.has(measure.id)) options.set(measure.id, measure)
  useEffect(() => {
    root.current?.focus()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    for (const moment of page) {
      const choice = choiceAt(path, moment.version)
      const finish = (result: Reading) => {
        if (controller.signal.aborted) return
        setReadings((previous) => {
          // Retain at most one screen of evaluations. Never cache record bodies.
          const next = new Map([...previous].filter(([, value]) => page.includes(value.point)))
          return next.set(moment.version, result)
        })
      }
      void compare(comparison, moment, choice, controller.signal).then(
        (outcome) => finish({ point: moment, choice, outcome }),
        (err) => {
          if (controller.signal.aborted) return
          report(err)
          finish({ point: moment, choice, error: err })
        },
      )
    }
    return () => controller.abort()
  }, [page, path, comparison, report, reload])

  const pick = (moment: Moment) => {
    setError('')
    const index = moments.indexOf(moment)
    if (index < offset) setOffset(Math.max(0, index - pageSize + 1))
    if (index >= offset + pageSize) setOffset(Math.min(index, moments.length - pageSize))
    setPoint(moment)
  }
  const choose = (node: ScenarioBranch) => {
    setSelected(node.id)
    onChoose?.(node.id)
    pick(
      point.version < node.forkVersion
        ? (moments.find((m) => m.version === node.forkVersion) ?? point)
        : point,
    )
  }
  const commit = async (title: string, values: Values) => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const node = await comparison.save({
        parentId: active.id === origin.id ? null : active.id,
        title,
        values,
        forkVersion: point.version,
      })
      // A save may complete after navigation. Never reopen a previously
      // selected private revision or switch the user back to another tab.
      if (!root.current) return
      setBranches((previous) => [...previous, node])
      choose(node)
      setEditing(false)
      root.current.focus()
    } catch (err) {
      if (!root.current) return
      report(err)
      setError(errorMessage(err, t))
    } finally {
      setSaving(false)
    }
  }

  if (selected !== origin.id && path.length === 1)
    return (
      <div className="space-y-3">
        <Warning>{t('scenario.missing')}</Warning>
        <button type="button" className={quiet} onClick={close}>
          {t('scenario.backToHistory')}
        </button>
      </div>
    )
  return (
    <section
      className={`${card} if-view space-y-4 p-4 sm:p-5`}
      ref={root}
      tabIndex={-1}
      aria-label={t('scenario.whatIf')}
    >
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" className={link} disabled={saving} onClick={close}>
            <ArrowLeft size={14} aria-hidden />
            {t('scenario.backToHistory')}
          </button>
          <span className={muted}>
            {t('scenario.effective')} · {date(comparison.effectiveOn)}
          </span>
        </div>
        <h2 className="flex items-start gap-2 break-words text-lg font-semibold tracking-tight">
          <GitFork size={19} className="if-possible mt-1 shrink-0" aria-hidden />
          <span>{t('scenario.ifTitle', { title: origin.title })}</span>
        </h2>
        <p className={muted}>{t('scenario.whatIfHelp')}</p>
      </header>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <span className="if-key if-actual">{t('scenario.actual')}</span>
        <span className="if-key if-possible">{t('scenario.possible')}</span>
        <div className="if-controls ml-auto flex max-w-full items-center gap-1.5">
          <select
            className={`${input} max-w-44`}
            aria-label={t('scenario.compareMetric')}
            value={measure?.id ?? ''}
            disabled={editing}
            onChange={(event) => setMeasure(options.get(event.target.value))}
          >
            <option value="">{t('scenario.checkCount')}</option>
            {[...options.values()].map((item) => (
              <option key={item.id} value={item.id}>{item.title}</option>
            ))}
          </select>
          {moments.length > pageSize && (
            <button
              type="button"
              className={quiet}
              aria-label={t('common.previous')}
              disabled={editing || !offset}
              onClick={() => pick(moments[offset - 1])}
            >
              <ChevronLeft size={14} aria-hidden />
            </button>
          )}
          <select
            disabled={editing}
            className={`${input} max-w-52`}
            aria-label={t('scenario.compare')}
            value={point.version}
            onChange={(e) => pick(moments.find((m) => m.version === Number(e.target.value))!)}
          >
            {moments.map((m) => (
              <option key={m.version} value={m.version}>
                {date(m.date)} · {version(m.version)}
                {m === current && m.date <= now ? ' · ' + t('scenario.asOfNow') : ''}
              </option>
            ))}
          </select>
          {moments.length > pageSize && (
            <button
              type="button"
              className={quiet}
              aria-label={t('common.next')}
              disabled={editing || offset + pageSize >= moments.length}
              onClick={() => pick(moments[offset + pageSize])}
            >
              <ChevronRight size={14} aria-hidden />
            </button>
          )}
        </div>
      </div>
      <div className="if-rail" role="group" aria-label={t('scenario.timeline')}>
        {page.map((m, i) => {
          const snapshot = reading(m)?.outcome
          const choice = choiceAt(path, m.version)
          const atFork = m.version === choice.forkVersion
          const first = i === 0 && !offset
          return (
            <button
              key={m.version}
              disabled={editing}
              className="if-step"
              type="button"
              aria-pressed={m === point}
              onClick={() => pick(m)}
              data-first={first || undefined}
              data-last={m === moments.at(-1) || undefined}
              data-fork={atFork || undefined}
            >
              <span className="if-date">
                <time dateTime={m.date}>{date(m.date, true)}</time> {version(m.version)}
                {m === current && m.date <= now && <b>{t('scenario.asOfNow')}</b>}
                {m.date > now && <b>{t('scenario.scheduled')}</b>}
              </span>
              <span className="if-leg if-actual">
                <span className="if-dot" aria-hidden />
                <span className="sr-only">{t('scenario.actual')}</span>
                <strong title={m.title}>{m.title}</strong>
                {m.chosen ? (
                  <ReadingValue outcome={snapshot} actual measure={measure} />
                ) : (
                  <span className="max-w-full truncate text-[11px] text-muted-foreground">
                    {t('scenario.initialValues')}
                  </span>
                )}
              </span>
              <span className="if-leg if-possible">
                <span className="if-dot" aria-hidden />
                <span className="sr-only">{t('scenario.possible')}</span>
                <strong title={choice.title}>{choice.title}</strong>
                <ReadingValue outcome={snapshot} measure={measure} />
              </span>
            </button>
          )
        })}
      </div>
      {branches.length > 0 && (
        <div className="if-branches" role="group" aria-label={t('scenario.alternatives')}>
          <h3 className={muted}>{t('scenario.alternatives')}</h3>
          {branchOrder(origin, branches).map(({ node, parent, guides }) => (
            <div key={node.id} className="if-branch">
              {guides.map((continued, i) => (
                <span
                  className="if-guide"
                  key={i}
                  data-arm={i === guides.length - 1 || undefined}
                  data-continued={continued || undefined}
                  aria-hidden
                />
              ))}
              <button
                type="button"
                disabled={editing}
                aria-pressed={selected === node.id}
                onClick={() => choose(node)}
                title={parent ? t('scenario.forkFrom', { title: parent.title }) : node.title}
              >
                <GitBranch size={14} aria-hidden />
                <span>{version(node.forkVersion)}</span>
                <strong>{node.title}</strong>
              </button>
            </div>
          ))}
        </div>
      )}
      {point.date < comparison.effectiveOn && (
        <p className={muted}>{t('scenario.beforeStart', { date: date(comparison.effectiveOn) })}</p>
      )}
      <Warning>{error}</Warning>
      {row?.outcome ? (
        <ComparisonResults
          key={JSON.stringify([active.id, point.version, editing])}
          outcome={row.outcome}
          comparison={comparison}
          editing={editing}
          edit={(value) => {
            setEditing(value)
            setError('')
          }}
          saving={saving}
          commit={(title, values) => void commit(title, values)}
          report={report}
        />
      ) : row?.error ? (
        <>
          <Warning>{errorMessage(row.error, t)}</Warning>
          <button type="button" className={quiet} onClick={() => setReload((n) => n + 1)}>
            {t('common.retry')}
          </button>
        </>
      ) : (
        <p className={muted} role="status">
          {t('common.loading')}
        </p>
      )}
    </section>
  )
}

// Keep siblings next to their descendants even when they were added later.
function branchOrder(origin: ScenarioBranch, branches: ScenarioBranch[]) {
  const children = new Map<string, ScenarioBranch[]>()
  for (const branch of branches) {
    const parent = branch.parentId ?? origin.id
    const list = children.get(parent) ?? []
    list.push(branch)
    children.set(parent, list)
  }
  const stack: { node: ScenarioBranch; parent?: ScenarioBranch; guides: boolean[] }[] = [
    { node: origin, guides: [] },
  ]
  const result = []
  while (stack.length) {
    const item = stack.pop()!
    result.push(item)
    const next = children.get(item.node.id) ?? []
    for (let i = next.length - 1; i >= 0; i--) {
      stack.push({
        node: next[i],
        parent: item.node,
        guides: [...item.guides.slice(-5), i + 1 < next.length],
      })
    }
  }
  return result
}
