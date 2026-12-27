import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createNewDatabaseView } from '../../lib/databaseViews/databaseViews'
import { emptyTableLayout } from '../../lib/libraryTable/tableLayout'
import type { DatabaseViewDefinition } from '../../lib/databaseViews/types'
import type { LibraryProperty } from '../../lib/recordsApi'
import { RepositoryFilters } from './RepositoryFilters'

const status: LibraryProperty = { id: 'status', name: 'Status', typ: 'Select', meta: { options: [{ id: 'todo', key: 'todo', name: 'Todo' }] } }
const filters = { labels: [], search: 'kept', options: { status: 'todo' } }
const sort = { id: 'name', desc: false }

function open(changes: Partial<DatabaseViewDefinition>, current?: typeof sort) {
  const view = { ...createNewDatabaseView('db', 'table', 0), ...changes }
  const onChange = vi.fn()
  const onSort = vi.fn()
  render(<RepositoryFilters view={view} properties={[status]} sortable={[status]} sort={current}
    relationLoader={{} as never} onChange={onChange} onSort={onSort} />)
  const trigger = screen.getByRole('button', { name: /^Filter and sort/ })
  fireEvent.click(trigger)
  const reset = (name: string) => within(screen.getByRole('region', { name })).queryByRole('button', { name: 'Reset' })
  return { view, onChange, onSort, trigger, reset }
}

describe('filter and sort menu', () => {
  it('clears filters without touching either kind of sort', () => {
    const sorting = { id: 'title', desc: true } as const
    const { view, onChange, onSort, reset } = open({ filters, sorting }, sort)
    fireEvent.click(reset('Filter')!)
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...view, sorting, filters: { labels: [], search: 'kept' } })
    expect(onSort).not.toHaveBeenCalled()
  })

  it('clears a personal sort, including one saved by an earlier version, and keeps filters', () => {
    const { view, onChange, onSort, reset } = open({ filters, sorting: { id: 'title', desc: true } }, sort)
    fireEvent.click(reset('Sort')!)
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...view, sorting: null })
    expect(onSort).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('clears both sorts of a shared view in one change', () => {
    const shared = { revision: 3, layout: { ...emptyTableLayout, sort } }
    const { view, onChange, onSort, reset } = open({ shared, sorting: { id: 'title', desc: true } }, sort)
    fireEvent.click(reset('Sort')!)
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      ...view, sorting: null, shared: { revision: 3, layout: { ...emptyTableLayout, sort: undefined } },
    })
    expect(onSort).not.toHaveBeenCalled()
  })

  it('shows an arrow only when the sort is the only thing applied', () => {
    const { trigger, reset } = open({}, sort)
    expect(trigger.querySelector('.lucide-arrow-up')).not.toBeNull()
    expect(reset('Filter')).toBeNull()
  })
})
