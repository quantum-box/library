import { useState } from 'react'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { normalizeDatabaseView } from '../databaseViews/databaseViews'
import { clearDatabaseViewDraft, loadDatabaseViewDraft, saveDatabaseViewDraft } from '../databaseViews/drafts'
import type { DatabaseViewDefinition } from '../databaseViews/types'
import type { LibraryProperty } from '../recordsApi'
import { emptyTableLayout, loadTableLayout, reorderProperties, saveTableLayout, setColumnWidth, togglePropertyHidden } from './tableLayout'
import { useRepositoryLayout } from './useRepositoryLayout'

const properties: LibraryProperty[] = [
  { id: 'status', name: 'status', typ: 'Select' },
  { id: 'owner', name: 'owner', typ: 'Member' },
]
const saved = normalizeDatabaseView({ id: 'acme/docs:list:mine', databaseId: 'acme/docs', type: 'list' })
const stored = () => loadTableLayout('acme', 'docs', saved.id)

function mount(fields = properties) {
  return renderHook(() => {
    const [view, setView] = useState<DatabaseViewDefinition>(saved)
    return { view, setView, ...useRepositoryLayout('acme', 'docs', view, fields, true, setView) }
  })
}

describe('sort and columns of a personal view', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('keeps changes in the draft and leaves the saved arrangement alone', () => {
    saveTableLayout('acme', 'docs', { ...emptyTableLayout, hidden: ['owner'] }, saved.id)
    const { result } = mount()
    // What earlier versions stored on the device counts as saved.
    expect(result.current.layout.hidden).toEqual(['owner'])
    expect(result.current.view.layout).toBeUndefined()

    act(() => result.current.setSorting([{ id: 'name', desc: true }]))
    expect(result.current.sorting).toEqual([{ id: 'name', desc: true }])
    expect(result.current.view.layout?.sort).toEqual({ id: 'name', desc: true })
    expect(stored()).toEqual({ ...emptyTableLayout, hidden: ['owner'] })

    act(() => result.current.setView(saved))
    expect(result.current.sorting).toEqual([])
    expect(result.current.layout.hidden).toEqual(['owner'])
  })

  it('has nothing to save once a change is undone by hand', () => {
    const { result } = mount()
    act(() => result.current.updateLayout(togglePropertyHidden(result.current.layout, 'status')))
    expect(result.current.view.layout?.hidden).toEqual(['status'])
    act(() => result.current.updateLayout(togglePropertyHidden(result.current.layout, 'status')))
    expect(result.current.view.layout).toBeUndefined()
  })

  it('distinguishes a 300px timeline name from its automatic width and keeps it in the draft', () => {
    const initial = normalizeDatabaseView({ id: 'acme/docs:timeline', databaseId: 'acme/docs', type: 'timeline' })
    const { result } = renderHook(() => {
      const [view, setView] = useState<DatabaseViewDefinition>(initial)
      return { view, ...useRepositoryLayout('acme', 'docs', view, properties, false, setView) }
    })
    expect(result.current.layout.hidden).toEqual(['status', 'owner'])
    expect(result.current.layout.showUpdatedAt).toBe(false)
    act(() => result.current.updateLayout(setColumnWidth(result.current.layout, 'name', 300)))
    expect(result.current.view.layout?.widths).toEqual({ name: 300 })
    expect(loadTableLayout('acme', 'docs', initial.id)).toEqual(emptyTableLayout)
    act(() => result.current.updateLayout(emptyTableLayout))
    expect(result.current.view.layout).toBeUndefined()
  })

  it('has nothing to save once a moved column is back in its place', () => {
    const { result } = mount()
    const move = (id: string, over: string) => act(() =>
      result.current.updateLayout(reorderProperties(properties, result.current.layout, id, over)))
    move('owner', 'status')
    expect(result.current.view.layout?.order).toEqual(['owner', 'status'])
    move('owner', 'status')
    expect(result.current.view.layout).toBeUndefined()
  })

  it.each([
    ['shown', properties, true],
    ['hidden next to another date', [...properties, { id: 'due', name: 'due', typ: 'Date' }], false],
  ])('has nothing to save once the updated date is back to its default (%s)', (_, fields, initial) => {
    const { result } = mount(fields)
    act(() => result.current.updateLayout({ ...result.current.layout, showUpdatedAt: !initial }))
    expect(result.current.view.layout?.showUpdatedAt).toBe(!initial)
    act(() => result.current.updateLayout({ ...result.current.layout, showUpdatedAt: initial }))
    expect(result.current.view.layout).toBeUndefined()
  })

  it.each([['name', 300], ['updatedAt', 104], ['status', 136]])(
    'has nothing to save once the %s column is back to its default width', (column, width) => {
      const { result } = mount()
      act(() => result.current.updateLayout(setColumnWidth(result.current.layout, column, width + 40)))
      expect(result.current.view.layout?.widths).toEqual({ [column]: width + 40 })
      act(() => result.current.updateLayout(setColumnWidth(result.current.layout, column, width)))
      expect(result.current.view.layout).toBeUndefined()
    })

  it('keeps a filter changed in the same step as the sort', () => {
    const { result } = mount()
    act(() => {
      result.current.setView((view) => ({ ...view, filters: { ...view.filters, options: { status: 'todo' } } }))
      result.current.setSorting([{ id: 'name', desc: false }])
    })
    expect(result.current.view.filters.options).toEqual({ status: 'todo' })
    expect(result.current.view.layout?.sort).toEqual({ id: 'name', desc: false })
  })

  it('restores an unsaved arrangement after a reload of the same tab', () => {
    const layout = { ...emptyTableLayout, sort: { id: 'name', desc: true } }
    saveDatabaseViewDraft({ ...saved, layout })
    expect(loadDatabaseViewDraft(saved)?.layout).toEqual(layout)
    clearDatabaseViewDraft(saved)
    expect(loadDatabaseViewDraft(saved)).toBeNull()
  })
})
