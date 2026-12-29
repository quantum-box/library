import type { Priority, Status } from '../../data/mock'
import type { LibraryTableLayout } from '../libraryTable/tableLayout'
import type { WorkflowCanvas } from '../workflows/workflowDb'
import type { WorkflowSettings } from '../workflows/workflowGraph'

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

export const filterOperators = [
  'is', 'isNot', 'empty', 'notEmpty', 'me', 'today', 'overdue', 'thisWeek', 'nextWeek',
  'currentPeriod', 'nextPeriod',
] as const

export interface ViewCondition {
  propertyId: string
  op: typeof filterOperators[number]
  values?: string[]
  /** IDs of the related records' Date fields. Boundaries are inclusive. */
  startId?: string
  endId?: string
}

export interface DatabaseViewFilters {
  conditions?: ViewCondition[]
  matchAny?: boolean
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

/** A repository view stores references and layout. Readers fetch records themselves. */
export interface SharedViewCanvas {
  selectedTemplateId: WorkflowCanvas['selectedTemplateId']
  nodes: Omit<WorkflowCanvas['nodes'][number], 'recordSnapshot'>[]
  edges: {
    id: string
    source: string
    target: string
    label?: string
    sourceHandle?: string
    targetHandle?: string
  }[]
  settings: WorkflowSettings
}

export interface DatabaseViewDefinition {
  /** Absent on personal views, including all existing account-synced views. */
  shared?: {
    revision: number
    layout?: LibraryTableLayout
    canvas?: SharedViewCanvas
  }
  /** Unsaved sort and columns of a personal view. The saved ones stay on the
   * reader's device, see `tableLayout.ts`. */
  layout?: LibraryTableLayout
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
