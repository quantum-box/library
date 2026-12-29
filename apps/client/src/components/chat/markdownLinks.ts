import type { Root, RootContent } from 'mdast'
import { createContext, type ReactNode } from 'react'

// Readers can handle document links without changing the behavior of chat,
// editors in other workspaces, or absolute URLs.
type RenderLink = (href: string, children: ReactNode, className: string) => ReactNode
export const MarkdownLinkContext = createContext<RenderLink | undefined>(undefined)

// Some notes refer to a sibling by its inline filename. Only transform
// standalone code spans, never fenced samples or the label of another link.
export function linkNotebookNames() {
  function visit(node: Root | RootContent) {
    if (!('children' in node) || node.type === 'link' || node.type === 'linkReference' || node.data?.hName === 'summary') return
    node.children.forEach((child, i) => {
      if (child.type === 'inlineCode' && /^(?!\/)[^:\\?#\n]+\.ipynb$/i.test(child.value)) {
        node.children[i] = { type: 'link', url: child.value, children: [child] }
      } else visit(child)
    })
  }
  return visit
}
