import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { GitBranch, GitFork, RotateCcw } from 'lucide-react'
import logo from '../../assets/brand/library-logo/library-logo-appbar.png'
import darkLogo from '../../assets/brand/library-logo/library-logo-appbar-dark.png'
import { useI18n } from '../../i18n'
import type { ScenarioBranch } from '../../lib/scenariosApi'
import type { Comparison } from './comparison'
import { ComparisonView } from './ComparisonView'
import { hiringComparison } from './hiringComparison'
import { HiringExample } from './HiringExample'
import { hiringPlans, type HiringChoice } from './model'
import { quiet } from './shared'

const initial: HiringChoice = { plan: hiringPlans[2], early: false }

// The public example uses only the built-in choices. It never opens a workspace.
export function PublicScenarioExample({
  startWithComparison,
  clearComparisonLink,
}: {
  startWithComparison?: boolean
  clearComparisonLink?: () => void
}) {
  const { t } = useI18n()
  const [choice, setChoice] = useState(initial)
  const [adopted, setAdopted] = useState(false)
  const [session, setSession] = useState<Record<string, ScenarioBranch[]>>({})
  // The default invitation highlights the viable February option. Selecting
  // another unchosen plan compares that specific decision, even if it failed.
  const rejected =
    (!choice.early && choice.plan !== hiringPlans[2]) ||
    (adopted && choice.early && hiringPlans.slice(0, 3).some((plan) => plan === choice.plan))
      ? choice
      : { plan: hiringPlans[3], early: false }
  function compare() {
    const key = [rejected.early, rejected.plan.labelKey].join('/')
    const branches = session[key] ?? []
    return hiringComparison(t, rejected, adopted, branches, (node) => {
      setSession((previous) => ({ ...previous, [key]: [...(previous[key] ?? []), node] }))
    })
  }
  const [comparison, setComparison] = useState<Comparison | undefined>(() =>
    startWithComparison ? compare() : undefined,
  )
  const back = () => {
    setComparison(undefined)
    clearComparisonLink?.()
  }
  const reset = () => {
    setSession({})
    back()
    setAdopted(false)
    setChoice(initial)
  }
  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-muted/20 text-foreground">
      <header className="border-b border-border bg-background">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3 sm:gap-3 sm:px-8">
          <Link to="/home" aria-label={t('home.title')}>
            <img src={logo} alt="" className="h-5 w-auto dark:hidden" />
            <img src={darkLogo} alt="" className="hidden h-5 w-auto dark:block" />
          </Link>
          <h1 className="flex min-w-0 items-center gap-1.5 border-l border-border pl-2 text-sm font-semibold sm:pl-3">
            <GitBranch className="hidden size-4 text-blue-600 sm:block" aria-hidden />
            {t('scenario.title')}
          </h1>
          <button type="button" className={`${quiet} ml-auto shrink-0`} onClick={reset}>
            <RotateCcw className="hidden size-3.5 min-[360px]:block" aria-hidden />
            {t('common.reset')}
          </button>
        </div>
      </header>
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-5 sm:px-8 sm:py-10">
        {comparison ? (
          <ComparisonView comparison={comparison} close={back} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-medium">
                {t('scenario.revisit', { title: t(rejected.plan.labelKey) })}
              </p>
              <button type="button" className="if-action" onClick={() => setComparison(compare())}>
                <GitFork size={14} aria-hidden />
                {t('scenario.whatIf')}
              </button>
            </div>
            <p className="text-sm leading-6">
              {adopted
                ? t('scenario.intro')
                : t('scenario.walkthrough', {
                    plan: t('scenario.planC'),
                    condition: t('scenario.early'),
                    action: t('scenario.adoptPlan'),
                  })}
            </p>
            <HiringExample
              choice={choice}
              onChange={setChoice}
              adopted={adopted}
              onAdopt={() => setAdopted(true)}
            />
          </>
        )}
        {!comparison && (
          <p className="text-sm leading-6 text-muted-foreground">
            {t('scenario.startInRepo', { tab: t('scenario.title'), action: t('scenario.new') })}{' '}
            {t('scenario.ruleStep', { action: t('scenario.branch') })}
          </p>
        )}
      </div>
    </main>
  )
}
