import { BlockNoteEditor } from '@blocknote/core'
import { recordBodySchema } from './schema'
import { takeImageWidthFragments } from './imageWidthFragments'

export function blocksFromLegacyRichText(value: string) {
  const editor = BlockNoteEditor.create({ schema: recordBodySchema })
  try {
    return takeImageWidthFragments(editor.tryParseMarkdownToBlocks(value))
  } finally {
    editor._tiptapEditor.destroy()
  }
}
