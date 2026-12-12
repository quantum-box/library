import { describe, expect, it } from 'vitest'
import type { LibraryDataItem, LibraryProperty } from '../recordsApi'
import { mergeLibraryDataProperty } from './libraryPropertyInput'
import { captureMove, reverseMove } from './useRepositoryMove'

const row: LibraryDataItem = { id: 'r', name: 'Page', propertyData: [] }
const dates: LibraryProperty[] = [
  { id: 'a', name: 'Start', typ: 'Date' },
  { id: 'b', name: 'End', typ: 'Date' },
]

describe('undoing a repository move', () => {
  it('clears newly assigned dates without reverting a newer name or property', () => {
    const next = mergeLibraryDataProperty(row, 'a', { date: '2026-01-15' })
    const move = captureMove(row, next, 'v')!
    const latest = mergeLibraryDataProperty({ ...next, name: 'Revised' }, 'notes', { string: 'new' })
    expect(reverseMove(move, latest, dates)).toEqual(mergeLibraryDataProperty(latest, 'a', { date: '' }))
    expect(captureMove(row, row, 'v')).toBeNull()
  })

  it('never partially reverts a range changed by another edit or a deleted field', () => {
    const next = mergeLibraryDataProperty(
      mergeLibraryDataProperty(row, 'a', { date: '2026-01-15' }), 'b', { date: '2026-01-20' },
    )
    const move = captureMove(row, next, 'v')!
    expect(reverseMove(move, mergeLibraryDataProperty(next, 'b', { date: '2026-01-24' }), dates)).toBeNull()
    expect(reverseMove(move, next, [dates[0]])).toBeNull()
    expect(reverseMove(move, { ...next, id: 'different' }, dates)).toBeNull()
  })

  it('avoids moving a card back to a removed group', () => {
    const from = mergeLibraryDataProperty(row, 'status', { optionId: 'before' })
    const to = mergeLibraryDataProperty(row, 'status', { optionId: 'after' })
    const move = captureMove(from, to, 'board')!
    const status: LibraryProperty = { id: 'status', name: 'Status', typ: 'Select' }
    expect(reverseMove(move, to, [status])).toBeNull()
    const options = [{ id: 'before', name: 'Before' }, { id: 'after', name: 'After' }]
    expect(reverseMove(move, to, [{ ...status, meta: { options } }])).toEqual(from)
  })
})
