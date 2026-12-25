// Notion's table controls for a touch screen, around the cell with the cursor:
// a handle on its column and its row (tap for a menu, drag to reorder), "+"
// along the right and bottom edges, and a grip to resize the column.
import { useEffect, useRef, useState } from 'react'
import { GripHorizontal, GripVertical, Plus } from 'lucide-react'
import { showSheet, type Action } from './sheet'
import {
  clear, currentCell, editCells, grid, insert, move, remove, setWidth, toggleHeader,
  type Axis, type Cell, type Editor,
} from './tableOps'

interface Box { top: number; left: number; width: number; height: number }
interface Layout { cell: Cell; cellBox: Box; table: Box; view: Box }

const MIN_WIDTH = 60

function box(element: Element, origin: DOMRect): Box {
  const rect = element.getBoundingClientRect()
  return { top: rect.top - origin.top, left: rect.left - origin.left, width: rect.width, height: rect.height }
}

function measure(editor: Editor, root: HTMLElement): (Layout & { element: HTMLTableElement }) | null {
  const cell = currentCell(editor)
  const td = cell && editor.prosemirrorView?.nodeDOM(cell.pos)
  if (!cell || !(td instanceof HTMLElement)) return null
  const element = td.closest('table')
  const wrapper = td.closest('.tableWrapper')
  if (!element || !wrapper) return null
  const origin = root.getBoundingClientRect()
  return { cell, element, cellBox: box(td, origin), table: box(element, origin), view: box(wrapper, origin) }
}

/** The row or column under the finger, and the edge the dragged one lands on. */
function target(table: HTMLTableElement, axis: Axis, from: number, at: number) {
  const lines = axis === 'row' ? [...table.rows] : [...table.rows[0].cells]
  const edges = lines.map((line) => {
    const rect = line.getBoundingClientRect()
    return axis === 'row' ? [rect.top, rect.bottom] : [rect.left, rect.right]
  })
  let to = edges.findIndex(([, end]) => at < end)
  if (to < 0) to = edges.length - 1
  return { to, edge: edges[to][to > from ? 1 : 0] }
}

export function TableTools({ editor, root, rich }: { editor: Editor; root: HTMLElement; rich: boolean }) {
  const [layout, setLayout] = useState<Layout | null>(null)
  const [line, setLine] = useState<{ axis: Axis; edge: number } | null>(null)
  const drag = useRef<{ axis: Axis; start: number; moved: boolean } | null>(null)
  const resize = useRef<{ x: number; width: number; now: number } | null>(null)
  // Tools stay after their own menu took the keyboard away, until a tap elsewhere.
  const kept = useRef(false)

  const refresh = useRef(() => {})
  refresh.current = () => {
    const shown = kept.current || root.contains(document.activeElement)
    setLayout(shown ? measure(editor, root) : null)
  }

  useEffect(() => {
    let frame = 0
    const later = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => refresh.current())
    }
    const pressed = (event: PointerEvent) => {
      if (!(event.target as Element).closest('.table-tools')) { kept.current = false; later() }
    }
    const offs = [editor.onSelectionChange(later), editor.onChange(later)]
    const resized = new ResizeObserver(later)
    resized.observe(root)
    // Tables scroll sideways on their own; scroll events do not bubble.
    root.addEventListener('scroll', later, true)
    root.addEventListener('focusin', later)
    root.addEventListener('focusout', later)
    document.addEventListener('pointerdown', pressed)
    return () => {
      cancelAnimationFrame(frame)
      offs.forEach((off) => off?.())
      resized.disconnect()
      root.removeEventListener('scroll', later, true)
      root.removeEventListener('focusin', later)
      root.removeEventListener('focusout', later)
      document.removeEventListener('pointerdown', pressed)
    }
  }, [editor, root])

  if (!layout) return null
  const { cell, cellBox, table, view } = layout
  const right = Math.min(table.left + table.width, view.left + view.width)
  const left = Math.max(table.left, view.left)
  const middle = cellBox.left + cellBox.width / 2
  const cellRight = cellBox.left + cellBox.width
  const content = grid(editor, cell.id)

  const handle = (axis: Axis) => ({
    onPointerDown: (event: React.PointerEvent) => {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { axis, start: axis === 'row' ? event.clientY : event.clientX, moved: false }
    },
    onPointerMove: (event: React.PointerEvent) => {
      const held = drag.current
      const element = measure(editor, root)?.element
      if (!held || !element || !cell.simple) return
      const at = axis === 'row' ? event.clientY : event.clientX
      if (!held.moved && Math.abs(at - held.start) < 8) return
      held.moved = true
      const origin = root.getBoundingClientRect()
      const { edge } = target(element, axis, axis === 'row' ? cell.row : cell.col, at)
      setLine({ axis, edge: edge - (axis === 'row' ? origin.top : origin.left) })
    },
    onPointerUp: (event: React.PointerEvent) => {
      const held = drag.current
      drag.current = null
      setLine(null)
      if (!held) return
      kept.current = true
      const element = measure(editor, root)?.element
      if (held.moved && element) {
        const at = axis === 'row' ? event.clientY : event.clientX
        move(editor, cell, axis, target(element, axis, axis === 'row' ? cell.row : cell.col, at).to)
      } else {
        showSheet({
          title: axis === 'row' ? '行' : '列',
          actions: actions(axis),
          pickColor: rich && cell.simple
            ? (prop, color) => editCells(editor, cell, axis, (each) => ({ ...each, props: { ...each.props, [prop]: color } }))
            : undefined,
        })
      }
    },
    onPointerCancel: () => { drag.current = null; setLine(null) },
  })

  const actions = (axis: Axis): Action[] => {
    const row = axis === 'row'
    const at = row ? cell.row : cell.col
    const last = (row ? cell.rows : cell.cols) - 1
    const list: (Action | false)[] = [
      rich && cell.simple && at === 0 && {
        label: row ? '見出し行' : '見出し列',
        checked: Boolean(row ? content?.headerRows : content?.headerCols),
        run: () => toggleHeader(editor, cell.id, axis),
      },
      { label: row ? '上に行を追加' : '左に列を追加', run: () => insert(editor, cell, axis, at) },
      { label: row ? '下に行を追加' : '右に列を追加', run: () => insert(editor, cell, axis, at + 1) },
      cell.simple && at > 0 && { label: row ? '上へ移動' : '左へ移動', run: () => move(editor, cell, axis, at - 1) },
      cell.simple && at < last && { label: row ? '下へ移動' : '右へ移動', run: () => move(editor, cell, axis, at + 1) },
      cell.simple && { label: '複製', run: () => insert(editor, cell, axis, at + 1, at) },
      cell.simple && { label: '内容を消去', run: () => clear(editor, cell, axis) },
      { label: row ? '行を削除' : '列を削除', danger: true, run: () => remove(editor, cell, axis) },
    ]
    return list.filter((action): action is Action => Boolean(action))
  }

  const keepFocus = (event: React.PointerEvent) => event.preventDefault()

  return (
    <div className="table-tools">
      <div className="cell-ring" style={{
        top: cellBox.top, height: cellBox.height,
        left: Math.max(cellBox.left, left), width: Math.max(0, Math.min(cellRight, right) - Math.max(cellBox.left, left)),
      }} />
      {middle > left && middle < right && (
        <button type="button" className="column-handle" aria-label="列を操作"
          style={{ top: table.top, left: middle }} {...handle('column')}>
          <GripHorizontal size={14} />
        </button>
      )}
      <button type="button" className="row-handle" aria-label="行を操作"
        style={{ top: cellBox.top + cellBox.height / 2, left }} {...handle('row')}>
        <GripVertical size={14} />
      </button>
      {cell.simple && (
        <>
          <button type="button" className="extend" aria-label="下に行を追加" onPointerDown={keepFocus}
            style={{ top: table.top + table.height + 4, left, width: right - left, height: 22 }}
            onClick={() => insert(editor, cell, 'row', cell.rows)}>
            <Plus size={14} />
          </button>
          {table.left + table.width <= view.left + view.width && (
            <button type="button" className="extend" aria-label="右に列を追加" onPointerDown={keepFocus}
              style={{ top: table.top, left: right + 4, width: 22, height: table.height }}
              onClick={() => insert(editor, cell, 'column', cell.cols)}>
              <Plus size={14} />
            </button>
          )}
        </>
      )}
      {rich && cell.simple && cellRight <= right + 1 && (
        <div className="column-resize" role="separator" aria-label="列の幅を変える"
          style={{ top: cellBox.top, left: cellRight, height: cellBox.height }}
          onPointerDown={(event) => {
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            resize.current = { x: event.clientX, width: cellBox.width, now: cellBox.width }
          }}
          onPointerMove={(event) => {
            const held = resize.current
            const column = measure(editor, root)?.element.querySelectorAll('col')[cell.col]
            if (!held || !column) return
            held.now = Math.max(MIN_WIDTH, held.width + event.clientX - held.x)
            column.style.width = `${held.now}px`
            refresh.current()
          }}
          onPointerUp={() => {
            const held = resize.current
            resize.current = null
            if (held && Math.abs(held.now - held.width) > 2) setWidth(editor, cell, held.now)
          }}
          onPointerCancel={() => { resize.current = null }}
        />
      )}
      {line && (
        <div className="drop-line" style={line.axis === 'row'
          ? { top: line.edge, left, width: right - left }
          : { top: table.top, left: line.edge - 1, width: 3, height: table.height }} />
      )}
    </div>
  )
}
