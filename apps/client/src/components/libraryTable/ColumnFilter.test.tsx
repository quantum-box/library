import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { DatabaseViewFilters } from '../../lib/databaseViews/types'
import type { LibraryProperty } from '../../lib/recordsApi'
import { LibraryTableColumnHeader } from './LibraryTableColumnHeader'
import { ColumnFilter } from './ViewConditions'

const status: LibraryProperty = { id: 'status', name: 'Status', typ: 'Select', meta: { options: [
  { id: 'todo', key: 'todo', name: 'Todo' }, { id: 'done', key: 'done', name: 'Done' },
] } }

function open(initial: DatabaseViewFilters) {
  const onChange = vi.fn()
  function Header() {
    const [filters, setFilters] = useState(initial)
    return <table><thead><tr>
      <LibraryTableColumnHeader columnId="status" label="Status" width={160} sorted={false} canSort onSort={vi.fn()}
        property={status} renderFilter={(close) => <ColumnFilter field={status} filters={filters} loader={{} as never}
          onChange={(next) => { setFilters(next); onChange(next) }} onDone={close} />} />
    </tr></thead></table>
  }
  render(<Header />)
  const reopen = () => {
    fireEvent.click(screen.getByRole('button', { name: /Options for Status/ }))
    fireEvent.click(screen.getByTestId('library-table-filter-status'))
  }
  reopen()
  return { onChange, reopen }
}

describe('filter from a column header', () => {
  it('adds a rule for the column and keeps the others', () => {
    const other = { propertyId: 'owner', op: 'empty' } as const
    const { onChange } = open({ labels: [], search: '', conditions: [other] })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Todo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onChange.mock.lastCall![0].conditions).toEqual([other, { propertyId: 'status', op: 'is', values: ['todo'] }])
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('edits the existing rule in place, then clears only this column', () => {
    const { onChange, reopen } = open({ labels: [], search: '', conditions: [{ propertyId: 'status', op: 'is', values: ['todo'] }] })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onChange.mock.lastCall![0].conditions).toEqual([{ propertyId: 'status', op: 'is', values: ['todo', 'done'] }])
    reopen()
    fireEvent.click(screen.getByRole('button', { name: /Clear this column/ }))
    expect(onChange.mock.lastCall![0].conditions).toEqual([])
  })
})
