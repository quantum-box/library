import { useI18n } from '../../i18n'
import { hiringPlans } from './model'
import { Verdict, muted } from './shared'

interface Option {
  passed: boolean
  cost: string
  failure: string
}

export function HiringOptions({
  active,
  select,
  options,
}: {
  active: number
  select: (index: number) => void
  options?: (Option | undefined)[]
}) {
  const { t } = useI18n()
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {hiringPlans.map((plan, i) => {
        const row = options?.[i]
        return (
          <button
            type="button"
            key={plan.labelKey}
            aria-pressed={i === active}
            onClick={() => select(i)}
            className={`flex min-w-0 flex-wrap items-center justify-between gap-1.5 rounded-lg border p-3 text-left text-sm hover:bg-muted/60 ${i === active ? 'border-blue-500 bg-blue-500/10' : 'border-border'}`}
          >
            <span className="font-medium">{t(plan.labelKey)}</span>
            {row && (
              <>
                <span aria-hidden>
                  <Verdict compact passed={row.passed} />
                </span>
                <span className={`${muted} w-full tabular-nums`}>
                  {row.cost} ·{' '}
                  {row.passed ? (
                    t('scenario.passed')
                  ) : (
                    <span className="text-amber-800 dark:text-amber-300">
                      {row.failure && <span className="sr-only">{t('scenario.failed')} </span>}
                      {row.failure || t('scenario.failed')}
                    </span>
                  )}
                </span>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}
