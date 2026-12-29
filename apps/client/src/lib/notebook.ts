// Notebook data shared by the Git and local editors.
export type NotebookImage = { kind: 'png' | 'jpeg'; value: string }

export interface Execution {
  execution_count?: number
  formats?: ({ kind: 'stream' | 'display' | 'result' } | { kind: 'error'; ename: string; evalue: string })[]
  outputs: ({ kind: 'text' | 'stderr'; value: string } | NotebookImage)[]
  truncated: boolean
  unsupported: boolean
  failed: boolean
}

export type NotebookCell = { id?: string } & (
  | { cell_type: 'markdown'; source: string; attachments?: Record<string, NotebookImage> }
  | { cell_type: 'raw'; source: string }
  | { cell_type: 'code'; source: string; execution_count: number | null; outputs: Execution }
)

// An ordered edit contains only source changes. Unreferenced cells are removed.
export type NotebookCellEdit =
  | { kind: 'existing'; index: number; source?: string }
  | { kind: 'code'; source: string }
  | { kind: 'markdown'; source: string }

export interface NotebookContents {
  language: string | null
  cells: NotebookCell[]
}

export function hasOutput(result: Execution) {
  return result.outputs.length > 0 || result.truncated || result.unsupported
}

export function isPython(language: string) {
  return /^(python3?|py)$/i.test(language.trim())
}
