import { useEffect, useState } from 'react'
import { GitBranch } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { Evaluation, Proposal, Scenario, ScenarioApi, Values } from '../../lib/scenariosApi'
import { HiringOptions } from './HiringOptions'
import { amount, hiringPlans, isHiring, variableValues } from './model'
import { errorMessage } from './requests'
import { Dependencies, PinnedRecords, Results } from './SnapshotView'
import { Field, ProposalFields, Warning, card, input, muted, quiet } from './shared'

export function PlanEditor({
  api,
  databaseId,
  base,
  start,
  stale,
  submit,
  cancel,
}: {
  api: ScenarioApi
  databaseId: string
  base: Scenario
  start?: Scenario
  stale: boolean
  submit: (proposal: Proposal) => Promise<void>
  cancel: () => void
}) {
  const { t, locale, formatCount, formatDate } = useI18n()
  const { policy, records, result: original } = base.snapshot
  const version = base.summary.version!
  const model = base.summary.model
  const [values, setValues] = useState<Values>(() => variableValues(base.snapshot, start?.snapshot))
  const [results, setResults] = useState<(Evaluation | undefined)[]>()
  const [preview, setPreview] = useState<{ input: Values; result: Evaluation }>()
  const [failure, setFailure] = useState('')
  const showOptions = isHiring(policy)
  const active = showOptions
    ? hiringPlans.findIndex((plan) => Object.entries(plan.values).every(([key, value]) => value === values[key]))
    : -1
  const result =
    active !== -1 && results?.[active] ? results[active] : preview?.input === values ? preview.result : undefined
  useEffect(() => {
    if (!showOptions) return
    const controller = new AbortController()
    const { signal } = controller
    void Promise.allSettled(hiringPlans.map((plan) => api.simulate(model, version, plan.values, signal))).then(
      (rows) => {
        // A tightened domain may invalidate just one preset.
        if (!signal.aborted) setResults(rows.map((row) => (row.status === 'fulfilled' ? row.value : undefined)))
      },
    )
    return () => controller.abort()
  }, [api, model, version, showOptions])

  useEffect(() => {
    if (active !== -1 && results?.[active]) return
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const next = await api.simulate(model, version, values, controller.signal)
        if (!controller.signal.aborted) setPreview({ input: values, result: next })
      } catch (err) {
        if (!controller.signal.aborted) setFailure(errorMessage(err, t))
      }
    }, 250)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [api, model, version, values, t, active, results])

  function edit(next: Values) {
    setFailure('')
    setValues(next)
  }
  return (
    <div className={`${card} space-y-5 p-4 sm:p-5`}>
      <div className="flex flex-wrap items-center gap-2">
        <GitBranch className="size-4 text-blue-600" />
        <h2 className="font-semibold">{policy.name}</h2>
        <span className={muted}>
          {t('scenario.base')} · v{formatCount(version)}
          {!showOptions && (
            <time dateTime={base.summary.effectiveOn}>
              {' · '}
              {formatDate(base.summary.effectiveOn, { dateStyle: 'medium', timeZone: 'UTC' })}
            </time>
          )}
        </span>
        <button className={`${quiet} ml-auto`} onClick={cancel}>
          {t('common.cancel')}
        </button>
      </div>
      {stale && <Warning>{t('scenario.stale')}</Warning>}
      {start && (start.summary.version ?? start.summary.base) !== version && (
        <p className={muted}>{t('scenario.carry')}</p>
      )}
      <p className={muted}>{t('scenario.tryStep', { action: t('scenario.propose') })}</p>
      {showOptions && (
        <HiringOptions
          origin={base.summary.id}
          points={[
            {
              id: base.summary.id,
              date: base.summary.effectiveOn,
              caption: `${t('scenario.base')} · v${formatCount(version)}`,
            },
          ]}
          active={active}
          select={(index) => edit(hiringPlans[index].values)}
          options={results?.map(
            (row) =>
              row && {
                passed: row.passed,
                cost: amount(locale, row.values.cost, policy.formulas.find((m) => m.key === 'cost')?.unit),
                failure: policy.constraints
                  .filter((_, j) => !row.findings[j].passed)
                  .map((rule) => rule.label)
                  .join(' · '),
              },
          )}
        />
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {policy.inputs
          .filter((row) => row.kind === 'variable')
          .map((row) => (
            <Field key={row.key} label={[row.label, row.unit].filter(Boolean).join(' · ')}>
              <input
                className={input}
                value={values[row.key]}
                inputMode={row.integer ? 'numeric' : 'decimal'}
                onChange={(e) => edit({ ...values, [row.key]: e.target.value })}
              />
            </Field>
          ))}
      </div>
      <div aria-live="polite">
        {result ? (
          <Results policy={policy} result={result} baseline={original} />
        ) : failure ? (
          <Warning>{failure}</Warning>
        ) : (
          <span className={muted}>{t('common.loading')}</span>
        )}
      </div>
      {result && <Dependencies policy={policy} result={result} records={records} />}
      <PinnedRecords records={records} databaseId={databaseId} />
      <ProposalFields
        title={active < 0 ? t('scenario.plan') : t(hiringPlans[active].labelKey)}
        earliest={base.summary.effectiveOn}
        cancel={cancel}
        disabled={stale || !result}
        onSubmit={(meta) => submit({ ...meta, model, base: version, values })}
      />
    </div>
  )
}
