import { CloudOff, TriangleAlert } from 'lucide-react'
import { useI18n } from '../i18n'
import type { LiveBodyMode } from '../lib/photonLive/liveBody'

/**
 * What the body editor says about Live.
 *
 * Live is auxiliary: the editor is mounted, editable and saving whether or
 * not a room ever answers, so connection progress is not news. Whether the
 * body is saved, and a lost connection, are in the data screen app bar with
 * the rest of the record. What is worth a line here is only that the room
 * has stopped carrying the body, which the app bar has no space to explain.
 */
export function PhotonLiveStatus({ mode }: { mode: LiveBodyMode }) {
  const { t } = useI18n()
  if (mode !== 'conflict' && mode !== 'unavailable') return null

  // Unavailable is not destructive: the body is still editable and still
  // being saved, it is simply no longer shared with anyone else.
  const Icon = mode === 'conflict' ? TriangleAlert : CloudOff
  return (
    <div
      className="mb-2 flex min-h-5 items-center gap-1.5 text-xs text-muted-foreground"
      data-testid="data-editor-live-status"
      role="status"
      aria-live="polite"
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{t(mode === 'conflict' ? 'dataEditor.liveConflict' : 'dataEditor.liveUnavailable')}</span>
    </div>
  )
}
