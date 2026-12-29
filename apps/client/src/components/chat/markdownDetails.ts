import type { Blockquote, Paragraph, PhrasingContent, Root, RootContent } from 'mdast'
import type { Plugin } from 'unified'

// Only the disclosure syntax is markup. In particular, never forward raw
// attributes, HTML documents, or event handlers to the browser.
const start = /^ {0,3}<details(?:\s+(open)(?:\s*=\s*(?:"(?:open)?"|'(?:open)?'|open))?)?\s*>\s*<summary\s*>([\s\S]*?)<\/summary\s*>/i
const end = /^ {0,3}<\/details\s*>/i
const nextTag = /<\/?details(?=[\s>])/i
const trailingEnd = />[ \t]*(?:\r\n?|\n)?( {0,3}<\/details[ \t]*>)[ \t]*$/i

function summary(label: string): Paragraph {
  const children: PhrasingContent[] = []
  let offset = 0
  // Notebook authors sometimes use these two inline formats in the label.
  for (const match of label.matchAll(/<(code|b)>([^<>]*)<\/\1>/gi)) {
    if (match.index > offset) children.push({ type: 'text', value: label.slice(offset, match.index) })
    const value = match[2]
    children.push(match[1].toLowerCase() === 'code'
      ? { type: 'inlineCode', value }
      : { type: 'strong', children: [{ type: 'text', value }] })
    offset = match.index + match[0].length
  }
  if (offset < label.length) children.push({ type: 'text', value: label.slice(offset) })
  return { type: 'paragraph', data: { hName: 'summary' }, children }
}

type Blocks = Blockquote['children']

// CommonMark only parses a reference as a link/image when its definition is
// known. Supply just the labels to the fragment parser, then discard these
// placeholders so the original document still provides every URL and title.
function referenceLabels(node: Root | RootContent): string {
  switch (node.type) {
    case 'definition': return `[${node.identifier}]: #\n`
    case 'root': case 'blockquote': case 'list': case 'listItem': case 'footnoteDefinition':
      return node.children.map(referenceLabels).join('')
    default: return ''
  }
}

// Work on Markdown blocks so that examples in code, escaped tags and unrelated
// HTML remain literal. Pair tags only within the same cell and block container.
export const markdownDetails: Plugin<[], Root> = function () {
  function group(blocks: Blocks, parse: (value: string) => Blocks): Blocks {
    const result: Blocks = []
    const stack: { index: number; label: string; open: boolean }[] = []
    const pending = blocks.slice().reverse()
    while (pending.length) {
      const node = pending.pop()!
      if (node.type === 'blockquote') node.children = group(node.children, parse)
      if (node.type === 'list') {
        for (const item of node.children) item.children = group(item.children, parse)
      }

      // For "text</details>" the Markdown parser leaves the closing tag
      // at the end of the paragraph. Code spans and escaped text stay intact.
      if (node.type === 'paragraph' && stack.length) {
        const last = node.children.at(-1)
        if (last?.type === 'html' && end.test(last.value)) {
          pending.push(last)
          node.children.pop()
          if (!node.children.length) continue
        }
      }
      if (node.type !== 'html') {
        result.push(node)
        continue
      }

      let value = node.value
      const next = pending.at(-1)
      // A blank line before the summary creates two separate HTML blocks.
      if (/^ {0,3}<details\b[^>]*>\s*$/i.test(value) && next?.type === 'html' && /^ {0,3}<summary\s*>/i.test(next.value)) {
        value += '\n\n' + next.value
        pending.pop()
      }

      const header = start.exec(value)
      const label = header?.[2].trim()
      const footer = end.exec(value)
      if (header && label && !/<\/?(?:details|summary)\b/i.test(label) && stack.length < 32) {
        stack.push({ index: result.length, label, open: !!header[1] })
        // Only replace the literal opening tag once we have a matching close.
        result.push({ type: 'html', value: header[0] })
        value = value.slice(header[0].length)
      } else if (footer && stack.length) {
        const { index, label, open } = stack.pop()!
        const body = result.splice(index + 1)
        result[index] = {
          type: 'blockquote',
          data: { hName: 'details', hProperties: { open } },
          children: [summary(label), ...body],
        }
        value = value.slice(footer[0].length)
      } else {
        // A literal HTML element (e.g. an image) can share its Markdown
        // block with the closing tag. Keep everything else as text.
        const tail = stack.length && /^ {0,3}<(?!(?:details|pre|script|style|textarea)\b)[a-z]/i.test(value)
          && trailingEnd.exec(value)
        if (tail) {
          pending.push({ type: 'html', value: tail[1] })
          value = value.slice(0, tail.index + 1)
        }
        result.push({ type: 'html', value })
        continue
      }

      // CommonMark swallows all lines through the next blank line into a
      // single HTML block. Give the remaining text back to the same Markdown
      // parser, preserving indentation and the existing GFM configuration.
      let rest = value.replace(/^[ \t]*(?:\r\n?|\n)/, '')
      if (!rest) continue
      // Split adjacent blocks in one line or without blank lines. Let the
      // parser decide where a tag belongs if it might be escaped or in code.
      const boundary = rest.search(nextTag)
      if (boundary === 0) {
        pending.push({ type: 'html', value: rest })
        continue
      }
      if (boundary > 0 && !/[\x60~\\<]|^(?: {4}|\t)/m.test(rest.slice(0, boundary))) {
        pending.push({ type: 'html', value: rest.slice(boundary) })
        rest = rest.slice(0, boundary)
      }
      const children = parse(rest)
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i])
    }
    return result
  }
  return tree => {
    // Bound reparsing for long chains of ambiguous HTML blocks.
    let remaining = 4 * (tree.position?.end.offset ?? 0) + 64 * 1024
    const labels = referenceLabels(tree)
    tree.children = group(tree.children as Blocks, value => {
      const prefix = labels && value.includes('[') ? labels + '\n' : ''
      remaining -= prefix.length + value.length
      if (remaining < 0) return [{ type: 'html', value }]
      const children = (this.parse(prefix + value) as Root).children as Blocks
      return prefix ? children.filter(child => (child.position?.start.offset ?? 0) >= prefix.length) : children
    })
  }
}
