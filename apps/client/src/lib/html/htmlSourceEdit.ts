import { parse, type DefaultTreeAdapterTypes } from 'parse5'

/**
 * Edits an HTML document by patching the characters a change touches.
 *
 * The design editor works on a rendered document, and the obvious way to save
 * it -- serializing that DOM -- would rewrite the author's whole file: their
 * formatting, their comments, whatever their scripts built at run time. An Html
 * Property promises that the source string is the value and nothing rewrites
 * it, so every edit here is a splice into the original string, located through
 * the parser's own offsets.
 *
 * Each edit is checked by parsing the result. Markup with unclosed or misnested
 * tags can make an offset cover more than it seems to, and refusing such an
 * edit (`null`) is better than quietly mangling the document.
 */

type ChildNode = DefaultTreeAdapterTypes.ChildNode
type Element = DefaultTreeAdapterTypes.Element
type ParentNode = DefaultTreeAdapterTypes.ParentNode
type TextNode = DefaultTreeAdapterTypes.TextNode

/** Marks rendered elements with their index into the source. */
export const NODE_ATTRIBUTE = 'data-library-node'

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
const UNEDITABLE_TAGS = new Set(['html', 'head', 'script', 'style', 'template', 'noscript'])

export type HtmlEditResult = { source: string; selected: number | null }
export type StyleChanges = Record<string, string | null>

function isElement(node: ChildNode): node is Element {
  return 'tagName' in node
}

/**
 * The body elements written in the source, in source order; the position in this
 * list is the node id. An `<svg>` counts as one element, like an image: its
 * insides do not take the CSS this editor sets.
 */
function sourceElements(source: string): Element[] {
  const byOffset = new Map<number, Element>()
  const visit = (parent: ParentNode) => {
    for (const child of parent.childNodes) {
      if (!isElement(child)) continue
      if (child.tagName === 'html') {
        visit(child)
        continue
      }
      if (UNEDITABLE_TAGS.has(child.tagName)) continue
      const start = child.sourceCodeLocation?.startTag?.startOffset
        ?? child.sourceCodeLocation?.startOffset
      // The parser can clone one misnested tag into several elements.
      if (child.sourceCodeLocation && start !== undefined && !byOffset.has(start)) {
        byOffset.set(start, child)
      }
      if (child.namespaceURI === HTML_NAMESPACE) visit(child)
    }
  }
  visit(parse(source, { sourceCodeLocationInfo: true }))
  return [...byOffset].sort(([a], [b]) => a - b).map(([, element]) => element)
}

function shapeOf(elements: Element[]): string {
  return elements.map((element) => element.tagName).join(' ')
}

function splice(source: string, start: number, end: number, text: string): string {
  return source.slice(0, start) + text + source.slice(end)
}

function rangeOf(element: Element): { start: number; end: number } | null {
  const location = element.sourceCodeLocation
  return location ? { start: location.startOffset, end: location.endOffset } : null
}

/** Where attributes can be inserted: right after the tag name. */
function afterTagName(source: string, element: Element): number | null {
  const start = element.sourceCodeLocation?.startOffset
  if (start === undefined) return null
  const name = /^<[^\s/>]+/.exec(source.slice(start))?.[0]
  return name ? start + name.length : null
}

/** The source with every editable element carrying its node id. */
export function stampNodeIds(source: string): string {
  const elements = sourceElements(source)
  let out = ''
  let cursor = 0
  elements.forEach((element, id) => {
    const at = afterTagName(source, element)
    if (at === null || at < cursor) return
    out += `${source.slice(cursor, at)} ${NODE_ATTRIBUTE}="${id}"`
    cursor = at
  })
  return out + source.slice(cursor)
}

/** Splits a `style` value into declarations, minding quotes, parens and comments. */
function splitDeclarations(style: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0
  let quote = ''
  for (let i = 0; i < style.length; i += 1) {
    const char = style[i]
    if (char === '\\') {
      current += char + (style[i + 1] ?? '')
      i += 1
      continue
    }
    if (quote) {
      if (char === quote) quote = ''
    } else if (style.startsWith('/*', i)) {
      const close = style.indexOf('*/', i + 2)
      const end = close === -1 ? style.length : close + 2
      current += style.slice(i, end)
      i = end - 1
      continue
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '(') {
      depth += 1
    } else if (char === ')') {
      depth = Math.max(0, depth - 1)
    } else if (char === ';' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter(Boolean)
}

/** Changed properties go last, so they win over a shorthand written earlier. */
export function mergeStyle(style: string, changes: StyleChanges): string {
  const kept = splitDeclarations(style).filter((declaration) => {
    const name = declaration.split(':', 1)[0].trim().toLowerCase()
    return !Object.hasOwn(changes, name)
  })
  const added = Object.entries(changes)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([name, value]) => `${name}: ${value}`)
  return [...kept, ...added].join('; ')
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
}

function escapeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\u00a0', '&nbsp;')
}

export function setStyles(source: string, id: number, changes: StyleChanges): HtmlEditResult | null {
  const elements = sourceElements(source)
  const element = elements[id]
  if (!element) return null
  const current = element.attrs.find((attr) => attr.name === 'style')?.value ?? ''
  const style = mergeStyle(current, changes)
  const attribute = style ? ` style="${escapeAttribute(style)}"` : ''

  const written = element.sourceCodeLocation?.attrs?.style
  let next: string
  if (written) {
    // Take the whitespace before it too, since `attribute` brings its own.
    let start = written.startOffset
    while (/\s/.test(source[start - 1])) start -= 1
    next = splice(source, start, written.endOffset, attribute)
  } else {
    const at = afterTagName(source, element)
    if (at === null) return null
    next = splice(source, at, at, attribute)
  }
  return shapeOf(sourceElements(next)) === shapeOf(elements)
    ? { source: next, selected: id }
    : null
}

/**
 * Replaces the `index`th text node directly inside an element. `before` is what
 * the frame showed: text a script wrote is not in the source, and must not
 * overwrite what is.
 */
export function setText(
  source: string,
  id: number,
  index: number,
  before: string,
  after: string,
): HtmlEditResult | null {
  const elements = sourceElements(source)
  const element = elements[id]
  const node = element?.childNodes
    .filter((child): child is TextNode => child.nodeName === '#text')[index]
  const location = node?.sourceCodeLocation
  if (!element || !node || !location || node.value !== before) return null

  const next = splice(source, location.startOffset, location.endOffset, escapeText(after))
  return shapeOf(sourceElements(next)) === shapeOf(elements)
    ? { source: next, selected: id }
    : null
}

/** How many elements an element's source range holds, itself included. */
function subtreeSize(elements: Element[], id: number): number {
  const range = rangeOf(elements[id])
  if (!range) return 1
  return elements.filter((element) => {
    const start = element.sourceCodeLocation?.startOffset ?? -1
    return start >= range.start && start < range.end
  }).length
}

function movable(elements: Element[], id: number): Element | null {
  const element = elements[id]
  return element && element.tagName !== 'body' ? element : null
}

export function removeNode(source: string, id: number): HtmlEditResult | null {
  const elements = sourceElements(source)
  const element = movable(elements, id)
  const range = element && rangeOf(element)
  if (!range) return null
  const expected = [...elements]
  expected.splice(id, subtreeSize(elements, id))
  const next = splice(source, range.start, range.end, '')
  return shapeOf(sourceElements(next)) === shapeOf(expected)
    ? { source: next, selected: null }
    : null
}

export function duplicateNode(source: string, id: number): HtmlEditResult | null {
  const elements = sourceElements(source)
  const element = movable(elements, id)
  const range = element && rangeOf(element)
  if (!range) return null
  const size = subtreeSize(elements, id)
  const expected = [...elements]
  expected.splice(id + size, 0, ...elements.slice(id, id + size))
  const next = splice(source, range.end, range.end, source.slice(range.start, range.end))
  return shapeOf(sourceElements(next)) === shapeOf(expected)
    ? { source: next, selected: id + size }
    : null
}

/** Swaps an element with the sibling before (-1) or after (1) it. */
export function reorderNode(source: string, id: number, direction: -1 | 1): HtmlEditResult | null {
  const elements = sourceElements(source)
  const element = movable(elements, id)
  if (!element?.parentNode) return null
  const siblings = element.parentNode.childNodes
    .filter((child): child is Element => isElement(child) && elements.includes(child))
  const neighbour = siblings[siblings.indexOf(element) + direction]
  if (!neighbour) return null

  const [first, second] = direction === 1 ? [element, neighbour] : [neighbour, element]
  const a = rangeOf(first)
  const b = rangeOf(second)
  if (!a || !b || a.end > b.start) return null
  const firstId = elements.indexOf(first)
  const secondId = elements.indexOf(second)
  const secondSize = subtreeSize(elements, secondId)
  const expected = [
    ...elements.slice(0, firstId),
    ...elements.slice(secondId, secondId + secondSize),
    ...elements.slice(firstId, secondId),
    ...elements.slice(secondId + secondSize),
  ]
  const next = source.slice(0, a.start) + source.slice(b.start, b.end)
    + source.slice(a.end, b.start) + source.slice(a.start, a.end) + source.slice(b.end)
  return shapeOf(sourceElements(next)) === shapeOf(expected)
    ? { source: next, selected: direction === -1 ? firstId : firstId + secondSize }
    : null
}
