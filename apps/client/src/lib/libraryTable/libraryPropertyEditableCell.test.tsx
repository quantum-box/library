import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LibraryPropertyEditableCell } from './libraryPropertyEditableCell'
import { libraryPropertyValueToGraphqlInput } from './libraryPropertyInput'
import type { LibraryDataItem, LibraryProperty } from '../recordsApi'
import type { LibraryRelationRecordLoader } from './relationRecords'
import type { SavePropertyOption } from './propertyDrafts'

// The date cases close the popover before its lazy calendar has loaded.
// Load its locales during test collection so that work cannot run inside
// the following relation picker's timeout.
import '../../components/libraryTable/CellCalendar'

const dateProperty: LibraryProperty = {
  id: 'prop-date',
  name: 'date',
  typ: 'Date',
}

const booleanProperty: LibraryProperty = {
  id: 'prop-done',
  name: 'done',
  typ: 'Boolean',
}

const item: LibraryDataItem = {
  id: 'data-1',
  name: 'Sample row',
  propertyData: [{ propertyId: 'prop-date', value: { date: '2026-08-30' } }],
}

beforeEach(() => {
  const originalScroll = HTMLElement.prototype.scrollIntoView
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  return () => {
    vi.unstubAllGlobals()
    HTMLElement.prototype.scrollIntoView = originalScroll
  }
})

describe('inline option picker', () => {
  const property: LibraryProperty = {
    id: 'status', name: 'Status', typ: 'Select',
    meta: { options: [{ id: 'a', name: 'Draft' }, { id: 'b', name: 'In review, QA' }, { id: 'c', key: 'done' }] },
  }

  function setup(multiple = false, disabled = false, onSaveOption?: SavePropertyOption) {
    const onCommit = vi.fn()
    const openRow = vi.fn()
    const value = multiple ? { optionIds: ['a'] } : { optionId: 'a' }
    render(
      <div onClick={openRow}>
        <LibraryPropertyEditableCell
          item={{ ...item, propertyData: [{ propertyId: 'status', value }] }}
          property={multiple ? { ...property, typ: 'MultiSelect' } : property}
          activation="single" disabled={disabled} onCommit={onCommit} onSaveOption={onSaveOption}
        />
      </div>,
    )
    const trigger = screen.getByTestId('library-editable-cell-status')
    fireEvent.click(trigger)
    return { trigger, onCommit, openRow }
  }

  it('filters the original labels and commits the option id without opening the row', () => {
    const { onCommit, openRow } = setup()
    const search = screen.getByRole('combobox')
    expect(search).toHaveFocus()
    expect(screen.getByRole('option', { name: 'Draft' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.change(search, { target: { value: 'missing' } })
    expect(screen.getByText('No matches')).toBeVisible()
    fireEvent.change(search, { target: { value: 'QA' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('option', { name: 'In review, QA' }))
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit.mock.calls[0][0].propertyData).toEqual([{ propertyId: 'status', value: { optionId: 'b' } }])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(openRow).not.toHaveBeenCalled()
  })

  it('stages multiple tags until done and never splits a label on commas', () => {
    const { onCommit } = setup(true)
    fireEvent.click(screen.getByRole('option', { name: 'In review, QA' }))
    fireEvent.click(screen.getByRole('option', { name: 'done' }))
    fireEvent.click(screen.getByRole('button', { name: /Remove Draft/ }))
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onCommit.mock.calls[0][0].propertyData).toEqual([{ propertyId: 'status', value: { optionIds: ['b', 'c'] } }])
  })

  it('retains the draft on a failed addition, then commits only the returned ID on retry', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('Could not save')).mockResolvedValueOnce('new-id')
    const { onCommit, openRow } = setup(false, false, save)
    const search = screen.getByRole('combobox')
    fireEvent.change(search, { target: { value: ' 検討中 ' } })
    fireEvent.click(screen.getByRole('option', { name: 'Add “検討中”' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save')
    expect(search).toHaveValue(' 検討中 ')
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('option', { name: 'Add “検討中”' }))
    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1))
    expect(save).toHaveBeenCalledWith(property, '検討中', undefined)
    expect(onCommit.mock.calls[0][0].propertyData[0].value).toEqual({ optionId: 'new-id' })
    expect(openRow).not.toHaveBeenCalled()
  })

  it('returns to the filtered picker on Escape without saving a rename or changing the cell', async () => {
    const save = vi.fn()
    const { onCommit } = setup(false, false, save)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'done' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Edit done' }))
    const edit = screen.getByRole('textbox', { name: 'Rename' })
    fireEvent.change(edit, { target: { value: 'Complete' } })
    fireEvent.keyDown(edit, { key: 'Escape' })
    expect(await screen.findByRole('combobox')).toHaveValue('done')
    expect(screen.getByRole('combobox')).toHaveFocus()
    expect(save).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it.each([true, false])('cancels with Escape and clears explicitly (multiple=%s)', async (multiple) => {
    const { trigger, onCommit } = setup(multiple)
    if (multiple) fireEvent.click(screen.getByRole('option', { name: 'done' }))
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(onCommit.mock.calls[0][0].propertyData[0].value).toEqual(multiple ? { optionIds: [] } : { optionId: '' })
  })

  it('does not expose editing on locked cells', () => {
    const { trigger, onCommit } = setup(false, true)
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onCommit).not.toHaveBeenCalled()
  })
})

describe('LibraryPropertyEditableCell', () => {
  it.each(['single', 'double'] as const)('keeps Id values read-only with %s activation', (activation) => {
    const onCommit = vi.fn()
    render(
      <LibraryPropertyEditableCell
        item={{ ...item, propertyData: [{ propertyId: 'prop-id', value: { id: 'record-123' } }] }}
        property={{ id: 'prop-id', name: 'id', typ: 'Id' }}
        activation={activation}
        onCommit={onCommit}
      />,
    )

    const value = screen.getByText('record-123')
    fireEvent.click(value)
    fireEvent.doubleClick(value)
    fireEvent.keyDown(value, { key: 'Enter' })
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('opens the editor on a single click where the surface asks for it', () => {
    render(
      <LibraryPropertyEditableCell
        item={item}
        property={dateProperty}
        activation="single"
        onCommit={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByTestId('library-editable-cell-prop-date'))
    expect(screen.getByDisplayValue('2026-08-30')).toBeInTheDocument()
  })

  it('leaves a table cell on double-click activation', () => {
    render(
      <LibraryPropertyEditableCell item={item} property={dateProperty} onCommit={vi.fn()} />,
    )
    const cell = screen.getByTestId('library-editable-cell-prop-date')

    fireEvent.click(cell)
    expect(screen.queryByDisplayValue('2026-08-30')).not.toBeInTheDocument()

    fireEvent.doubleClick(cell)
    expect(screen.getByDisplayValue('2026-08-30')).toBeInTheDocument()
  })

  it('commits an emptied value as an explicit clear, because updateData patches', () => {
    const onCommit = vi.fn()
    render(
      <LibraryPropertyEditableCell
        item={item}
        property={dateProperty}
        activation="single"
        onCommit={onCommit}
      />,
    )

    fireEvent.click(screen.getByTestId('library-editable-cell-prop-date'))
    const input = screen.getByDisplayValue('2026-08-30')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    const next = onCommit.mock.calls[0][0] as LibraryDataItem
    expect(next.propertyData).toEqual([{ propertyId: 'prop-date', value: { date: '' } }])
    expect(libraryPropertyValueToGraphqlInput(dateProperty, next.propertyData[0].value)).toEqual({
      date: '',
    })
  })

  it('keeps an invalid date out of the patch and converts a valid wall time to an instant', () => {
    const onCommit = vi.fn()
    render(<LibraryPropertyEditableCell
      item={{ ...item, propertyData: [] }}
      property={{ ...dateProperty, meta: { includeTime: true } }}
      activation="single" onCommit={onCommit}
    />)
    fireEvent.click(screen.getByTestId('library-editable-cell-prop-date'))
    const day = screen.getByTestId('library-editable-input-prop-date')
    fireEvent.change(day, { target: { value: '2026-02-30' } })
    fireEvent.keyDown(day, { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeVisible()
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.change(day, { target: { value: '2026-02-20' } })
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '14:30' } })
    fireEvent.keyDown(day, { key: 'Enter' })
    expect(onCommit.mock.calls[0][0].propertyData[0].value).toEqual({
      date: new Date(2026, 1, 20, 14, 30).toISOString(),
    })
  })

  it('keeps the row stable while editing multiple lines and handles IME confirmation separately', () => {
    const onCommit = vi.fn()
    render(<LibraryPropertyEditableCell
      item={{ ...item, propertyData: [{ propertyId: 'notes', value: { markdown: 'First' } }] }}
      property={{ id: 'notes', name: 'Notes', typ: 'Markdown' }}
      activation="single" onCommit={onCommit}
    />)
    const trigger = screen.getByRole('button', { name: 'Edit Notes' })
    fireEvent.click(trigger)
    expect(trigger).toHaveTextContent('First')
    const editor = within(screen.getByRole('dialog')).getByRole('textbox')
    fireEvent.change(editor, { target: { value: 'First\n追加' } })
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true, isComposing: true })
    fireEvent.keyDown(editor, { key: 'Enter' })
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true })
    expect(onCommit.mock.calls[0][0].propertyData[0].value).toEqual({ markdown: 'First\n追加' })
  })

  it('toggles a Boolean straight from the cell, with no edit mode in between', () => {
    const onCommit = vi.fn()
    render(
      <LibraryPropertyEditableCell
        item={{ id: 'data-1', name: 'Sample row', propertyData: [] }}
        property={booleanProperty}
        onCommit={onCommit}
      />,
    )

    const checkbox = screen.getByTestId('library-editable-input-prop-done')
    expect(checkbox).not.toBeChecked()
    fireEvent.click(checkbox)

    const next = onCommit.mock.calls[0][0] as LibraryDataItem
    expect(next.propertyData).toEqual([{ propertyId: 'prop-done', value: { boolean: true } }])
    expect(libraryPropertyValueToGraphqlInput(booleanProperty, next.propertyData[0].value)).toEqual(
      { boolean: true },
    )
  })

  it('keeps false as a value rather than reading it as an empty cell', () => {
    const onCommit = vi.fn()
    render(
      <LibraryPropertyEditableCell
        item={{
          id: 'data-1',
          name: 'Sample row',
          propertyData: [{ propertyId: 'prop-done', value: { boolean: true } }],
        }}
        property={booleanProperty}
        onCommit={onCommit}
      />,
    )

    fireEvent.click(screen.getByTestId('library-editable-input-prop-done'))

    const next = onCommit.mock.calls[0][0] as LibraryDataItem
    expect(next.propertyData).toEqual([{ propertyId: 'prop-done', value: { boolean: false } }])
    expect(libraryPropertyValueToGraphqlInput(booleanProperty, next.propertyData[0].value)).toEqual(
      { boolean: false },
    )
  })

  it('selects and clears Relation records without entering data ids', async () => {
    const relationProperty: LibraryProperty = {
      id: 'prop-related',
      name: 'Related people',
      typ: 'Relation',
      meta: { databaseId: 'database-target' },
    }
    const relationLoader: LibraryRelationRecordLoader = {
      loadSelected: vi.fn().mockResolvedValue([{ id: 'data-1', name: 'Aoi Example' }]),
      loadPage: vi.fn()
        .mockResolvedValueOnce({
          items: [{ id: 'data-1', name: 'Aoi Example' }],
          hasMore: true,
          nextPage: 2,
          repositoryLabel: 'example / People',
        })
        .mockResolvedValueOnce({
          items: [{ id: 'data-2', name: 'Haru Example' }],
          hasMore: false,
          repositoryLabel: 'example / People',
        }),
    }
    const onCommit = vi.fn()
    render(
      <LibraryPropertyEditableCell
        item={{
          id: 'data-source',
          name: 'Source',
          propertyData: [{ propertyId: relationProperty.id, value: { dataIds: ['data-1'] } }],
        }}
        property={relationProperty}
        activation="single"
        relationLoader={relationLoader}
        onCommit={onCommit}
      />,
    )

    await waitFor(() => expect(screen.getByText('Aoi Example')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('library-relation-cell-prop-related'))
    const options = await screen.findByTestId('library-relation-options')
    fireEvent.click(await screen.findByRole('button', { name: 'Load more records' }))
    await waitFor(() => expect(within(options).getByText('Haru Example')).toBeInTheDocument())
    expect(relationLoader.loadPage).toHaveBeenLastCalledWith('database-target', 2)
    fireEvent.click(within(options).getByText('Aoi Example'))
    fireEvent.click(within(options).getByText('Haru Example'))
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 links' }))

    const next = onCommit.mock.calls[0][0] as LibraryDataItem
    expect(next.propertyData).toEqual([
      { propertyId: relationProperty.id, value: { dataIds: ['data-2'] } },
    ])
  })

  it('can explicitly unlink records after access to the target was lost', async () => {
    const onCommit = vi.fn()
    render(<LibraryPropertyEditableCell
      item={{ ...item, propertyData: [{ propertyId: 'owner', value: { dataIds: ['private-1'] } }] }}
      property={{ id: 'owner', name: 'Owner', typ: 'Relation', meta: { databaseId: 'people' } }}
      activation="single"
      relationLoader={{
        loadPage: vi.fn().mockRejectedValue(new Error('Target unavailable')),
        loadSelected: vi.fn().mockRejectedValue(new Error('Target unavailable')),
      }}
      onCommit={onCommit}
    />)
    fireEvent.click(screen.getByTestId('library-relation-cell-owner'))
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: /Save 1 link/ })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Clear links' }))
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save 0 links' }))
    expect(onCommit.mock.calls[0][0].propertyData).toEqual([{ propertyId: 'owner', value: { dataIds: [] } }])
  })

  it('will not apply a pending selection to a new revision that arrived while editing', async () => {
    const onCommit = vi.fn()
    const loader = {
      loadSelected: vi.fn().mockResolvedValue([]),
      loadPage: vi.fn().mockResolvedValue({ items: [{ id: 'person', name: 'Aoi' }], repositoryLabel: 'People' }),
    }
    const editor = (recordVersion: string) => <LibraryPropertyEditableCell
      item={{ ...item, propertyData: [], recordVersion }}
      property={{ id: 'owner', name: 'Owner', typ: 'Relation', meta: { databaseId: 'people' } }}
      activation="single"
      relationLoader={loader}
      onCommit={onCommit}
    />
    const { rerender } = render(editor('9007199254740992'))
    fireEvent.click(screen.getByTestId('library-relation-cell-owner'))
    fireEvent.click(await screen.findByRole('option', { name: /Aoi/ }))
    rerender(editor('9007199254740993'))
    expect(screen.getByRole('alert')).toHaveTextContent('The record changed')
    expect(screen.getByRole('option', { name: /Aoi/ })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('button', { name: /Save 1 link/ })).toBeDisabled()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('replaces the parent when choosing another page and excludes the page itself', async () => {
    const property: LibraryProperty = {
      id: 'parent',
      name: 'Parent page',
      typ: 'Parent',
      meta: { databaseId: 'db_pages' },
    }
    const items = [
      { id: 'child', name: 'Current page' },
      { id: 'old', name: 'Old parent' },
      { id: 'new', name: 'New parent' },
    ]
    const onCommit = vi.fn()
    render(<LibraryPropertyEditableCell
      item={{ id: 'child', name: 'Current page', propertyData: [{ propertyId: 'parent', value: { dataIds: ['old'] } }] }}
      property={property}
      activation="single"
      relationLoader={{
        loadSelected: vi.fn().mockResolvedValue([items[1]]),
        loadPage: vi.fn().mockResolvedValue({ items, hasMore: false, repositoryLabel: 'Pages' }),
      }}
      onCommit={onCommit}
    />)

    fireEvent.click(screen.getByTestId('library-relation-cell-parent'))
    const options = within(await screen.findByTestId('library-relation-options'))
    fireEvent.click(await options.findByText('New parent'))
    expect(options.queryByText('Current page')).not.toBeInTheDocument()
    expect(options.getByRole('option', { name: /Old parent/ })).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onCommit.mock.calls[0][0].propertyData).toEqual([{ propertyId: 'parent', value: { dataIds: ['new'] } }])
  })
})
