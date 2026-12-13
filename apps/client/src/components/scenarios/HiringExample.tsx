import { ArrowRight, FlaskConical } from 'lucide-react'
import { useI18n } from '../../i18n'
import { numberFormatter } from '../../i18n/format'
import { hiringPlans, hiringTerms, type HiringChoice } from './model'
import { HiringOptions } from './HiringOptions'
import { Verdict, card, muted, primary } from './shared'

// Only the four fixed examples use local integer arithmetic. Once a model
// exists, PlanEditor always asks the server to evaluate its saved rules.
export function HiringExample({
  choice,
  onChange,
  onUse,
}: {
  choice: HiringChoice
  onChange: (choice: HiringChoice) => void
  onUse: () => void
}) {
  const { t, locale, formatCount } = useI18n()
  const { plan, early } = choice
  const active = hiringPlans.indexOf(plan)
  const { salary, budget, target, minimumApril } = hiringTerms
  const money = numberFormatter(locale, {
    style: 'currency',
    currency: 'JPY',
    currencyDisplay: locale === 'ja' ? 'name' : 'symbol',
    notation: 'compact',
    maximumFractionDigits: 1,
    useGrouping: true,
  }).format
  const options = hiringPlans.map(({ values }) => {
    const april = Number(values.apr)
    const june = Number(values.jun)
    const october = Number(values.oct)
    const hired = april + june + october
    const cost = (april * 12 + june * 10 + october * 6) * salary
    const failure =
      cost > budget
        ? t('scenario.overBy', { amount: money(cost - budget) })
        : hired < target
          ? t('scenario.shortBy', { count: formatCount(target - hired) })
          : early && april < minimumApril
            ? t('scenario.noApril')
            : ''
    return { passed: !failure, cost: money(cost), failure, hired, total: cost }
  })
  const result = options[active]
  const explanation =
    result.total > budget
      ? t('scenario.overBudget', { amount: money(result.total - budget) })
      : result.hired < target
        ? t('scenario.shortfall', { count: formatCount(target - result.hired) })
        : !result.passed
          ? t('scenario.needApril')
          : t('scenario.savings', { amount: money(options[0].total - result.total) })

  return (
    <section className={`${card} space-y-4 p-4 sm:p-5`} aria-labelledby="scenario-example">
      <header className="space-y-1.5">
        <p className="flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-300">
          <FlaskConical className="size-3.5" aria-hidden />
          {t('scenario.example')}
        </p>
        <h2 id="scenario-example" className="text-lg font-semibold tracking-tight">
          {t('scenario.question', { budget: money(budget), count: formatCount(target) })}
        </h2>
        <p className={muted}>{t('scenario.exampleHelp', { salary: money(salary) })}</p>
      </header>
      <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={early} onChange={(e) => onChange({ plan, early: e.target.checked })} />
        {t('scenario.early')}
      </label>
      <HiringOptions active={active} select={(i) => onChange({ plan: hiringPlans[i], early })} options={options} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div role="status" aria-atomic="true" className="min-w-0 flex-1 basis-72 space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
            {t(hiringPlans[active].labelKey)}
            <Verdict passed={result.passed} />
          </div>
          <p className={muted}>{explanation}</p>
        </div>
        <button type="button" className={primary} onClick={onUse}>
          {t('scenario.useExample')}
          <ArrowRight className="size-3.5" aria-hidden />
        </button>
      </div>
    </section>
  )
}
