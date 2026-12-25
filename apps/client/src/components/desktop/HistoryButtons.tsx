import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useI18n } from '../../i18n'
import { useHistoryAvailability } from '../../lib/desktop/useHistoryAvailability'

/** Back and forward through the pages this tab has shown. */
export function HistoryButtons({ className = '', beforeNavigate = (proceed) => proceed() }: {
  className?: string
  beforeNavigate?: (proceed: () => void) => void
}) {
  const { t } = useI18n()
  const { canGoBack, canGoForward } = useHistoryAvailability()
  const buttons = [
    { id: 'back', label: t('common.back'), icon: ChevronLeft, enabled: canGoBack, go: () => window.history.back() },
    { id: 'forward', label: t('windowTabs.forward'), icon: ChevronRight, enabled: canGoForward, go: () => window.history.forward() },
  ]

  return (
    <div className={`flex items-center ${className}`}>
      {buttons.map(({ id, label, icon: Icon, enabled, go }) => (
        <button
          key={id}
          type="button"
          data-testid={`history-${id}`}
          aria-label={label}
          title={label}
          disabled={!enabled}
          onClick={() => beforeNavigate(go)}
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          <Icon className="size-4" aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}
