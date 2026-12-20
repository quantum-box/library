import { t } from '../../i18n'
import type {
  LibraryDataItem,
  LibraryProperty,
  LibraryPropertyDataValue,
} from '../recordsApi'
import {
  dateTimeLocalInputValue,
  formatPropertyDate,
  isDateTimeValue,
} from '../propertyDateFormat'

/**
 * How much text a table cell shows.
 *
 * The cell is one truncated line either way, so anything past this is text
 * nobody reads -- but it still sits in the DOM, and on a `title` it becomes
 * a tooltip the size of the document.
 */
export const CELL_TEXT_LIMIT = 200

export function getLibraryDataPropertyValue(
  item: LibraryDataItem,
  propertyId: string
): LibraryPropertyDataValue | undefined {
  return item.propertyData.find((entry) => entry.propertyId === propertyId)?.value
}

function propertyValueList(
  property: LibraryProperty,
  value: LibraryPropertyDataValue
): string[] | undefined {
  if (Array.isArray(value.optionIds)) {
    return value.optionIds
      .map((optionId) => property.meta?.options?.find((item) => item.id === optionId))
      .map((option, index) => option?.name ?? option?.key ?? value.optionIds?.[index])
      .filter((item): item is string => Boolean(item))
  }
  if (Array.isArray(value.dataIds)) return value.dataIds
  const text = propertyValueText(property, value)
  return text ? text.split(',').map((item) => item.trim()).filter(Boolean) : undefined
}

export function propertyValueText(
  property: LibraryProperty,
  value: LibraryPropertyDataValue
): string | undefined {
  const optionLabel = (optionId: string | undefined) => {
    if (!optionId) return undefined
    const option = property.meta?.options?.find((item) => item.id === optionId)
    return option?.name ?? option?.key ?? optionId
  }

  if (typeof value.decimal === 'string') return value.decimal
  if (value.quantity) {
    try { const q = typeof value.quantity === 'string' ? JSON.parse(value.quantity) : value.quantity; return `${q.value} ${q.unit}` } catch { return undefined }
  }
  const computed = value.formula ?? value.rollup
  if (computed) {
    try { const result = typeof computed === 'string' ? JSON.parse(computed) : computed; return result.status === 'ready' ? result.value : result.status === 'error' ? `⚠ ${result.code}` : result.status === 'pending' ? '…' : '—' } catch { return undefined }
  }
  if (typeof value.boolean === 'boolean') return String(value.boolean)
  if (typeof value.string === 'string') return value.string
  if (typeof value.number === 'string') return value.number
  if (typeof value.html === 'string') return value.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  if (typeof value.markdown === 'string') return value.markdown
  if (typeof value.richText === 'string') return richTextPlainText(value.richText)
  if (value.preview) return value.preview.text
  if (typeof value.date === 'string') return value.date
  if (typeof value.url === 'string') return value.url
  if (typeof value.id === 'string') return value.id
  if (value.member) {
    return property.meta?.options?.find((option) => option.id === value.member)?.name
      ?? t(property.meta?.memberDirectory === 'loading' ? 'orgMembers.loading' : 'propertyType.member.unavailable')
  }
  if (typeof value.optionId === 'string') return optionLabel(value.optionId)
  if (Array.isArray(value.optionIds)) {
    return value.optionIds.map(optionLabel).filter(Boolean).join(', ')
  }
  if (Array.isArray(value.dataIds)) return value.dataIds.join(', ')
  if (typeof value.latitude === 'number' && typeof value.longitude === 'number') {
    return `${value.latitude}, ${value.longitude}`
  }
  return undefined
}

/**
 * The same value as `propertyValueText`, rendered for a reader rather than for
 * a search index: dates come back in the reader's locale, the way the table
 * cell shows them, instead of as the raw API string.
 */
export function propertyValueDisplayText(
  property: LibraryProperty,
  value: LibraryPropertyDataValue
): string | undefined {
  if (property.typ === 'Date' && typeof value.date === 'string') {
    return formatPropertyDate(value.date, property.meta)
  }
  return propertyValueText(property, value)
}

/**
 * The text an editor should be seeded with. `propertyValueText` flattens Html
 * for display, which collapses every newline into a space — seeding an editor
 * with that and committing it back would persist the flattened value.
 */
export function propertyValueEditText(
  property: LibraryProperty,
  value: LibraryPropertyDataValue
): string | undefined {
  // The raw document JSON: lossless, and what an editor must round-trip.
  if (typeof value.richText === 'string') return value.richText
  if (typeof value.html === 'string') return value.html
  // A listing carries a preview instead of the document. Handing it to an
  // editor would stage the preview as the new body, so the caller has to
  // load the record itself before it can edit one.
  if (value.preview) return undefined
  if (
    property.typ === 'Date'
    && property.meta?.includeTime
    && typeof value.date === 'string'
    && isDateTimeValue(value.date)
  ) {
    return dateTimeLocalInputValue(value.date)
  }
  return propertyValueText(property, value)
}

/**
 * The text of a cell, and whether it stands for more.
 *
 * A listing's rich text arrives already capped; a value read from a single
 * record does not, which is why the cap is applied here as well.
 */
export function propertyCellText(
  property: LibraryProperty,
  value: LibraryPropertyDataValue,
  limit: number = CELL_TEXT_LIMIT
): { text: string; truncated: boolean } | undefined {
  const text = propertyValueText(property, value)
  if (text === undefined) return undefined
  // Code points, not UTF-16 units: the API's preview counts Rust `char`s,
  // so measuring with `.length` would call a 200-character body that ends
  // in an emoji over-limit, and `.slice()` would cut its surrogate pair in
  // half and render a replacement character.
  const points = Array.from(text)
  if (points.length <= limit) {
    return { text, truncated: value.preview?.truncated ?? false }
  }
  return { text: points.slice(0, limit).join('').trimEnd(), truncated: true }
}

interface RichTextInline {
  type?: string
  props?: { name?: string }
  text?: unknown
  content?: unknown
}

interface RichTextBlock {
  content?: unknown
  children?: unknown
}

function collectRichTextInline(content: unknown, out: string[]) {
  if (typeof content === 'string') {
    out.push(content)
    return
  }
  if (!Array.isArray(content)) return
  for (const item of content as RichTextInline[]) {
    if (item?.type === 'userMention' && typeof item.props?.name === 'string') out.push(`@${item.props.name}`)
    if (typeof item?.text === 'string') out.push(item.text)
    collectRichTextInline(item?.content, out)
  }
}

/**
 * The document's text, for table cells and search. Raw JSON keys such as
 * "paragraph" must never leak into either.
 */
export function richTextPlainText(raw: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // A value that predates the type change (plain markdown text, say):
    // show it rather than nothing.
    return raw
  }
  const blocks = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { blocks?: unknown })?.blocks)
      ? ((parsed as { blocks: unknown[] }).blocks)
      : []
  const out: string[] = []
  const walk = (items: unknown[]) => {
    for (const block of items as RichTextBlock[]) {
      collectRichTextInline(block?.content, out)
      if (Array.isArray(block?.children)) walk(block.children)
    }
  }
  walk(blocks)
  return out.join(' ').replace(/\s+/g, ' ').trim()
}

export { propertyValueList }
