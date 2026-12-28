import { Check } from 'lucide-react'
import { optionTone, tint } from '../databaseViews/presentation'
import type { LibraryDataItem, LibraryProperty, LibraryPropertyDataValue, LibrarySelectOption } from '../recordsApi'
import {
  getLibraryDataPropertyValue,
  propertyCellText,
  propertyValueText,
} from './libraryPropertyFormat'
import { isEmptyPropertyValue } from './libraryPropertyInput'
import { handleExternalLinkClick } from '../desktop/openExternalUrl'
import { t, tPlural, useI18n } from '../../i18n'
import { formatPropertyDate } from '../propertyDateFormat'
import { LibraryRelationLinks } from '../../components/libraryTable/LibraryRelationLinks'
import type { LibraryRelationRecordLoader } from './relationRecords'

/**
 * One checkbox look for the whole table.
 *
 * The platform control is drawn over rather than accented: a native checkbox
 * renders as a filled grey square when it is unset, which on a dark table
 * reads as a value rather than as an empty box.
 */
export const checkboxClassName =
  'peer size-4 shrink-0 appearance-none rounded-[4px] border border-border-strong bg-transparent transition-colors checked:border-primary checked:bg-primary'

export function OptionBadge({ property, option }: { property: LibraryProperty; option: LibrarySelectOption }) {
  const label = option.name || option.key || option.id
  if (property.typ === 'Member') {
    return (
      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-sm" title={label}>
        <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-medium">
          {Array.from(label)[0]?.toLocaleUpperCase()}
        </span>
        <span className="truncate">{label}</span>
      </span>
    )
  }
  const color = optionTone(property, option)
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium text-foreground"
      style={{ backgroundColor: tint(color, 14) }} title={label}>
      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />
      <span className="truncate">{label}</span>
    </span>
  )
}

function OptionValues({ property, ids, compact }: { property: LibraryProperty; ids: string[]; compact: boolean }) {
  const { formatCount } = useI18n()
  const options = ids.map((id) => property.meta?.options?.find((option) => option.id === id) ?? { id })
  const more = compact && options.length > 1
  return (
    <div className={`flex items-center gap-1 ${compact ? 'overflow-hidden' : 'flex-wrap'}`}>
      {(more ? options.slice(0, 1) : options).map((option) =>
        <OptionBadge key={option.id} property={property} option={option} />)}
      {more && (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground"
          title={options.slice(1).map((option) => option.name || option.key || option.id).join(', ')}>
          +{formatCount(options.length - 1)}
        </span>
      )}
    </div>
  )
}

function PlainTextCell({ text }: { text: string }) {
  return (
    <span className="block truncate text-sm text-foreground" title={text}>
      {text}
    </span>
  )
}

/**
 * A cell for a value that can run to any length -- a body, mostly.
 *
 * The row is one line high, so the text is cut before it reaches the DOM
 * rather than by `truncate` alone. Nothing goes on `title` either: a
 * tooltip holding a whole document is worse than no tooltip.
 */
function BodyTextCell({ text, truncated }: { text: string; truncated: boolean }) {
  return (
    <span className="block truncate text-sm text-foreground">
      {truncated ? `${text}…` : text}
    </span>
  )
}

/** A body cell, or the em dash when the value holds no text. */
function bodyCell(
  property: LibraryProperty,
  value: LibraryPropertyDataValue
) {
  const cell = propertyCellText(property, value)
  if (!cell?.text) return <span className="text-xs text-subtle-foreground">—</span>
  return <BodyTextCell text={cell.text} truncated={cell.truncated} />
}

/**
 * A Boolean reads as a checkbox even when nobody has set it: an unchecked box
 * is the honest rendering of "not true", and a dash would make the column
 * look broken next to the rows that do have a value.
 */
export function BooleanCell({ checked }: { checked: boolean }) {
  return (
    <span className="relative inline-flex">
      <input
        type="checkbox"
        checked={checked}
        readOnly
        tabIndex={-1}
        aria-hidden="true"
        className={checkboxClassName}
      />
      <Check
        className="pointer-events-none absolute inset-0 m-auto size-3 text-primary-foreground opacity-0 peer-checked:opacity-100"
        aria-hidden="true"
      />
    </span>
  )
}

function renderByTyp(
  property: LibraryProperty,
  value: LibraryPropertyDataValue | undefined,
  compact: boolean,
  relationLoader?: LibraryRelationRecordLoader,
) {
  const typ = property.typ
  if (typ === 'Boolean') {
    return <BooleanCell checked={value?.boolean === true} />
  }
  if (!value || isEmptyPropertyValue(value)) {
    return <span className="text-xs text-subtle-foreground">—</span>
  }

  if (typ === 'Member' && value.member) {
    return <OptionBadge property={property} option={{ id: value.member, name: propertyValueText(property, value) }} />
  }

  if (typ === 'Select' || typ === 'MultiSelect') {
    const ids = typ === 'MultiSelect' ? value.optionIds : value.optionId ? [value.optionId] : []
    if (!ids?.length) return <span className="text-xs text-subtle-foreground">—</span>
    return <OptionValues property={property} ids={ids} compact={compact} />
  }

  if (typ === 'Date' && value.date) {
    return <PlainTextCell text={formatPropertyDate(value.date, property.meta)} />
  }

  if (typ === 'Image' && value.url) {
    return (
      <a
        href={value.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex max-w-full items-center gap-2 truncate text-xs text-primary hover:underline"
        onClick={(event) => {
          event.stopPropagation()
          handleExternalLinkClick(event)
        }}
      >
        <img src={value.url} alt="" className="size-6 rounded border border-border object-cover" />
        <span className="truncate">{t('propertyType.image')}</span>
      </a>
    )
  }

  if (typ === 'Parent' || typ === 'Relation') {
    const databaseId = property.meta?.databaseId ?? value.databaseId
    if (databaseId && relationLoader && value.dataIds?.length) {
      return <LibraryRelationLinks databaseId={databaseId} loader={relationLoader} value={value.dataIds}
        label={property.displayName ?? property.name} compact={compact} />
    }
    const count = value.dataIds?.length ?? 0
    return (
      <PlainTextCell
        text={count > 0 ? tPlural('libraryTable.linkedCount', count) : '—'}
      />
    )
  }

  if (typ === 'Location') {
    if (typeof value.latitude === 'number' && typeof value.longitude === 'number') {
      return (
        <PlainTextCell text={`${value.latitude.toFixed(4)}, ${value.longitude.toFixed(4)}`} />
      )
    }
  }

  if (typ === 'Id' && value.id) {
    return (
      <span className="block truncate font-mono text-2xs text-subtle-foreground" title={value.id}>
        {value.id}
      </span>
    )
  }

  if (typ === 'Html' || typ === 'Markdown' || typ === 'RichText') {
    return bodyCell(property, value)
  }

  const text = propertyValueText(property, value)
  return text ? <PlainTextCell text={text} /> : <span className="text-xs text-subtle-foreground">—</span>
}

export function LibraryPropertyCell({
  item,
  property,
  compact = false,
  relationLoader,
}: {
  item: LibraryDataItem
  property: LibraryProperty
  compact?: boolean
  relationLoader?: LibraryRelationRecordLoader
}) {
  const value = getLibraryDataPropertyValue(item, property.id)
  return (
    <div data-testid={`library-cell-${property.id}`} className="min-w-0">
      {renderByTyp(property, value, compact, relationLoader)}
    </div>
  )
}
