import { normalizeWorkflowSettings, normalizeWorkflowTemplateId, type WorkflowSettings } from './workflowGraph'
import { PGlite } from '@electric-sql/pglite'
import type { Edge, XYPosition } from '@xyflow/react'
import { appKitConfig } from '../../app/kitConfig'
import type { Priority, Status } from '../../data/mock'

export type WorkflowCanvasTemplateId = 'business-flow' | 'tree'

export interface PersistedWorkflowCanvasNode {
  id: string
  recordId: string
  templateId: WorkflowCanvasTemplateId
  position: XYPosition
  recordSnapshot?: {
    id: string
    identifier: string
    title: string
    description: string
    status: Status
    priority: Priority
  }
}

export interface WorkflowCanvas {
  databaseId: string
  selectedTemplateId: WorkflowCanvasTemplateId
  nodes: PersistedWorkflowCanvasNode[]
  edges: Edge[]
  updatedAt: string
  settings?: WorkflowSettings
}

interface WorkflowCanvasRow {
  database_id: string
  selected_template_id: string
  nodes_json: string
  edges_json: string
  updated_at: string
  settings_json: string
}

let dbPromise: Promise<PGlite> | null = null

/**
 * Opened on first use, never at import: the router pulls this module into every
 * page, and public pages must not download PGlite (about 8 MB).
 */
function workflowDb(): Promise<PGlite> {
  if (!dbPromise) {
    dbPromise = openWorkflowDb().catch((error: unknown) => {
      // Do not memoize a failure: a transient WASM fetch should stay retryable.
      dbPromise = null
      throw error
    })
  }
  return dbPromise
}

async function openWorkflowDb(): Promise<PGlite> {
  const db = await PGlite.create({
    dataDir: appKitConfig.workflows.pgliteDataDir,
    relaxedDurability: false,
  })
  try {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_canvases (
        database_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        selected_template_id TEXT NOT NULL,
        nodes_json TEXT NOT NULL,
        edges_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, database_id)
      );

      ALTER TABLE workflow_canvases ADD COLUMN IF NOT EXISTS settings_json TEXT NOT NULL DEFAULT '{}';

      CREATE INDEX IF NOT EXISTS workflow_canvases_workspace_updated_idx
        ON workflow_canvases (workspace_id, updated_at DESC);
    `)
  } catch (error) {
    // A retry opens the same data directory, so release this connection first.
    await db.close().catch(() => undefined)
    throw error
  }
  return db
}

function parseJsonArray<T>(value: string): T[] {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function toWorkflowCanvas(row: WorkflowCanvasRow): WorkflowCanvas {
  const selectedTemplateId = normalizeWorkflowTemplateId(row.selected_template_id)

  return {
    databaseId: row.database_id,
    selectedTemplateId,
    nodes: parseJsonArray<PersistedWorkflowCanvasNode>(row.nodes_json).map((node) => ({
      ...node, templateId: normalizeWorkflowTemplateId(node.templateId),
    })),
    edges: parseJsonArray<Edge>(row.edges_json),
    updatedAt: row.updated_at,
    settings: normalizeWorkflowSettings(JSON.parse(row.settings_json || '{}')),
  }
}

export async function getWorkflowCanvas(
  databaseId: string
): Promise<WorkflowCanvas | null> {
  const db = await workflowDb()
  const result = await db.query<WorkflowCanvasRow>(
    `
      SELECT database_id, selected_template_id, nodes_json, edges_json, updated_at, settings_json
      FROM workflow_canvases
      WHERE workspace_id = $1 AND database_id = $2
      LIMIT 1
    `,
    [appKitConfig.workspace.id, databaseId]
  )

  return result.rows[0] ? toWorkflowCanvas(result.rows[0]) : null
}

export async function saveWorkflowCanvas(input: {
  databaseId: string
  selectedTemplateId: WorkflowCanvasTemplateId
  nodes: PersistedWorkflowCanvasNode[]
  edges: Edge[]
  settings?: WorkflowSettings
}): Promise<WorkflowCanvas> {
  const db = await workflowDb()
  const updatedAt = new Date().toISOString()

  const result = await db.query<WorkflowCanvasRow>(
    `
      INSERT INTO workflow_canvases (
        database_id,
        workspace_id,
        selected_template_id,
        nodes_json,
        edges_json,
        updated_at,
        settings_json
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (workspace_id, database_id)
      DO UPDATE SET
        selected_template_id = EXCLUDED.selected_template_id,
        nodes_json = EXCLUDED.nodes_json,
        edges_json = EXCLUDED.edges_json,
        updated_at = EXCLUDED.updated_at,
        settings_json = EXCLUDED.settings_json
      RETURNING database_id, selected_template_id, nodes_json, edges_json, updated_at, settings_json
    `,
    [
      input.databaseId,
      appKitConfig.workspace.id,
      input.selectedTemplateId,
      JSON.stringify(input.nodes),
      JSON.stringify(input.edges),
      updatedAt,
      JSON.stringify(normalizeWorkflowSettings(input.settings)),
    ]
  )

  return toWorkflowCanvas(result.rows[0])
}
