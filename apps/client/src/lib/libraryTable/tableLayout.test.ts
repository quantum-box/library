import { beforeEach, describe, expect, it } from 'vitest'
import type { LibraryProperty } from '../recordsApi'
import {
  boardLayout,
  clearTableLayout,
  copyTableLayout,
  defaultListLayout,
  emptyTableLayout,
  loadTableLayout,
  orderedProperties,
  readPinnedColumns,
  reorderProperties,
  resetTableLayout,
  saveTableLayout,
  setColumnWidth,
  tableLayoutStorageKey,
  timelineColumnLayout,
  togglePropertyHidden,
  visibleProperties,
} from './tableLayout'

const properties: LibraryProperty[] = [
  { id: 'a', name: 'Alpha', typ: 'String' },
  { id: 'b', name: 'Beta', typ: 'Select' },
  { id: 'c', name: 'Gamma', typ: 'Boolean' },
]

describe('boardLayout', () => {
  const fields: LibraryProperty[] = [
    { id: 'parent', name: 'Parent', typ: 'Parent' },
    { id: 'owner', name: 'Owner', typ: 'Member' },
    { id: 'priority', name: 'Priority', typ: 'Select' },
  ]
  const shown = (layout: Parameters<typeof boardLayout>[1], all = fields, owner?: boolean) =>
    visibleProperties(all, boardLayout(all, layout, owner)).map((p) => p.id)

  it('shows the parent and owner until properties are chosen, whatever an earlier sort stored', () => {
    expect(shown(emptyTableLayout)).toEqual(['parent', 'owner'])
    expect(shown({ ...emptyTableLayout, hidden: ['parent'], sort: { id: 'name', desc: false } })).toEqual(['parent', 'owner'])
    expect(shown(emptyTableLayout, fields, false)).toEqual(['parent'])
  })

  it('keeps the chosen properties in order and leaves out ones added later', () => {
    const chosen = { ...emptyTableLayout, order: ['priority', 'owner', 'parent'], hidden: ['parent'] }
    expect(shown(chosen)).toEqual(['priority', 'owner'])
    expect(shown(chosen, [...fields, { id: 'new', name: 'New', typ: 'String' }])).toEqual(['priority', 'owner'])
    expect(shown({ ...chosen, hidden: ['priority', 'owner', 'parent'] })).toEqual([])
  })
})

describe('timelineColumnLayout', () => {
  it('keeps the name-only default for old views and after a reset, preserving the sort', () => {
    const sort = { id: 'property:b', desc: true }
    const old = { ...emptyTableLayout, hidden: ['a'], sort }
    const picked = { ...old, order: ['b', 'a'], widths: { name: 330 }, showUpdatedAt: true }
    for (const source of [old, resetTableLayout(picked)]) {
      const layout = timelineColumnLayout(properties, source)
      expect(visibleProperties(properties, layout)).toEqual([])
      expect(layout.showUpdatedAt).toBe(false)
      expect(layout.widths).toEqual({})
      expect(layout.sort).toEqual(sort)
    }
  })

  it('uses property ids and order, skipping removed, hidden and newly created properties', () => {
    const fields = [...properties, { id: 'new', name: 'Delta', typ: 'String' }]
    const picked = { order: ['c', 'removed', 'b', 'a'], hidden: ['b'], widths: { c: 120 }, showUpdatedAt: true }
    const layout = timelineColumnLayout(fields, picked)
    expect(visibleProperties(fields, layout).map((p) => p.id)).toEqual(['c', 'a'])
    expect(layout.widths).toEqual({ c: 120 })
    expect(layout.showUpdatedAt).toBe(true)
  })
})

describe('tableLayout', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('preserves the old Name preference until the reader chooses columns', () => {
    expect(readPinnedColumns(null, null)).toEqual(new Set(['name']))
    expect(readPinnedColumns(null, 'false')).toEqual(new Set())
    expect(readPinnedColumns('[]', 'true')).toEqual(new Set())
    expect(readPinnedColumns('["property:a","updatedAt"]', 'false')).toEqual(new Set(['property:a', 'updatedAt']))
    expect(readPinnedColumns('invalid', null)).toEqual(new Set(['name']))
    expect(readPinnedColumns('[1]', 'false')).toEqual(new Set())
  })

  it('copies and clears pins independently of the shared layout', () => {
    const key = (id: string) => tableLayoutStorageKey('acme', 'docs', id)
    window.localStorage.setItem(`${key('source')}:pinned-columns`, '["property:b"]')
    copyTableLayout('acme', 'docs', 'source', 'target')
    expect(window.localStorage.getItem(`${key('target')}:pinned-columns`)).toBe('["property:b"]')
    clearTableLayout('acme', 'docs', 'target')
    expect(window.localStorage.getItem(`${key('target')}:pinned-columns`)).toBeNull()
    expect(window.localStorage.getItem(`${key('source')}:pinned-columns`)).toBe('["property:b"]')
  })

  it('copies a customized default layout independently and only clears the deleted copy', () => {
    const custom = { ...emptyTableLayout, order: ['c', 'b'], hidden: ['a'], widths: { name: 320 },
      sort: { id: 'property:c', desc: true }, hierarchy: true, showUpdatedAt: false }
    const source = 'acme/docs:table'
    const target = 'acme/docs:table:copy'
    saveTableLayout('acme', 'docs', custom)
    copyTableLayout('acme', 'docs', source, target)
    expect(loadTableLayout('acme', 'docs', target)).toEqual(custom)
    saveTableLayout('acme', 'docs', emptyTableLayout, target)
    expect(loadTableLayout('acme', 'docs', source)).toEqual(custom)
    clearTableLayout('acme', 'docs', target)
    expect(loadTableLayout('acme', 'docs', target)).toBe(emptyTableLayout)
    expect(loadTableLayout('acme', 'docs')).toEqual(custom)
  })

  it('keeps an untouched layout automatic on duplication', () => {
    copyTableLayout('acme', 'docs', 'acme/docs:list:one', 'acme/docs:list:two')
    expect(loadTableLayout('acme', 'docs', 'acme/docs:list:two')).toBe(emptyTableLayout)
  })

  it('leaves the excerpt and short fields visible without requiring any particular property names', () => {
    const fields: LibraryProperty[] = [
      { id: 'body', name: 'Notes', typ: 'RichText' },
      { id: 'parent', name: 'In', typ: 'Parent' },
      ...properties,
      { id: 'd', name: 'Room', typ: 'String' },
      { id: 'e', name: 'Comments', typ: 'String' },
      { id: 'f', name: 'Visit', typ: 'Date' },
    ]
    const layout = defaultListLayout(fields)
    expect(visibleProperties(fields, layout).map((p) => p.id)).toEqual(['body', 'a', 'b', 'c', 'd', 'f'])
    expect(layout.hidden).toEqual(['parent', 'e'])
    const expanded = togglePropertyHidden(layout, 'e')
    expect(visibleProperties(fields, expanded)).toHaveLength(7)
    expect(defaultListLayout(fields.slice(0, 2)).hidden).toEqual(['parent'])
  })

  it('includes members in a fresh list even after several compact fields', () => {
    const fields = [
      ...Array.from({ length: 5 }, (_, index) => ({ id: String(index), name: String(index), typ: 'Select' })),
      { id: 'reviewer', name: 'Reviewer', typ: 'Member' },
    ]
    expect(defaultListLayout(fields).hidden).toEqual(['4'])
  })

  it('keeps the repository order until the reader changes it', () => {
    expect(orderedProperties(properties, emptyTableLayout).map((p) => p.id)).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('puts a Property the arrangement has never seen at the end', () => {
    const layout = { ...emptyTableLayout, order: ['c', 'a'] }
    expect(orderedProperties(properties, layout).map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })

  it('drops an id whose Property is gone', () => {
    const layout = { ...emptyTableLayout, order: ['deleted', 'b', 'a', 'c'] }
    expect(orderedProperties(properties, layout).map((p) => p.id)).toEqual(['b', 'a', 'c'])
  })

  it('moves a column to where the one it was dropped on sits', () => {
    const moved = reorderProperties(properties, emptyTableLayout, 'c', 'a')
    expect(orderedProperties(properties, moved).map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })

  it('leaves the arrangement alone when the drop lands on the column itself', () => {
    expect(reorderProperties(properties, emptyTableLayout, 'a', 'a')).toBe(emptyTableLayout)
  })

  it('hides and shows one column at a time', () => {
    const hidden = togglePropertyHidden(emptyTableLayout, 'b')
    expect(visibleProperties(properties, hidden).map((p) => p.id)).toEqual(['a', 'c'])
    expect(visibleProperties(properties, togglePropertyHidden(hidden, 'b')).map((p) => p.id)).toEqual(
      ['a', 'b', 'c'],
    )
  })

  it('rounds a dragged width and refuses a nonsensical one', () => {
    expect(setColumnWidth(emptyTableLayout, 'a', 180.4).widths).toEqual({ a: 180 })
    expect(setColumnWidth(emptyTableLayout, 'a', -20)).toBe(emptyTableLayout)
  })

  it('round-trips through storage, per repository', () => {
    const layout = { order: ['c'], hidden: ['b'], widths: { a: 200 } }
    saveTableLayout('quantum-box', 'docs', layout)
    expect(loadTableLayout('quantum-box', 'docs')).toEqual(layout)
    // Another repository's table is untouched by this one's arrangement.
    expect(loadTableLayout('quantum-box', 'other')).toEqual(emptyTableLayout)
  })

  it('reads a repository under either spelling of its name', () => {
    expect(tableLayoutStorageKey('Quantum-Box', 'Docs')).toBe(
      tableLayoutStorageKey('quantum-box', 'docs'),
    )
  })

  it('ignores a stored entry that is not an arrangement', () => {
    window.localStorage.setItem(tableLayoutStorageKey('quantum-box', 'docs'), '{"order":42}')
    expect(loadTableLayout('quantum-box', 'docs')).toEqual(emptyTableLayout)
  })

  it('resets to the repository order', () => {
    const layout = { order: ['c'], hidden: ['b'], widths: { a: 200 } }
    expect(resetTableLayout(layout)).toEqual(emptyTableLayout)
    // Nothing to reset leaves the same object, so the table does not re-render.
    expect(resetTableLayout(emptyTableLayout)).toBe(emptyTableLayout)
  })
  it('isolates custom-view sorting and widths from the existing repository preference', () => {
    const original = { ...emptyTableLayout, widths: { name: 314 }, hidden: ['a'] }
    const copy = { ...emptyTableLayout, sort: { id: 'name', desc: true }, hierarchy: true, showUpdatedAt: false }
    saveTableLayout('acme', 'docs', original)
    saveTableLayout('acme', 'docs', copy, 'acme/docs:table:v2')
    expect(loadTableLayout('Acme', 'Docs')).toEqual(original)
    expect(loadTableLayout('acme', 'docs', 'acme/docs:table:v2')).toEqual(copy)
    expect(loadTableLayout('acme', 'docs', 'acme/docs:table:v3')).toEqual(emptyTableLayout)
  })

})
