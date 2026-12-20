import { ArrowRight, Check, FlaskConical, GitBranch } from 'lucide-react'
import { useI18n } from '../../i18n'
import { dateTimeFormatter, numberFormatter } from '../../i18n/format'
import { hiringFollowUps, hiringPlans, hiringTerms, type HiringChoice } from './model'
import { DecisionTimeline, type DecisionPoint } from './DecisionTimeline'
import { Verdict, card, muted, primary } from './shared'

const examples = [...hiringPlans, ...hiringFollowUps]
const [, , june, split] = hiringPlans

// Only the fixed examples use local integer arithmetic. Once a model
// exists, PlanEditor always asks the server to evaluate its saved rules.
export function HiringExample({
  choice,
  onChange,
  onUse,
  adopted = false,
  onAdopt,
}: {
  choice: HiringChoice
  onChange: (choice: HiringChoice) => void
  onUse?: () => void
  adopted?: boolean
  onAdopt?: () => void
}) {
  const { t, locale, formatCount } = useI18n()
  const { plan, early } = choice
  const active = examples.indexOf(plan)
  const followUp = active >= hiringPlans.length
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
  const options = examples.map(({ values }) => {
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
          : ''
    const check = (requireApril: boolean) => failure || (requireApril && april < minimumApril ? t('scenario.noApril') : '')
    return { check, passed: !check(early), cost: money(cost), hired, total: cost, staffing }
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

  // An adopted plan moves from its original set of alternatives onto the
  // blue line. Looking back at a different option never changes that decision.
  const origin = early
    ? adopted && (followUp || (plan === split && !choice.atRule)) ? 'split' : 'april'
    : plan === june && !choice.atRule ? 'june' : 'budget'
  const compare = followUp ? split : plan
  const choosePoint = (id: string) => {
    if (id === 'june') onChange({ plan: june, early: false })
    else if (id === 'split') onChange({ plan: split, early: true })
    else onChange({ plan: compare, early: id === 'april', atRule: true })
  }
  const alternatives = (stage: 'budget' | 'april' | 'split', chosen?: HiringChoice['plan']) =>
    examples.flatMap((candidate, i) => {
      if (candidate === chosen || (i >= hiringPlans.length) !== (stage === 'split')) return []
      const option = options[i]
      const requireApril = stage !== 'budget'
      const failure = option.check(requireApril)
      return [{
        id: candidate.labelKey,
        selected: origin === stage && active === i,
        onSelect: () => onChange({ plan: candidate, early: requireApril }),
        content: (
          <>
            <span className="decision-row">
              <span className="font-medium">{t(candidate.labelKey)}</span>
              <strong className="tabular-nums">{option.cost}</strong>
            </span>
            <span className="decision-row">
              {chosen && <span className={muted}>{t('scenario.notChosen')}</span>}
              <span className="flex items-center gap-1 text-xs text-amber-800 dark:text-amber-300">
                <Verdict passed={!failure} compact={!!failure} />
                {failure}
              </span>
            </span>
          </>
        ),
      }]
    })
  const points: DecisionPoint[] = [
    {
      id: 'budget', date: '2026-02-01', version: 1, base: 0,
      title: t('scenario.budgetSet'), alternatives: alternatives('budget', june),
    },
    {
      id: 'june', date: '2026-02-15', version: 2, base: 1, adopted: true,
      title: t(june.labelKey), alternatives: [],
      note: (
        <div className="decision-reason">
          <strong className="tabular-nums">{options[2].cost}</strong>
          <p>{t('scenario.savings', { amount: money(options[0].total - options[2].total) })}</p>
        </div>
      ),
    },
    {
      id: 'april', date: '2026-03-01', version: 3, base: 2,
      title: t('scenario.aprilSet'), alternatives: alternatives('april', adopted ? split : undefined),
    },
  ]
  if (adopted) {
    points.push({
      id: 'split', date: '2026-03-15', version: 4, base: 3, adopted: true,
      title: t(split.labelKey), alternatives: alternatives('split'), focusOnMount: true,
    })
  }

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
            onChange={(e) => onChange({ plan: compare, early: e.target.checked })}
          />
          {t('scenario.early')}
        </label>
      </div>
      <DecisionTimeline points={points} showYear={false} origin={origin} choosePoint={choosePoint} />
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
            {t(plan.labelKey)}
            {(origin === 'june' || (origin === 'split' && !followUp)) && (
              <span className="text-xs text-emerald-700 dark:text-emerald-300">{t('scenario.adopted')}</span>
            )}
            <Verdict passed={result.passed} />
          </div>
          <p className={muted}>{explanation}</p>
        </div>
        {onAdopt && !adopted && early && (
          <button type="button" className={primary} onClick={onAdopt} disabled={plan !== split || !result.passed}>
            <Check className="size-3.5" aria-hidden />
            {t('scenario.adoptPlan')}
          </button>
        )}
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
