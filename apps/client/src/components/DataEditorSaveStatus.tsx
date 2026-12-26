import { useEffect, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@tachyon-sdk/native-ui'
import { Check, RefreshCw, TriangleAlert, WifiOff } from 'lucide-react'
import { useI18n, type MessageKey } from '../i18n'
import { recordSaveStatus, type RecordSaveInput, type RecordSaveStatus } from '../lib/libraryTable/recordSaveStatus'

/**
 * How long a lost Live room has to stay lost before the app bar says so,
 * and how long a return has to last before the indicator leaves.
 *
 * The room is marked disconnected on every socket failure, then tries again
 * after a 1s backoff, and the browser's own online/offline events flap the
 * same way. Painting that at once is what made the old banner flicker and
 * shove the article down. Two seconds covers one reconnect attempt; a short
 * return is ignored so the indicator does not blink off and straight back on.
 */
export const LIVE_OFFLINE_SHOW_DELAY_MS = 2_000
export const LIVE_OFFLINE_HIDE_DELAY_MS = 800

const PRESENTATION: Record<RecordSaveStatus, {
  labelKey: MessageKey
  icon: typeof Check
  tone?: string
  iconTone?: string
}> = {
  failed: { labelKey: 'dataEditor.saveFailedShort', icon: TriangleAlert, tone: 'text-destructive' },
  offline: { labelKey: 'dataEditor.liveOfflineShort', icon: WifiOff },
  saving: { labelKey: 'workflow.saving', icon: RefreshCw, iconTone: 'animate-spin motion-reduce:animate-none' },
  unsaved: { labelKey: 'notebook.unsaved', icon: TriangleAlert },
  saved: { labelKey: 'common.saved', icon: Check, iconTone: 'text-status-done' },
}

/**
 * Whether the record on screen is saved, in the data screen app bar.
 *
 * The title, the properties, the body and Live all report here, so the bar
 * never says two things at once. An icon with a short label; on a phone the
 * icon alone, with the label still there for a screen reader. The element
 * stays mounted while it is empty, so that a change in it is announced.
 */
export function DataEditorSaveStatus({ error, ...input }: RecordSaveInput & { error?: string | null }) {
  const { t } = useI18n()
  const offline = useHeldFlag(input.offline, LIVE_OFFLINE_SHOW_DELAY_MS, LIVE_OFFLINE_HIDE_DELAY_MS)
  const status = recordSaveStatus({ ...input, offline })
  const shown = status ? PRESENTATION[status] : undefined
  const Icon = shown?.icon
  const label = shown && t(shown.labelKey)
  const summary = status === 'offline' ? t('dataEditor.liveOffline') : status === 'failed' && error ? error : label

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="data-editor-save-status"
          role="status"
          aria-live="polite"
          aria-label={status === 'offline' ? summary : label}
          className={`relative inline-flex shrink-0 items-center gap-1 text-xs ${shown?.tone ?? 'text-muted-foreground'}`}
        >
          {Icon ? <Icon className={`size-3.5 shrink-0 ${shown?.iconTone ?? ''}`} aria-hidden="true" /> : null}
          {label ? <span className="sr-only sm:not-sr-only">{label}</span> : null}
        </span>
      </TooltipTrigger>
      {summary ? <TooltipContent side="bottom">{summary}</TooltipContent> : null}
    </Tooltip>
  )
}

/**
 * Follows `value`, but only after it has held for the delay in that direction.
 * A blip that ends first never changes what is shown.
 */
function useHeldFlag(value: boolean, showDelayMs: number, hideDelayMs: number): boolean {
  const [held, setHeld] = useState(false)

  useEffect(() => {
    const delay = value ? showDelayMs : hideDelayMs
    const timer = window.setTimeout(() => setHeld(value), delay)
    return () => window.clearTimeout(timer)
  }, [hideDelayMs, showDelayMs, value])

  return held
}
