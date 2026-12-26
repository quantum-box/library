// How a body editor's document maps to a serialized body and to the Yjs rooms
// of Photon Live. Shared by the web client's body editor and the page the iOS
// app embeds (mobile-editor), so both write the same document into a room.
import {
  BlockNoteEditor,
  createExtension,
  YCursorExtension,
  YSyncExtension,
  YUndoExtension,
} from '@blocknote/core'
import { blocksToYDoc, blocksToYXmlFragment, yXmlFragmentToBlocks } from '@blocknote/core/yjs'
import { redoCommand, undoCommand, yUndoPlugin } from 'y-prosemirror'
import * as Y from 'yjs'
import { appKitConfig } from '../../app/kitConfig'
import { parseRichTextDocument, richTextDocumentBlocks } from '../../lib/libraryTable/childPageLink'
import type { LiveBodyEditorPort, PhotonLiveFormat, PhotonLiveProvider } from '../../lib/photonLive'
import { comparableBody } from '../../lib/photonLive/comparable'
import { merge3 } from '../../lib/photonLive/merge3'
import { carryIntoRoom, roomUndoManager } from '../../lib/photonLive/roomUndo'
import { takeImageWidthFragments, withImageWidthFragments } from './imageWidthFragments'
import { recordBodySchema } from './schema'

export type BodyFormat = PhotonLiveFormat | 'html'
export type BodyEditor = typeof recordBodySchema.BlockNoteEditor
/** A partial block in the record body schema — what replaceBlocks accepts. */
export type BodyPartialBlock = Parameters<BodyEditor['replaceBlocks']>[1][number]

/** The body, as a Yjs update in a document of its own. */
export function seedUpdate(body: string, seedFormat: PhotonLiveFormat): Uint8Array {
  const seedEditor = BlockNoteEditor.create({ schema: recordBodySchema })
  const seedDoc = blocksToYDoc(
    seedEditor,
    seedBlocks(seedEditor, body, seedFormat),
    appKitConfig.dataLive.fragmentName,
  )
  try {
    return Y.encodeStateAsUpdate(seedDoc)
  } finally {
    // This temporary document is intentionally separate from any room.
    // Applying its update to a room would make every client look seeded
    // before the server has selected the initialization winner.
    seedDoc.destroy()
  }
}

export function serializeBlocks(
  editor: BodyEditor,
  blocks: BodyEditor['document'],
  format: BodyFormat,
): string {
  if (format === 'richText') return JSON.stringify(blocks)
  if (format === 'html') return editor.blocksToHTMLLossy(blocks)
  return editor.blocksToMarkdownLossy(
    withImageWidthFragments(blocks) as typeof blocks,
  )
}

export function seedBlocks(
  editor: BodyEditor,
  value: string,
  format: BodyFormat,
): BodyPartialBlock[] {
  if (format === 'richText' && value) {
    const parsed = richTextDocumentBlocks(parseRichTextDocument(value)) as BodyPartialBlock[] | undefined
    if (parsed) return parsed
    // A value that predates the property's conversion — most likely plain
    // Markdown text still sitting in it. Opening it as content beats
    // opening a blank page over someone's body text.
  }
  if (format === 'html' && looksLikeHtml(value)) {
    return editor.tryParseHTMLToBlocks(value)
  }
  return takeImageWidthFragments(editor.tryParseMarkdownToBlocks(value || ''))
}

/**
 * Whether an Html Property's value is really markup. Kept for the block
 * editor's seeding path even though artifact-shaped values no longer reach
 * it, because a read-only view can still be handed either dialect.
 */
function looksLikeHtml(value: string): boolean {
  return /^\s*</.test(value)
}

/** Parsed body blocks with every default filled in, as a document holds them. */
function fullBlocks(editor: BodyEditor, blocks: BodyPartialBlock[]): BodyEditor['document'] {
  const doc = blocksToYDoc(editor, blocks, appKitConfig.dataLive.fragmentName)
  try {
    return yXmlFragmentToBlocks(editor, doc.getXmlFragment(appKitConfig.dataLive.fragmentName))
  } finally {
    doc.destroy()
  }
}

/**
 * A merge that kept both sides' version of a block keeps both of its ids
 * too. The copy that comes second gets new ones, all the way down.
 */
function withUniqueBlockIds(blocks: BodyEditor['document']): BodyEditor['document'] {
  const seen = new Set<string>()
  const visit = (block: BodyEditor['document'][number]): BodyEditor['document'][number] => {
    const children = block.children.map(visit)
    if (!seen.has(block.id)) {
      seen.add(block.id)
      return { ...block, children }
    }
    const id = globalThis.crypto?.randomUUID?.() ?? `${block.id}-${seen.size}`
    seen.add(id)
    return { ...block, id, children }
  }
  return blocks.map(visit)
}

/** BlockNote's YUndoExtension, on a given undo manager. */
function roomUndoExtension(undoManager: Y.UndoManager): ReturnType<typeof YUndoExtension> {
  // Same shape as YUndoExtension; typed as it, since BlockNote's source and
  // built typings disagree on this overload's arity.
  const factory = createExtension({
    key: 'yUndo',
    prosemirrorPlugins: [yUndoPlugin({ undoManager })],
    dependsOn: ['yCursor', 'ySync'],
    undoCommand,
    redoCommand,
  } as const) as unknown as typeof YUndoExtension
  return factory()
}

/**
 * Re-point the editor's Yjs plugins at a room, in place.
 *
 * This is what BlockNote's own fork/merge does. The sync plugin re-renders
 * the document from the room on registration and keeps the selection at the
 * same positions, so when the room already holds what is on screen nothing
 * visible changes -- no remount, no lost caret, no broken composition.
 */
function bindEditorToRoom(
  editor: BodyEditor,
  provider: PhotonLiveProvider,
  undoManager?: Y.UndoManager,
): void {
  editor.unregisterExtension(['ySync', 'yCursor', 'yUndo'])
  editor.registerExtension([
    YSyncExtension({ fragment: provider.fragment }),
    YCursorExtension({
      fragment: provider.fragment,
      user: provider.user,
      provider: { awareness: provider.awareness },
      showCursorLabels: 'activity',
    }),
    undoManager ? roomUndoExtension(undoManager) : YUndoExtension(),
  ])
}

/** What a Live body session needs from this editor. */
export function liveBodyEditorPort(
  editor: BodyEditor,
  format: BodyFormat,
  page: {
    /** Runs the rebinding, whose changes to the document are not edits. */
    rebinding: (rebind: () => void, provider: PhotonLiveProvider) => void
    composing: () => boolean
  },
): LiveBodyEditorPort {
  return {
    serializeFragment: (fragment) =>
      serializeBlocks(editor, yXmlFragmentToBlocks(editor, fragment), format),
    comparable: (body) => comparableBody(body, format),
    writeInto: (target, from) => {
      blocksToYXmlFragment(editor, yXmlFragmentToBlocks(editor, from), target)
    },
    mergeInto: (target, from, base) => {
      const blockKey = (block: BodyEditor['document'][number]) =>
        comparableBody(serializeBlocks(editor, [block], format), format)
      const merged = merge3(
        fullBlocks(editor, seedBlocks(editor, base, format)),
        yXmlFragmentToBlocks(editor, from),
        yXmlFragmentToBlocks(editor, target),
        blockKey,
      )
      blocksToYXmlFragment(editor, withUniqueBlockIds(merged), target)
    },
    bind: (provider, change) => page.rebinding(() => {
      // What this editor carries into the room is its own typing: written
      // under an undo manager that is already tracking it, it stays
      // undoable after the switch instead of starting a fresh history.
      const undoManager = change ? roomUndoManager(provider.fragment) : undefined
      if (change) carryIntoRoom(provider.doc, change)
      bindEditorToRoom(editor, provider, undoManager)
    }, provider),
    composing: page.composing,
  }
}
