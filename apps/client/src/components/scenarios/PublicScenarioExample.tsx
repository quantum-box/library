import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { GitBranch, RotateCcw } from 'lucide-react'
import logo from '../../assets/brand/library-logo/library-logo-appbar.png'
import darkLogo from '../../assets/brand/library-logo/library-logo-appbar-dark.png'
import { useI18n } from '../../i18n'
import { HiringExample } from './HiringExample'
import { hiringPlans, type HiringChoice } from './model'
import { quiet } from './shared'

const initial: HiringChoice = { plan: hiringPlans[2], early: false }

// The public example uses only the built-in choices. It never opens a workspace.
export function PublicScenarioExample() {
  const { t } = useI18n()
  const [choice, setChoice] = useState(initial)
  const [adopted, setAdopted] = useState(false)
  const reset = () => {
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
        <p className="text-sm leading-6">
          {adopted ? t('scenario.intro') : t('scenario.walkthrough', {
            plan: t('scenario.planC'), condition: t('scenario.early'), action: t('scenario.adoptPlan'),
          })}
        </p>
        <HiringExample choice={choice} onChange={setChoice} adopted={adopted} onAdopt={() => setAdopted(true)} />
        <p className="text-sm leading-6 text-muted-foreground">
          {t('scenario.startInRepo', { tab: t('scenario.title'), action: t('scenario.new') })}{' '}
          {t('scenario.ruleStep', { action: t('scenario.branch') })}
        </p>
      </div>
    </main>
  )
}
