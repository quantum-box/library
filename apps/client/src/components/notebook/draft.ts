import { hasOutput, type Execution, type NotebookCell, type NotebookCellEdit, type NotebookContents } from '../../lib/notebook'

export const emptyOutput: Execution = { outputs: [], failed: false, truncated: false, unsupported: false }

export interface DraftCell {
  // A stable React key keeps a running cell attached to its own controls
  // even if an insertion changes every following index.
  key: number
  index?: number
  original: NotebookCell
  source: string
  live?: Execution
}

export interface CellEditor {
  cells: DraftCell[]
  locked: boolean
  update: (transform: (cells: DraftCell[]) => DraftCell[]) => void
}

export function initialCells(notebook: NotebookContents): DraftCell[] {
  return notebook.cells.map((original, index) => ({ key: index, index, original, source: original.source }))
}

export function cellEdit({ index, original, source }: DraftCell): NotebookCellEdit {
  if (index === undefined) return { kind: original.cell_type === 'code' ? 'code' : 'markdown', source }
  if (source === original.source) return { kind: 'existing', index }
  return { kind: 'existing', index, source }
}

export function persisted(cell: DraftCell) {
  return cell.live && !cell.live.unsupported && !cell.live.truncated ? cell.live : undefined
}

export function clearsResults({ original, source, live }: DraftCell) {
  return original.cell_type === 'code' && source !== original.source && !live
    && (original.execution_count !== null || hasOutput(original.outputs))
}

export function hasCellChanges(cells: DraftCell[], count: number) {
  return count !== cells.length || cells.some(
    (cell, index) => cell.index !== index || cell.source !== cell.original.source || persisted(cell),
  )
}
