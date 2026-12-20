import { ArrowRight, FlaskConical, GitBranch } from 'lucide-react'
import { useI18n } from '../../i18n'
import { dateTimeFormatter, numberFormatter } from '../../i18n/format'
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
  onUse?: () => void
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
  const month = dateTimeFormatter(locale, { month: 'numeric', timeZone: 'UTC' })
  const options = hiringPlans.map(({ values }) => {
    const april = Number(values.apr)
    const june = Number(values.jun)
    const october = Number(values.oct)
    const hired = april + june + october
    // The fiscal year starts in April. Each cohort stays through March.
    const staffing = Array.from({ length: 12 }, (_, i) => april + (i >= 2 ? june : 0) + (i >= 6 ? october : 0))
    const cost = staffing.reduce((sum, people) => sum + people, 0) * salary
    const failure =
      cost > budget
        ? t('scenario.overBy', { amount: money(cost - budget) })
        : hired < target
          ? t('scenario.shortBy', { count: formatCount(target - hired) })
          : early && april < minimumApril
            ? t('scenario.noApril')
            : ''
    return { passed: !failure, cost: money(cost), failure, hired, total: cost, staffing }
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <GitBranch className="size-4 text-blue-600 dark:text-blue-400" aria-hidden />
          {t('scenario.timeline')}
        </h3>
        <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            className="size-3.5 accent-blue-600"
            checked={early}
            onChange={(e) => onChange({ plan, early: e.target.checked })}
          />
          {t('scenario.early')}
        </label>
      </div>
      <HiringOptions
        points={[
          { id: 'budget', date: '2026-02-01', caption: t('scenario.budgetSet') },
          { id: 'april', date: '2026-03-01', caption: t('scenario.aprilSet') },
        ]}
        showYear={false}
        origin={early ? 'april' : 'budget'}
        choosePoint={(id) => onChange({ plan, early: id === 'april' })}
        active={active}
        select={(i) => onChange({ plan: hiringPlans[i], early })}
        options={options}
      />
      <figure className="space-y-2">
        <figcaption className={muted}>{t('scenario.staffing')}</figcaption>
        <ol className="grid grid-cols-12 gap-1 text-center text-[10px] tabular-nums sm:gap-2 sm:text-xs">
          {result.staffing.map((people, i) => (
            <li key={i} className="flex min-w-0 flex-col-reverse items-center gap-1">
              <span className="text-muted-foreground">{month.format(Date.UTC(2000, 3 + i, 1))}</span>
              <div className="flex h-8 w-full items-end rounded-sm bg-muted/60 sm:h-10" aria-hidden>
                <div
                  className="w-full rounded-sm bg-blue-500/80"
                  style={{ height: `${(people / target) * 100}%` }}
                />
              </div>
              <span className={i === 0 && early && people < minimumApril ? 'font-bold text-amber-800 dark:text-amber-300' : ''}>
                {formatCount(people)}
              </span>
            </li>
          ))}
        </ol>
      </figure>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div role="status" aria-atomic="true" className="min-w-0 flex-1 basis-72 space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
            {t(hiringPlans[active].labelKey)}
            <Verdict passed={result.passed} />
          </div>
          <p className={muted}>{explanation}</p>
        </div>
        {onUse && (
          <button type="button" className={primary} onClick={onUse}>
            {t('scenario.useExample')}
            <ArrowRight className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
    </section>
  )
}
