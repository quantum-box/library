import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs, defaultStyleSpecs } from '@blocknote/core'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

// Local input can be an arbitrary file from a checkout. Use Library's
// BlockNote controls but never mount URL-backed media, uploads, remote
// diagram renderers, workspace mentions or executable code block views.
const { paragraph, heading, quote, bulletListItem, checkListItem, numberedListItem, codeBlock, divider, table } = defaultBlockSpecs
const { bold, italic, strike, code } = defaultStyleSpecs
export const localMarkdownSchema = BlockNoteSchema.create({
  blockSpecs: { paragraph, heading, quote, bulletListItem, checkListItem, numberedListItem, codeBlock, divider, table },
  styleSpecs: { bold, italic, strike, code },
})

const markdown = unified().use(remarkParse).use(remarkGfm)
const parser = BlockNoteEditor.create({ schema: localMarkdownSchema })
type Editor = typeof parser
type Block = Editor['document'][number]
type InitialBlock = Parameters<Editor['replaceBlocks']>[1][number]

interface Chunk {
  id: string
  count: number
  prefix: string
  source: string
  literal: boolean
}

// BlockNote's Markdown export is intentionally lossy. Preserve untouched
// source ranges (including list markers and blank lines) and edit constructs
// without a Markdown block equivalent as inert literal text in BlockNote.
export function parseLocalMarkdown(value: string) {
  const bom = value.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = value.slice(bom.length)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const blocks: InitialBlock[] = []
  const chunks: Chunk[] = []
  let end = 0
  function add(start: number, stop: number, literal: boolean) {
    const source = text.slice(start, stop)
    let parts: InitialBlock[] = []
    if (!literal) {
      try { parts = parser.tryParseMarkdownToBlocks(source) } catch { /* Fall back to the original text. */ }
    }
    if (!parts.length) {
      literal = true
      parts = [{ type: 'codeBlock', content: source.replace(/\r\n/g, '\n') }]
    }
    const id = 'source-' + blocks.length
    chunks.push({ id, count: parts.length, prefix: text.slice(end, start), source, literal })
    blocks.push(...parts.map((block, index) => ({ ...block, id: index ? id + '-' + index : id })))
    end = stop
  }

  const front = /^(---|\+\+\+)[ \t]*\r?\n[\s\S]*?\r?\n\1[ \t]*(?=\r?\n|$)/.exec(text)
  if (front) add(0, front[0].length, true)
  const offset = end
  for (const node of markdown.parse(text.slice(offset)).children) {
    const start = offset + node.position!.start.offset!
    const stop = offset + node.position!.end.offset!
    const source = text.slice(start, stop)
    const literal = node.type === 'html' || node.type === 'definition' || node.type === 'footnoteDefinition'
      || (node.type !== 'code' && /!\[|\]\[|<[/!a-zA-Z]|\$[^$]+\$|\\[[(]|\[\^|\{\{/.test(source))
    add(start, stop, literal)
  }
  return { blocks, chunks, bom, eol, tail: text.slice(end) }
}

export function markdownWriter(editor: Editor, initial: ReturnType<typeof parseLocalMarkdown>) {
  const { chunks, bom, eol, tail } = initial
  const first = editor.document
  let offset = 0
  const originals = new Map(chunks.map((chunk) => {
    const group = first.slice(offset, offset + chunk.count)
    offset += chunk.count
    return [chunk.id, { ...chunk, original: JSON.stringify(group) }]
  }))

  return () => {
    const blocks = editor.document
    // The trailing empty paragraph that BlockNote uses as a typing target
    // is not part of the user's file.
    const last = blocks.at(-1)
    const count = last?.type === 'paragraph' && !last.content.length && !last.children.length
      ? blocks.length - 1 : blocks.length
    const parts: string[] = []
    let pending: Block[] = []
    const append = (source: string, prefix?: string) => {
      if (parts.length) parts.push(prefix || eol + eol)
      else if (chunks[0]?.prefix) parts.push(chunks[0].prefix)
      parts.push(source)
    }
    function flush() {
      if (!pending.length) return
      const prefix = originals.get(pending[0].id)?.prefix
      const content = editor.blocksToMarkdownLossy(pending).replace(/\n+$/, '').replace(/\r?\n/g, eol)
      append(content, prefix)
      pending = []
    }
    for (let index = 0; index < count; index++) {
      const current = blocks[index]
      const chunk = originals.get(current.id)
      if (chunk && JSON.stringify(blocks.slice(index, index + chunk.count)) === chunk.original) {
        flush()
        append(chunk.source, chunk.prefix)
        index += chunk.count - 1
      } else if (chunk?.literal && current.type === 'codeBlock' && !current.children.length) {
        flush()
        const source = current.content.map((item) => item.type === 'text' ? item.text : '').join('')
        append(source.replace(/\r?\n/g, eol), chunk.prefix)
      } else {
        pending.push(current)
      }
    }
    flush()
    return bom + parts.join('') + tail
  }
}
