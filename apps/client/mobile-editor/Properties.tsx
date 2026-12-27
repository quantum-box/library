// The record's properties between the title and the body, as on a Notion page.
// Rows only show values; tapping one opens the app's editor for it.
import { useState } from 'react'
import {
  AlignLeft, Calendar, Check, CircleChevronDown, Hash, Image, Link2, List, MapPin, Sigma, Tag, type LucideIcon,
} from 'lucide-react'

export interface PropertyRow {
  id: string
  name: string
  kind: string
  text: string
  tags: string[]
  editable: boolean
  on: boolean
}

const ICONS: Record<string, LucideIcon> = {
  select: CircleChevronDown, multiselect: List, date: Calendar, boolean: Check, image: Image,
  integer: Hash, decimal: Hash, quantity: Hash, relation: Link2, parent: Link2,
  location: MapPin, formula: Sigma, rollup: Sigma, id: Tag,
}
const SHOWN = 6

export function Properties({ rows, open }: { rows: PropertyRow[]; open: (id: string) => void }) {
  const [all, setAll] = useState(false)
  if (!rows.length) return null
  return (
    <div className="properties">
      {(all ? rows : rows.slice(0, SHOWN)).map((row) => {
        const Icon = ICONS[row.kind] ?? AlignLeft
        return (
          <button type="button" key={row.id} disabled={!row.editable} onClick={() => open(row.id)}>
            <span className="name"><Icon size={16} />{row.name}</span>
            <span className="value">
              {row.kind === 'boolean'
                ? <span className={row.on ? 'check on' : 'check'} role="img" aria-label={row.on ? 'オン' : 'オフ'}>{row.on && <Check size={14} />}</span>
                : row.tags.length
                  ? row.tags.map((tag) => <span className="tag" key={tag}>{tag}</span>)
                  : row.text || <span className="none">未入力</span>}
            </span>
          </button>
        )
      })}
      {rows.length > SHOWN && (
        <button type="button" className="more" onClick={() => setAll(!all)}>
          {all ? '閉じる' : `他 ${rows.length - SHOWN} 件のプロパティ`}
        </button>
      )}
    </div>
  )
}
