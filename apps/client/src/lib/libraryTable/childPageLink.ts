import type { LibraryRepoTarget } from './libraryDataCrud'

export interface ChildPageLink {
  href: string
  name: string
}

export function childPageLinkBlock(page: ChildPageLink) {
  return {
    type: 'paragraph' as const,
    props: { childPage: true },
    content: [{
      type: 'link' as const,
      href: page.href,
      content: [{ type: 'text' as const, text: page.name, styles: {} }],
    }],
  }
}

type RichTextDocument = unknown[] | ({ blocks: unknown[] } & Record<string, unknown>)

export function parseRichTextDocument(value: string): RichTextDocument | null {
  try {
    const parsed = JSON.parse(value) as RichTextDocument | null
    if (Array.isArray(parsed) || Array.isArray(parsed?.blocks)) return parsed
  } catch {
    // Older bodies may still be Markdown.
  }
  return null
}

export function richTextDocumentBlocks(document: RichTextDocument | null): unknown[] | undefined {
  return Array.isArray(document) ? document : document?.blocks
}

export function containsChildPageLink(blocks: unknown, href: string): boolean {
  if (!Array.isArray(blocks)) return false
  return blocks.some((block: {
    type?: string
    props?: { childPage?: boolean }
    content?: unknown
    children?: unknown
  } | null) => (
    (block?.type === 'paragraph' && block.props?.childPage === true &&
      Array.isArray(block.content) &&
      block.content.some((inline: { type?: string; href?: string } | null) =>
        inline?.type === 'link' && inline.href === href)) ||
    containsChildPageLink(block?.children, href)
  ))
}

export interface ChildPageLinkTarget extends Pick<LibraryRepoTarget, 'org' | 'repo' | 'operatorId'> {
  dataId: string
}

const openEditors = new Map<string, (page: ChildPageLink) => Promise<boolean>>()

function editorKey({ org, repo, operatorId, dataId }: ChildPageLinkTarget) {
  return JSON.stringify([org, repo, operatorId ?? null, dataId])
}

export function registerChildPageLinkEditor(
  target: ChildPageLinkTarget,
  append: (page: ChildPageLink) => Promise<boolean>,
) {
  const key = editorKey(target)
  openEditors.set(key, append)
  return () => {
    if (openEditors.get(key) === append) openEditors.delete(key)
  }
}

export function appendChildPageLinkInOpenEditor(target: ChildPageLinkTarget, page: ChildPageLink) {
  return openEditors.get(editorKey(target))?.(page)
}
