// Row and column edits on the table that holds the cursor.
import {
  TableMap, addColumnAfter, addColumnBefore, addRowAfter, addRowBefore,
  deleteColumn, deleteRow, goToNextCell, isInTable, selectionCell,
} from 'prosemirror-tables'
import type { recordBodySchema } from '../src/components/blocknote/schema'

export type Editor = typeof recordBodySchema.BlockNoteEditor
export type Axis = 'row' | 'column'

export interface Cell {
  id: string
  pos: number
  row: number
  col: number
  rows: number
  cols: number
  /** No merged cells, so rows and columns can be handled as a plain grid. */
  simple: boolean
}

interface GridCell { type: 'tableCell'; content: unknown[]; props: Record<string, unknown> }
interface Grid {
  type: 'tableContent'
  columnWidths: (number | undefined)[]
  headerRows?: number
  headerCols?: number
  rows: { cells: GridCell[] }[]
}

export function currentCell(editor: Editor): Cell | null {
  const state = editor.prosemirrorState
  if (!isInTable(state)) return null
  const $cell = selectionCell(state)
  const table = $cell.node(-1)
  const map = TableMap.get(table)
  const rect = map.findCell($cell.pos - $cell.start(-1))
  let cells = 0
  table.forEach((row) => { cells += row.childCount })
  return {
    id: $cell.node(-2).attrs.id,
    pos: $cell.pos,
    row: rect.top,
    col: rect.left,
    rows: map.height,
    cols: map.width,
    simple: cells === map.width * map.height,
  }
}

export function grid(editor: Editor, id: string): Grid | null {
  const block = editor.getBlock(id)
  return block?.type === 'table' ? block.content as unknown as Grid : null
}

/** Rewrites the table as one undo step; the grid keeps its header row and
 *  column in place whichever rows move through them. */
export function editGrid(editor: Editor, id: string, change: (content: Grid) => void) {
  const before = grid(editor, id)
  if (!before) return
  const content = structuredClone(before)
  change(content)
  editor.updateBlock(id, { type: 'table', content } as unknown as Parameters<Editor['updateBlock']>[1])
}

/** Puts the cursor in a cell, which the rewrite above loses. */
export function selectCell(editor: Editor, id: string, row: number, col: number) {
  const view = editor.prosemirrorView
  const table = view?.dom.querySelector<HTMLTableElement>(`.bn-block-outer[data-id="${CSS.escape(id)}"] table`)
  const paragraph = table?.rows[row]?.cells[col]?.querySelector('p')
  if (view && paragraph) {
    editor._tiptapEditor.commands.setTextSelection(view.posAtDOM(paragraph, paragraph.childNodes.length))
  }
}

const empty = (cell: GridCell): GridCell => ({ ...cell, content: [] })

export function insert(editor: Editor, cell: Cell, axis: Axis, at: number, copyOf?: number) {
  if (!cell.simple) {
    const after = at > (axis === 'row' ? cell.row : cell.col)
    editor.exec(axis === 'row' ? (after ? addRowAfter : addRowBefore) : (after ? addColumnAfter : addColumnBefore))
    return
  }
  editGrid(editor, cell.id, (content) => {
    const from = copyOf ?? Math.max(0, at - 1)
    const make = copyOf === undefined ? empty : (source: GridCell) => structuredClone(source)
    if (axis === 'row') {
      content.rows.splice(at, 0, { cells: content.rows[from].cells.map(make) })
    } else {
      for (const row of content.rows) row.cells.splice(at, 0, make(row.cells[from]))
      content.columnWidths.splice(at, 0, content.columnWidths[from])
    }
  })
  selectCell(editor, cell.id, axis === 'row' ? at : cell.row, axis === 'row' ? cell.col : at)
}

export function remove(editor: Editor, cell: Cell, axis: Axis) {
  if ((axis === 'row' ? cell.rows : cell.cols) === 1) {
    editor.removeBlocks([cell.id])
    return
  }
  if (!cell.simple) {
    editor.exec(axis === 'row' ? deleteRow : deleteColumn)
    return
  }
  editGrid(editor, cell.id, (content) => {
    if (axis === 'row') {
      content.rows.splice(cell.row, 1)
    } else {
      for (const row of content.rows) row.cells.splice(cell.col, 1)
      content.columnWidths.splice(cell.col, 1)
    }
  })
  selectCell(
    editor, cell.id,
    axis === 'row' ? Math.min(cell.row, cell.rows - 2) : cell.row,
    axis === 'row' ? cell.col : Math.min(cell.col, cell.cols - 2),
  )
}

export function move(editor: Editor, cell: Cell, axis: Axis, to: number) {
  const from = axis === 'row' ? cell.row : cell.col
  if (!cell.simple || to === from || to < 0 || to >= (axis === 'row' ? cell.rows : cell.cols)) return
  const shift = <T,>(list: T[]) => { list.splice(to, 0, list.splice(from, 1)[0]) }
  editGrid(editor, cell.id, (content) => {
    if (axis === 'row') {
      shift(content.rows)
    } else {
      for (const row of content.rows) shift(row.cells)
      shift(content.columnWidths)
    }
  })
  selectCell(editor, cell.id, axis === 'row' ? to : cell.row, axis === 'row' ? cell.col : to)
}

/** Applies a change to every cell of the row or column. */
export function editCells(editor: Editor, cell: Cell, axis: Axis, change: (cell: GridCell) => GridCell) {
  editGrid(editor, cell.id, (content) => {
    content.rows.forEach((row, r) => {
      row.cells = row.cells.map((each, c) => (axis === 'row' ? r === cell.row : c === cell.col) ? change(each) : each)
    })
  })
  selectCell(editor, cell.id, cell.row, cell.col)
}

export const clear = (editor: Editor, cell: Cell, axis: Axis) => editCells(editor, cell, axis, empty)

export function toggleHeader(editor: Editor, id: string, axis: Axis) {
  editGrid(editor, id, (content) => {
    if (axis === 'row') content.headerRows = content.headerRows ? 0 : 1
    else content.headerCols = content.headerCols ? 0 : 1
  })
}

export function setWidth(editor: Editor, cell: Cell, width: number) {
  editGrid(editor, cell.id, (content) => { content.columnWidths[cell.col] = Math.round(width) })
  selectCell(editor, cell.id, cell.row, cell.col)
}

/** Next or previous cell; past the last one, a new row, as Tab does in Notion. */
export function step(editor: Editor, cell: Cell, direction: 1 | -1) {
  if (editor.exec(goToNextCell(direction)) || direction < 0) return
  insert(editor, cell, 'row', cell.rows)
  selectCell(editor, cell.id, cell.rows, 0)
}
