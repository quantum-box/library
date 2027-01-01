import type { MessageKey } from '../i18n'

export type Priority = 'urgent' | 'high' | 'medium' | 'low' | 'none'
export type Status = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'cancelled'

export interface DatabaseRecord {
  id: string
  identifier: string
  title: string
  status: Status
  /**
   * Whether `status` came from a value the record really has. Without it,
   * `status` may be the default given to a document that has none, so screens
   * must not present it as fact. Copies cached before this field existed lack it.
   */
  statusKnown?: boolean
  priority: Priority
  assignee: string | null
  labels: string[]
  project: string
  createdAt: string
  updatedAt: string
  description: string
  orgUsername?: string
  repoUsername?: string
  operatorId?: string
}

/**
 * Status and priority presentation. `labelKey` is resolved through `t()` at
 * render time so a language switch relabels every board column, select, and
 * badge without rebuilding the record set.
 */
export const statusConfig: Record<
  Status,
  { labelKey: MessageKey; color: string; icon: string }
> = {
  backlog: { labelKey: 'status.backlog', color: 'var(--text-muted)', icon: '○' },
  todo: { labelKey: 'status.todo', color: 'var(--status-todo)', icon: '◎' },
  in_progress: { labelKey: 'status.inProgress', color: 'var(--status-progress)', icon: '◑' },
  in_review: { labelKey: 'status.inReview', color: 'var(--accent)', icon: '◕' },
  done: { labelKey: 'status.done', color: 'var(--status-done)', icon: '●' },
  cancelled: { labelKey: 'status.cancelled', color: 'var(--status-cancelled)', icon: '⊘' },
}

export const priorityConfig: Record<
  Priority,
  { labelKey: MessageKey; color: string; icon: string }
> = {
  urgent: { labelKey: 'priority.urgent', color: 'var(--priority-urgent)', icon: '⚡' },
  high: { labelKey: 'priority.high', color: 'var(--priority-high)', icon: '▲' },
  medium: { labelKey: 'priority.medium', color: 'var(--priority-medium)', icon: '■' },
  low: { labelKey: 'priority.low', color: 'var(--priority-low)', icon: '▽' },
  none: { labelKey: 'priority.none', color: 'var(--text-muted)', icon: '─' },
}
