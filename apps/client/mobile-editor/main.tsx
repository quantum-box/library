// The body editor the iOS app (apps/ios) embeds in a web view: the same
// BlockNote schema as the web client, so a document keeps the same blocks on
// both. The app owns loading and saving; this page only edits.
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from '@blocknote/core'
import { cellColors } from './cellColors'
import { SuggestionMenu } from '@blocknote/core/extensions'
import {
  FormattingToolbar,
  FormattingToolbarController,
  SuggestionMenuController,
  getDefaultReactSlashMenuItems,
  useBlockNoteEditor,
  useCreateBlockNote,
} from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import '@blocknote/core/fonts/inter.css'
import '@blocknote/shadcn/style.css'
import { Minus } from 'lucide-react'
import { recordBodySchema } from '../src/components/blocknote/schema'
import { bodyDictionary } from '../src/components/blocknote/dictionary'
import {
  takeImageWidthFragments,
  withImageWidthFragments,
} from '../src/components/blocknote/imageWidthFragments'
import {
  parseRichTextDocument,
  richTextDocumentBlocks,
} from '../src/lib/libraryTable/childPageLink'
import { BlockPress, type Phase, type Press } from './BlockPress'
import { Properties, type PropertyRow } from './Properties'
import { choose } from './sheet'
import { TableTools } from './TableTools'
import { currentCell, insert, remove, step } from './tableOps'
import './style.css'

type Format = 'markdown' | 'richText' | 'html'

interface Payload {
  title: string
  body: string
  format: Format
  editable: boolean
  properties?: PropertyRow[]
}

type Editor = typeof recordBodySchema.BlockNoteEditor

declare global {
  interface Window {
    libraryEditor: {
      load: (payload: Payload) => void
      command: (name: string, argument?: string) => void
      properties: (rows: PropertyRow[]) => void
      press: (phase: Phase, x: number, y: number) => boolean
    }
    webkit?: { messageHandlers: { library: { postMessage: (message: unknown) => void } } }
  }
}

function post(message: Record<string, unknown>) {
  window.webkit?.messageHandlers.library.postMessage(message)
}

let activeEditor: Editor | null = null
let activePress: Press | null = null

/** Tells the app which toolbar fits the cursor: text, a selection or a table. */
function reportContext(editor: Editor) {
  const { selection } = editor.prosemirrorState
  const text = !selection.empty && editor.getSelectedText().length > 0
  post({
    type: 'context',
    mode: text ? 'selection' : currentCell(editor) ? 'table' : 'text',
    styles: Object.keys(editor.getActiveStyles()),
    link: editor.getSelectedLinkUrl() ?? '',
  })
}

/** The app's keyboard bar styles text; this floating one is for images and files. */
function MediaToolbar() {
  const editor = useBlockNoteEditor()
  return Array.isArray(editor.getTextCursorPosition().block.content) || currentCell(editor as unknown as Editor)
    ? null
    : <FormattingToolbar />
}

function initialBlocks(editor: Editor, { body, format }: Payload) {
  if (format === 'richText' && body) {
    const blocks = richTextDocumentBlocks(parseRichTextDocument(body))
    if (blocks) return blocks as Editor['document']
  }
  // Real HTML opens read-only: saving it back as blocks would rewrite it.
  if (format === 'html') return editor.tryParseHTMLToBlocks(body) as Editor['document']
  return takeImageWidthFragments(editor.tryParseMarkdownToBlocks(body)) as Editor['document']
}

function serialize(editor: Editor, format: Format): string {
  if (format === 'richText') return JSON.stringify(editor.document)
  return editor.blocksToMarkdownLossy(
    withImageWidthFragments(editor.document) as typeof editor.document,
  )
}

function command(editor: Editor, name: string, argument?: string) {
  if (name === 'choose') {
    choose(argument ?? '')
    return
  }
  if (name === 'blur') {
    ;(document.activeElement as HTMLElement | null)?.blur()
    return
  }
  editor.focus()
  const block = editor.getTextCursorPosition().block
  const cell = currentCell(editor)
  switch (name) {
    case 'style':
      editor.toggleStyles({ [argument!]: true } as Parameters<Editor['toggleStyles']>[0])
      reportContext(editor)
      break
    case 'link':
      if (argument) editor.createLink(argument)
      else editor._tiptapEditor.commands.unsetMark('link')
      break
    case 'cell':
      if (cell) step(editor, cell, argument === 'previous' ? -1 : 1)
      break
    case 'row':
      if (cell && argument === 'delete') remove(editor, cell, 'row')
      else if (cell) insert(editor, cell, 'row', argument === 'above' ? cell.row : cell.row + 1)
      break
    case 'column':
      if (cell && argument === 'delete') remove(editor, cell, 'column')
      else if (cell) insert(editor, cell, 'column', argument === 'left' ? cell.col : cell.col + 1)
      break
    case 'slash':
      editor.getExtension(SuggestionMenu)?.openSuggestionMenu('/')
      break
    case 'type': {
      const [type, level] = (argument ?? 'paragraph').split(':')
      editor.updateBlock(block, {
        type,
        props: level ? { level: Number(level) } : {},
      } as Parameters<Editor['updateBlock']>[1])
      break
    }
    case 'indent':
      if (editor.canNestBlock()) editor.nestBlock()
      break
    case 'outdent':
      if (editor.canUnnestBlock()) editor.unnestBlock()
      break
    case 'up':
      editor.moveBlocksUp()
      break
    case 'down':
      editor.moveBlocksDown()
      break
    case 'undo':
      editor.undo()
      break
    case 'redo':
      editor.redo()
      break
    case 'delete':
      editor.removeBlocks([block])
      break
  }
}

function Body({ payload, rows }: { payload: Payload; rows: PropertyRow[] }) {
  const editor = useCreateBlockNote({
    schema: recordBodySchema,
    dictionary: bodyDictionary('ja', '入力するか「/」でブロックを追加'),
  }) as unknown as Editor
  const [title, setTitle] = useState(payload.title)
  const [ready, setReady] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    // Fill the document before listening, so opening a page never saves it.
    try {
      const blocks = initialBlocks(editor, payload)
      if (blocks.length) editor.replaceBlocks(editor.document, blocks)
    } catch (error) {
      setFailure(String(error))
      return
    }
    activeEditor = editor
    setReady(true)
    return () => { activeEditor = null }
  }, [editor, payload])

  const titleRef = useRef(payload.title)
  const [blocks, setBlocks] = useState<HTMLDivElement | null>(null)
  const report = () => post({
    type: 'change', title: titleRef.current, body: serialize(editor, payload.format),
  })

  useEffect(() => {
    if (!ready || !payload.editable) return
    return editor.onChange(report)
  })

  useEffect(() => {
    if (!ready || !payload.editable) return
    return editor.onSelectionChange(() => reportContext(editor))
  }, [editor, ready, payload])

  // The tap that opens the keyboard can lose to ProseMirror putting its old
  // cursor back on focus, so place the cursor where the finger was.
  useEffect(() => {
    if (!blocks || !payload.editable) return
    let wasFocused = false
    const down = () => { wasFocused = editor.isFocused() }
    const click = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (wasFocused || !target.closest('.bn-inline-content, td, th') || target.closest('a')) return
      const at = editor.prosemirrorView?.posAtCoords({ left: event.clientX, top: event.clientY })
      if (at) editor._tiptapEditor.commands.setTextSelection(at.pos)
    }
    blocks.addEventListener('pointerdown', down, true)
    blocks.addEventListener('click', click)
    return () => {
      blocks.removeEventListener('pointerdown', down, true)
      blocks.removeEventListener('click', click)
    }
  }, [blocks, editor, payload])

  if (failure) {
    return <p className="failure">この本文はアプリで開けませんでした。Web 版で編集してください。</p>
  }

  return (
    <>
      <textarea
        className="title"
        rows={1}
        placeholder="無題"
        value={title}
        readOnly={!payload.editable}
        onChange={(event) => {
          const next = event.target.value.replace(/\n/g, '')
          setTitle(next)
          titleRef.current = next
          report()
        }}
      />
      <Properties rows={rows} open={(id) => post({ type: 'property', id })} />
      <div className={payload.editable ? 'blocks editable' : 'blocks'} ref={setBlocks}>
      <BlockNoteView
        editor={editor}
        editable={payload.editable}
        slashMenu={false}
        sideMenu={false}
        tableHandles={false}
        formattingToolbar={false}
        theme={matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'}
      >
        <FormattingToolbarController formattingToolbar={MediaToolbar} />
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={async (query) => filterSuggestionItems([
            ...getDefaultReactSlashMenuItems(editor),
            {
              title: '区切り線',
              group: editor.dictionary.slash_menu.paragraph.group,
              aliases: ['divider', 'hr', 'くぎり'],
              icon: <Minus size={18} />,
              onItemClick: () => { insertOrUpdateBlockForSlashMenu(editor, { type: 'divider' }) },
            },
          ].filter((item, index, all) => all.findIndex((other) => other.title === item.title) === index), query)}
        />
      </BlockNoteView>
      {ready && payload.editable && blocks && (
        <>
          <TableTools editor={editor} root={blocks} rich={payload.format === 'richText'} />
          <BlockPress
            editor={editor} root={blocks} rich={payload.format === 'richText'}
            register={(press) => { activePress = press }}
            tick={() => post({ type: 'tick' })}
          />
        </>
      )}
      </div>
    </>
  )
}

function App() {
  const [payload, setPayload] = useState<Payload | null>(null)
  const [rows, setRows] = useState<PropertyRow[]>([])
  useEffect(() => {
    window.libraryEditor = {
      load: (next) => {
        setRows(next.properties ?? [])
        setPayload(next)
      },
      properties: setRows,
      command: (name, argument) => { if (activeEditor) command(activeEditor, name, argument) },
      press: (phase, x, y) => activePress?.(phase, x, y) ?? false,
    }
    // The app must know before a hold counts whether it may lift a block.
    document.addEventListener('pointerdown', (event) => post({
      type: 'touch', control: Boolean((event.target as Element).closest('.table-tools, .title, .properties')),
    }), true)
    post({ type: 'ready' })
  }, [])
  return payload ? <Body payload={payload} rows={rows} /> : null
}

document.head.append(Object.assign(document.createElement('style'), { textContent: cellColors() }))
createRoot(document.getElementById('root')!).render(<App />)
