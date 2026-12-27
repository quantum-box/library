import { summaryColumn, type LibraryTableLayout } from '../libraryTable/tableLayout'
import { shareableUrl } from '../shareUrl'
import { splitRepoDatabaseId } from '../ui/dataLocation'
import type { WorkflowCanvas } from '../workflows/workflowDb'
import { normalizeWorkflowSettings, normalizeWorkflowTemplateId } from '../workflows/workflowGraph'
import { databaseViewUrlParam, normalizeDatabaseView } from './databaseViews'
import type { DatabaseViewDefinition, DatabaseViewFilters, SharedViewCanvas } from './types'

interface ViewSettings {
  layout?: LibraryTableLayout
  canvas?: SharedViewCanvas
}

export interface RepositoryView {
  id: string
  revision: number
  definition: Pick<DatabaseViewDefinition, 'name' | 'type' | 'visibleProperties'> &
    Partial<Pick<DatabaseViewDefinition, 'board' | 'timeline' | 'sorting'>> & ViewSettings & {
      filters: Omit<DatabaseViewFilters, 'search'>
    }
}

export interface RepositoryViewList {
  canEdit: boolean
  items: RepositoryView[]
}

export const SHARED_VIEW_PREFIX = 'shared-'

/** Links open the saved view, without the current record, search or draft. */
export function repositoryViewUrl(view: DatabaseViewDefinition, href: string) {
  const repo = splitRepoDatabaseId(view.databaseId)
  const param = databaseViewUrlParam(view)
  if (!view.shared || !repo || !param?.startsWith(SHARED_VIEW_PREFIX)) return null
  const address = new URL(shareableUrl(href))
  address.pathname = `/${encodeURIComponent(repo.organization)}/${encodeURIComponent(repo.repository)}/data`
  address.search = new URLSearchParams({ view: param }).toString()
  address.hash = ''
  return address.toString()
}

export function repositoryViewPath(view: DatabaseViewDefinition) {
  const param = databaseViewUrlParam(view)
  if (!view.shared || !param?.startsWith(SHARED_VIEW_PREFIX)) throw new TypeError('Invalid shared view')
  const id = param.slice(SHARED_VIEW_PREFIX.length)
  return `views/${encodeURIComponent(id)}?revision=${view.shared.revision}`
}

// Local canvases contain record snapshots for offline use. Serialize only
// references, topology and the fields users can configure in this view.
export function sharedViewCanvas(canvas: Pick<WorkflowCanvas, 'selectedTemplateId' | 'nodes' | 'edges' | 'settings'>): SharedViewCanvas {
  const ids = new Set(canvas.nodes.map((node) => node.id))
  return {
    selectedTemplateId: normalizeWorkflowTemplateId(canvas.selectedTemplateId),
    nodes: canvas.nodes.map(({ id, recordId, templateId, position: { x, y } }) => ({
      id, recordId, templateId: normalizeWorkflowTemplateId(templateId), position: { x, y },
    })),
    edges: canvas.edges.filter(({ source, target }) => ids.has(source) && ids.has(target))
      .map(({ id, source, target, label, sourceHandle, targetHandle }) => ({
        id, source, target,
        ...(typeof label === 'string' ? { label } : {}),
        ...(sourceHandle ? { sourceHandle } : {}),
        ...(targetHandle ? { targetHandle } : {}),
      })),
    settings: normalizeWorkflowSettings(canvas.settings),
  }
}

export function repositoryViewDefinition(
  view: DatabaseViewDefinition,
  settings: ViewSettings = view.shared ?? {},
): RepositoryView['definition'] {
  const { name, type, visibleProperties, filters, sorting, board, timeline } = normalizeDatabaseView(view)
  const { options, conditions, matchAny, status, priority, assignee, labels, project } = filters
  const { layout, canvas } = settings
  return {
    name, type, visibleProperties, sorting,
    filters: { options, conditions, matchAny, status, priority, assignee, labels, project },
    ...(type === 'board' ? { board } : {}),
    ...(type === 'timeline' ? { timeline } : {}),
    ...(type === 'workflow' && canvas ? { canvas: sharedViewCanvas(canvas) } : {}),
    ...(type !== 'workflow' && layout ? {
      layout: {
        order: layout.order, hidden: layout.hidden, widths: layout.widths,
        ...(layout.summary ? { summary: summaryColumn(layout.summary) } : {}),
        hierarchy: layout.hierarchy, showUpdatedAt: layout.showUpdatedAt,
        sort: layout.sort && { id: layout.sort.id, desc: layout.sort.desc },
      },
    } : {}),
  }
}

export function fromRepositoryView(databaseId: string, { id, revision, definition }: RepositoryView): DatabaseViewDefinition {
  const { name, type, visibleProperties, filters, sorting, board, timeline, layout, canvas } = definition
  return normalizeDatabaseView({
    id: `${databaseId}:${type}:${SHARED_VIEW_PREFIX}${id}`, databaseId,
    name, type, visibleProperties, filters: { ...filters, search: '' }, sorting, board, timeline,
    shared: { revision, layout, canvas },
  })
}
