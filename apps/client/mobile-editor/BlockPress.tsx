// Moving blocks by touch, as in Notion's app: hold a block to lift it, drag it
// to its new place, or let go without moving for the block's menu. The app
// recognizes the hold (see BlockWebView.swift), since only it can stop the
// system's own text selection, and sends the finger's place in page points.
import { useEffect, useRef, useState } from 'react'
import { showSheet, type Action } from './sheet'
import { grid, toggleHeader, type Editor } from './tableOps'

export type Phase = 'begin' | 'move' | 'end' | 'cancel'
export type Press = (phase: Phase, x: number, y: number) => boolean

interface Drop { id: string; placement: 'before' | 'after'; top: number; left: number }
interface Lifted { id: string; startX: number; startY: number; moved: boolean; ghost: HTMLElement; box: DOMRect }

const TURN_INTO: [string, string, Record<string, unknown>?][] = [
  ['テキスト', 'paragraph'],
  ['見出し1', 'heading', { level: 1 }],
  ['見出し2', 'heading', { level: 2 }],
  ['見出し3', 'heading', { level: 3 }],
  ['箇条書き', 'bulletListItem'],
  ['番号付き', 'numberedListItem'],
  ['ToDo', 'checkListItem'],
  ['トグル', 'toggleListItem'],
  ['引用', 'quote'],
  ['コード', 'codeBlock'],
]

const blocksIn = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('.bn-block-outer[data-id]')].filter((element) => !element.closest('.ghost'))
const content = (element: Element) =>
  element.querySelector<HTMLElement>(':scope > .bn-block > .bn-block-content')

function blockAt(root: HTMLElement, y: number) {
  return blocksIn(root).find((element) => {
    const box = content(element)?.getBoundingClientRect()
    return box && y >= box.top && y <= box.bottom
  })
}

/** Where the lifted block would land, never inside itself. */
function dropAt(root: HTMLElement, id: string, y: number): Drop | null {
  const origin = root.getBoundingClientRect()
  const blocks = blocksIn(root)
  const own = blocks.find((element) => element.dataset.id === id)
  const others = blocks.filter((element) => !own?.contains(element))
  let drop: Drop | null = null
  for (const [index, element] of others.entries()) {
    const box = content(element)?.getBoundingClientRect()
    if (!box?.height) continue
    const before = y < box.top + box.height / 2
    const next = others[index + 1]
    // Below a block with children means above its first child.
    if (!before && next && element.contains(next)) continue
    drop = {
      id: element.dataset.id!,
      placement: before ? 'before' : 'after',
      top: (before ? box.top : box.bottom) - origin.top,
      left: box.left - origin.left,
    }
    if (y < box.bottom) break
  }
  return drop
}

/** A copy of the block that follows the finger, styled as in the editor. */
function makeGhost(root: HTMLElement, element: HTMLElement): HTMLElement {
  const ghost = document.createElement('div')
  ghost.className = `${root.querySelector('.bn-editor')?.className ?? ''} ghost`
  const group = document.createElement('div')
  group.className = 'bn-block-group'
  group.append(element.cloneNode(true))
  ghost.append(group)
  const box = element.getBoundingClientRect()
  const origin = root.getBoundingClientRect()
  Object.assign(ghost.style, {
    top: `${box.top - origin.top}px`, left: `${box.left - origin.left}px`, width: `${box.width}px`,
  })
  ;(root.querySelector('.bn-container') ?? root).append(ghost)
  return ghost
}

function move(editor: Editor, id: string, to: Drop) {
  const block = editor.getBlock(id)
  if (!block || to.id === id) return
  editor.transact(() => {
    editor.removeBlocks([block])
    editor.insertBlocks([block], to.id, to.placement)
  })
}

export function BlockPress({ editor, root, rich, register, tick }: {
  editor: Editor
  root: HTMLElement
  rich: boolean
  register: (press: Press | null) => void
  tick: () => void
}) {
  const [veil, setVeil] = useState<{ top: number; height: number } | null>(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  const lifted = useRef<Lifted | null>(null)
  const menu = useRef<(id: string) => void>(() => {})

  useEffect(() => {
    const put = () => {
      lifted.current?.ghost.remove()
      lifted.current = null
      setVeil(null)
      setDrop(null)
    }
    let last = ''
    register((phase, pageX, pageY) => {
      const x = pageX - window.scrollX
      const y = pageY - window.scrollY
      if (phase === 'begin') {
        put()
        // Controls have their own drags.
        if (document.elementFromPoint(x, y)?.closest('.table-tools, .title, .properties')) return false
        const element = blockAt(root, y)
        if (!element) return false
        const box = element.getBoundingClientRect()
        lifted.current = {
          id: element.dataset.id!, startX: pageX, startY: pageY, moved: false, box, ghost: makeGhost(root, element),
        }
        setVeil({ top: box.top - root.getBoundingClientRect().top, height: box.height })
        last = ''
        return true
      }
      const held = lifted.current
      if (!held) return false
      if (phase === 'move') {
        if (!held.moved && Math.hypot(pageX - held.startX, pageY - held.startY) < 10) return true
        held.moved = true
        held.ghost.style.transform = `translate(${pageX - held.startX}px, ${pageY - held.startY}px) scale(1.02)`
        const next = dropAt(root, held.id, y)
        const key = next ? next.id + next.placement : ''
        if (last && key !== last) tick()
        last = key
        setDrop(next)
        return true
      }
      put()
      if (phase === 'end') {
        const next = held.moved ? dropAt(root, held.id, y) : null
        if (next) move(editor, held.id, next)
        if (!held.moved) menu.current(held.id)
      }
      return true
    })
    return () => { register(null); put() }
  }, [editor, root, register, tick])

  const duplicate = (id: string) => {
    const source = editor.getBlock(id)
    if (!source) return
    type Block = typeof source
    // Without its id, so the copy gets a new one.
    const copy = ({ type, props, content, children }: Block): unknown =>
      ({ type, props, content, children: children.map(copy) })
    editor.insertBlocks([copy(source) as Block], id, 'after')
  }

  const actions = (id: string): Action[] => {
    const table = grid(editor, id)
    return [
      ...(table && rich ? [
        { label: '見出し行', checked: Boolean(table.headerRows), run: () => toggleHeader(editor, id, 'row') },
        { label: '見出し列', checked: Boolean(table.headerCols), run: () => toggleHeader(editor, id, 'column') },
      ] : []),
      {
        label: '下にブロックを追加',
        run: () => {
          const [added] = editor.insertBlocks([{ type: 'paragraph' }], id, 'after')
          editor.setTextCursorPosition(added)
          editor.focus()
        },
      },
      { label: '複製', run: () => duplicate(id) },
      { label: '削除', danger: true, run: () => { editor.removeBlocks([id]) } },
    ]
  }

  const openMenu = (id: string) => {
    const block = editor.getBlock(id)
    if (!block) return
    const update = (value: Record<string, unknown>) =>
      editor.updateBlock(id, value as Parameters<Editor['updateBlock']>[1])
    showSheet({
      title: 'ブロック',
      actions: actions(id),
      kinds: Array.isArray(block.content)
        ? TURN_INTO.map(([label, type, props]) => ({ label, run: () => { update({ type, props: props ?? {} }) } }))
        : [],
      pickColor: rich && 'backgroundColor' in block.props && 'textColor' in block.props
        ? (prop, color) => { update({ props: { [prop]: color } }) }
        : undefined,
    })
  }
  useEffect(() => { menu.current = openMenu })

  return (
    <>
      {veil && <div className="veil" style={veil} />}
      {drop && <div className="drop-line" style={{ top: drop.top, left: drop.left, right: 16 }} />}
    </>
  )
}
