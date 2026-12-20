import { useI18n } from '../../i18n'
import { hiringPlans } from './model'
import { ScenarioTimeline, type TimelineSource } from './ScenarioTimeline'
import { Verdict } from './shared'

interface Option {
  passed: boolean
  cost: string
  failure: string
}

export function HiringOptions({
  active,
  select,
  options,
  ...timeline
}: TimelineSource & {
  active: number
  select: (index: number) => void
  options?: (Option | undefined)[]
}) {
  const { t } = useI18n()
  return (
    <ScenarioTimeline
      {...timeline}
      branches={hiringPlans.map((plan, i) => {
        const row = options?.[i]
        return {
          id: plan.labelKey,
          selected: i === active,
          onSelect: () => select(i),
          content: (
            <span className="scenario-hiring">
              <span className="font-medium">{t(plan.labelKey)}</span>
              {row && (
                <>
                  <strong className="text-base font-semibold tabular-nums">{row.cost}</strong>
                  <span className="flex items-center gap-1 text-xs text-amber-800 dark:text-amber-300">
                    <Verdict passed={row.passed} compact={!!row.failure} />
                    {row.failure}
                  </span>
                </>
              )}
            </span>
          ),
        }
      })}
    />
  )
}
