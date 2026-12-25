import { tint, toneFor } from '../../lib/databaseViews/presentation'
import type { RecordLinkStatus } from '../../lib/recordsApi'

export function LinkStatusBadge({ status }: { status: RecordLinkStatus }) {
  const tone = toneFor(status.key || status.name, status.index)
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-xs font-medium"
      style={{ background: tint(tone, 14) }}>
      <span className="size-1.5 rounded-full" style={{ background: tone }} aria-hidden />
      {status.name}
    </span>
  )
}
