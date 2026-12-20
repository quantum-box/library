import { useEffect, useState } from 'react'
import { Check, CircleAlert, GitBranch } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { Evaluation, Metric, Policy, ScenarioBranch, Values } from '../../lib/scenariosApi'
import { difference, type Comparison, type Conditions, type Moment } from './comparison'
import { amount, hiringFollowUps, signs } from './model'
import { errorMessage } from './requests'
import { Field, Warning, input, muted, quiet } from './shared'

export interface Outcome {
  point: Moment
  choice: ScenarioBranch
  conditions: Conditions
  values: Values
  result?: Evaluation
  changed: boolean
}

export function Score({ result }: { result?: Evaluation }) {
  const { formatCount, t } = useI18n()
  if (!result) return <span className={muted}>—</span>
  const count = result.findings.filter((finding) => finding.passed).length
  const Icon = result.passed ? Check : CircleAlert
  return (
    <span className="if-score" data-pass={result.passed}>
      <Icon size={13} aria-hidden />
      <span className="sr-only">{t(result.passed ? 'scenario.passed' : 'scenario.failed')} </span>
      {formatCount(count)}/{formatCount(result.findings.length)}
    </span>
  )
}

function Metrics({
  policy,
  actual,
  possible,
}: {
  policy: Policy
  actual?: Evaluation
  possible?: Evaluation
}) {
  const { locale, t } = useI18n()
  const metrics = [...policy.formulas, ...policy.inputs]
  const constrained = new Set(policy.constraints.map((rule) => rule.metric))
  const rows = [
    ...policy.constraints.map((rule, i) => ({
      metric: metrics.find((row) => row.key === rule.metric)! as Metric,
      check: i,
    })),
    ...metrics
      .filter((row) => !constrained.has(row.key) && (!('kind' in row) || row.kind === 'variable'))
      .map((metric) => ({ metric, check: undefined })),
  ]
  return (
    <table className="if-metrics">
      <thead>
        <tr>
          <th scope="col">{t('scenario.compareMetric')}</th>
          <th scope="col" className="if-actual">
            {t('scenario.actual')}
          </th>
          <th scope="col" className="if-possible">
            {t('scenario.possible')}
          </th>
          <th scope="col">{t('scenario.changes')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ metric, check }) => {
          const rule = check === undefined ? undefined : policy.constraints[check]
          const flipped =
            check !== undefined &&
            actual &&
            possible &&
            actual.findings[check]?.passed !== possible.findings[check]?.passed
          const cell = (evaluation?: Evaluation) => {
            const finding = check === undefined ? undefined : evaluation?.findings[check]
            const Icon = finding?.passed ? Check : CircleAlert
            return (
              <td>
                {finding && (
                  <span className="if-check" data-pass={finding.passed}>
                    <Icon size={13} aria-hidden />
                    <span className="sr-only">{t(finding.passed ? 'scenario.met' : 'scenario.failed')} </span>
                  </span>
                )}
                {amount(locale, evaluation?.values[metric.key])}
              </td>
            )
          }
          const delta = difference(actual?.values[metric.key], possible?.values[metric.key])
          return (
            <tr key={rule ? 'rule' + check : metric.key} data-flipped={flipped || undefined}>
              <th scope="row">
                {metric.label}
                <small>
                  {rule ? (
                    <>
                      {rule.label}{' '}
                      <span>
                        {signs[rule.operator]} {amount(locale, rule.limit, metric.unit)}
                      </span>
                    </>
                  ) : (
                    metric.unit
                  )}
                </small>
              </th>
              {cell(actual)}
              {cell(possible)}
              <td data-diff={!!delta && delta !== '0'}>
                {delta && delta !== '0' && !delta.startsWith('-') && '+'}
                {amount(locale, delta)}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

export function ComparisonResults({
  outcome,
  comparison,
  editing,
  edit,
  commit,
  saving,
  report,
}: {
  outcome: Outcome
  comparison: Comparison
  editing: boolean
  edit: (active: boolean) => void
  commit: (title: string, values: Values) => void
  saving: boolean
  report: (error: unknown) => void
}) {
  const { t, formatCount } = useI18n()
  const { point, choice, values, result, conditions } = outcome
  const { policy, actual, actualChanged } = conditions
  const [draft, setDraft] = useState(values)
  const [title, setTitle] = useState('')
  const [preview, setPreview] = useState<{ draft: Values; result?: Evaluation; error?: string }>()
  const changed = Object.keys(values).some((key) => draft[key] !== values[key])
  const trial = editing && changed
  const pending = trial && preview?.draft !== draft
  const possible = trial ? (pending ? undefined : preview?.result) : result
  const failure = trial && !pending ? preview?.error : undefined
  const distinct = possible && Object.keys(values).some((key) => possible.values[key] !== values[key])
  useEffect(() => {
    if (!trial) return
    const controller = new AbortController()
    const timer = window.setTimeout(
      async () => {
        try {
          const result = await conditions.simulate(draft, controller.signal)
          if (!controller.signal.aborted) setPreview({ draft, result })
        } catch (err) {
          if (controller.signal.aborted) return
          report(err)
          setPreview({ draft, error: errorMessage(err, t) })
        }
      },
      comparison.example ? 0 : 240,
    )
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [conditions, draft, trial, t, comparison.example, report])

  return (
    <section className="space-y-3" aria-label={t('scenario.changes')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words text-sm font-semibold">
          v{formatCount(point.version)} · {point.title}
        </h3>
        {!editing && Object.keys(values).length > 0 && (
          <button type="button" className="if-action" onClick={() => edit(true)}>
            <GitBranch size={14} aria-hidden />
            {t('scenario.forkHere')}
          </button>
        )}
      </div>
      <div className="if-pair">
        <div className="if-actual">
          <div>
            {t('scenario.actual')} <Score result={actual} />
          </div>
          <strong>{point.chosen ?? t('scenario.initialValues')}</strong>
        </div>
        <div className="if-possible">
          <div>
            {t('scenario.possible')} <Score result={possible} />
          </div>
          <strong>{editing && title.trim() ? title : choice.title}</strong>
        </div>
      </div>
      {(outcome.changed || actualChanged) && <p className={muted}>{t('scenario.carryAtDate')}</p>}
      {(!actual || (!trial && !result)) && <Warning>{t('scenario.cannotCompare')}</Warning>}
      {editing && (
        <form
          className="if-editor space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (distinct && !saving && title.trim()) commit(title.trim(), draft)
          }}
        >
          <p className="text-xs font-medium">{t('scenario.forkFrom', { title: choice.title })}</p>
          {comparison.example && (
            <div className="flex flex-wrap gap-2">
              {hiringFollowUps.map((plan) => (
                <button
                  type="button"
                  key={plan.labelKey}
                  className={quiet}
                  disabled={saving}
                  onClick={() => {
                    setDraft(plan.values)
                    setTitle(t(plan.labelKey))
                  }}
                >
                  {t(plan.labelKey)}
                </button>
              ))}
            </div>
          )}
          <fieldset disabled={saving} className="grid min-w-0 gap-2 sm:grid-cols-3">
            {policy.inputs
              .filter((row) => row.kind === 'variable')
              .map((row) => (
                <Field key={row.key} label={[row.label, row.unit].filter(Boolean).join(' · ')}>
                  <input
                    className={input}
                    value={draft[row.key]}
                    inputMode={row.integer ? 'numeric' : 'decimal'}
                    onChange={(event) => setDraft({ ...draft, [row.key]: event.target.value })}
                  />
                </Field>
              ))}
          </fieldset>
          <Warning>{failure}</Warning>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 basis-48">
              <Field label={t('scenario.forkName')}>
                <input
                  className={input}
                  autoFocus
                  maxLength={140}
                  required
                  value={title}
                  disabled={saving}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </Field>
            </div>
            <button type="button" className={quiet} disabled={saving} onClick={() => edit(false)}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="if-action" disabled={saving || !distinct || !title.trim()}>
              {saving
                ? t('common.loading')
                : t(comparison.example ? 'scenario.addFork' : 'scenario.saveFork')}
            </button>
          </div>
          <p className={muted}>{t(comparison.example ? 'scenario.sampleFork' : 'scenario.privateFork')}</p>
        </form>
      )}
      <div aria-live="polite" aria-busy={pending}>
        <Metrics policy={policy} actual={actual} possible={possible} />
      </div>
    </section>
  )
}
