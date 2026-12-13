import type { Priority, Status } from '../../data/mock'

export type DatabaseViewType = 'table' | 'list' | 'board' | 'workflow' | 'timeline'

export type RecordPropertyKey =
  | 'identifier'
  | 'status'
  | 'priority'
  | 'title'
  | 'assignee'
  | 'labels'
  | 'project'
  | 'updatedAt'

/** Built-in, read-only dates used when no schedule property is selected. */
export type TimelineDateField = 'createdAt' | 'updatedAt'

export type TimelineScale = 'day' | 'week' | 'month'

export interface DatabaseViewFilters {
  search: string
  /** Repository Select filters, keyed by property id and option id. */
  options?: Record<string, string>
  status?: Status
  priority?: Priority
  assignee?: string
  labels: string[]
  project?: string
}

export interface DatabaseViewSorting {
  id: RecordPropertyKey
  desc: boolean
}

export interface DatabaseViewBoardSettings {
  compact: boolean
  groupPropertyId?: string
  showEmpty?: boolean
}

export interface DatabaseViewTimelineSettings {
  startField: TimelineDateField
  scale: TimelineScale
  /** Stable ids, so renaming a Date column does not move anyone's bars. */
  startPropertyId?: string
  endPropertyId?: string
}

export interface DatabaseViewDefinition {
  id: string
  databaseId: string
  name: string
  type: DatabaseViewType
  filters: DatabaseViewFilters
  sorting: DatabaseViewSorting | null
  visibleProperties: RecordPropertyKey[]
  board: DatabaseViewBoardSettings
  timeline: DatabaseViewTimelineSettings
  workflowCanvasKey: string
  order: number
  createdAt: string
  updatedAt: string
}
