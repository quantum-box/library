import { BlockNoteEditor } from '@blocknote/core'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { recordBodySchema } from './schema'
import { takeImageWidthFragments, withImageWidthFragments } from './imageWidthFragments'

const parser = unified().use(remarkParse).use(remarkGfm)
let editor: BlockNoteEditor<typeof recordBodySchema.blockSchema, typeof recordBodySchema.inlineContentSchema, typeof recordBodySchema.styleSchema> | undefined

function markdownStructure(markdown: string) {
  return JSON.stringify(parser.parse(markdown), function (this: { type?: string }, key, value: unknown) {
    // The exporter can add blank lines between list items and unwrap prose.
    if (key === 'position' || key === 'spread') return undefined
    if (key === 'value' && this.type === 'text' && typeof value === 'string') return value.replace(/ *\r?\n */g, ' ')
    return value
  })
}

export function supportsVisualMarkdown(markdown: string) {
  // Front matter is metadata in a Git document even when the CommonMark parser
  // reads it as a heading or ordinary text.
  if (/^\uFEFF?(?:---|\+\+\+)[ \t]*\r?\n/.test(markdown)) return false
  try {
    editor ??= BlockNoteEditor.create({ schema: recordBodySchema })
    const blocks = takeImageWidthFragments(editor.tryParseMarkdownToBlocks(markdown))
    const roundTrip = editor.blocksToMarkdownLossy(withImageWidthFragments(blocks))
    return markdownStructure(markdown) === markdownStructure(roundTrip)
  } catch {
    return false
  }
}
