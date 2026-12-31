import { Button } from '@tachyon-sdk/native-ui'
import { ArrowLeft, Database, RefreshCw } from 'lucide-react'
import { useI18n } from '../i18n'

/** A record's page while it is being found, and once it cannot be. */
export function RecordRouteState({ recordIdentifier, error, onRetry, onClose }: {
  recordIdentifier: string
  /** Why the record cannot be opened. Absent while it is being looked for. */
  error?: string | null
  onRetry?: () => void
  onClose: () => void
}) {
  const { t } = useI18n()
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="record-route-state">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
        <Button variant="ghost" size="icon" className="size-7" onClick={onClose} aria-label={t('detail.backToData')}>
          <ArrowLeft className="size-4" aria-hidden="true" />
        </Button>
        <Database className="size-4 text-primary" aria-hidden="true" />
        <span className="truncate font-mono text-xs font-medium">{recordIdentifier}</span>
      </header>
      <div className="flex flex-1 items-center justify-center p-6 text-center" role={error ? 'alert' : 'status'}>
        <div>
          {error
            ? <Database className="mx-auto size-5 text-muted-foreground" aria-hidden="true" />
            : <RefreshCw className="mx-auto size-5 animate-spin text-primary" aria-hidden="true" />}
          <h1 className="mt-3 text-sm font-semibold">
            {t(!error ? 'detail.opening' : onRetry ? 'route.recordLoadFailed' : 'detail.notFound')}
          </h1>
          {(!onRetry || error !== t('route.recordLoadFailed')) && (
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">{error ?? t('detail.openingHint')}</p>
          )}
          {error && onRetry && (
            <Button variant="secondary" size="sm" className="mt-4" onClick={onRetry}>
              <RefreshCw aria-hidden="true" />
              {t('common.tryAgain')}
            </Button>
          )}
        </div>
      </div>
    </main>
  )
}
