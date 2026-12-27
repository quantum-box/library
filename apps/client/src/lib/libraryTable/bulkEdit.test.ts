import { describe, expect, it, vi } from 'vitest'
import type { LibraryDataItem } from '../recordsApi'
import { editSelected, selectionRange, selectLoaded } from './bulkEdit'

const records = Array.from({ length: 8 }, (_, i): LibraryDataItem => ({
  id: String(i), name: 'row ' + i, recordVersion: '7',
  propertyData: [{ propertyId: 'body', value: { string: 'keep' } }, { propertyId: 'owner', value: { member: i ? 'a' : 'b' } }],
}))
const owner = { id: 'owner', typ: 'Member', name: 'Owner' }

describe('bulk edits', () => {
  it('selects a reversible range without replacing versions from a refresh', () => {
    const selection = selectionRange(records, new Map(), '5', true)
    const refreshed = records.map((r) => ({ ...r, recordVersion: '8' }))
    const range = selectionRange(refreshed, selection, '2', true, '5')
    expect([...range.keys()]).toEqual(['5', '2', '3', '4'])
    expect(range.get('5')?.recordVersion).toBe('7')
    const loaded = selectLoaded(refreshed, range)
    expect(loaded.get('5')?.recordVersion).toBe('7')
    expect(loaded.get('1')?.recordVersion).toBe('8')
    expect([...selectionRange(records, range, '4', false, '3').keys()]).toEqual(['5', '2'])
  })
  it('patches only the chosen column, skips unchanged rows, and reports conflicts without retrying', async () => {
    const write = vi.fn(async (item: LibraryDataItem) => {
      if (item.id === '2') throw { status: 409 }
      return item
    })
    const result = await editSelected([...records, records[1]], owner, { member: 'b' }, write,
      (row) => row.id !== '1', new AbortController().signal, vi.fn())
    expect(write).toHaveBeenCalledTimes(6)
    expect(write).toHaveBeenCalledWith({ id: '2', name: 'row 2', recordVersion: '7',
      propertyData: [{ propertyId: 'owner', value: { member: 'b' } }] })
    expect(result.saved).toHaveLength(5)
    expect(result.skipped).toEqual(['0'])
    expect(result.failed.map((f) => f.item.id).sort()).toEqual(['1', '2'])
    expect(result.failed.every((f) => f.conflict)).toBe(true)
  })
  it('stops scheduling new writes after cancellation or denied access', async () => {
    const ctl = new AbortController()
    const result = await editSelected(records, owner, { member: 'new' }, async (item) => {
      ctl.abort()
      return item
    }, () => true, ctl.signal, vi.fn())
    expect(result.saved).toHaveLength(1)
    expect(result.remaining).toHaveLength(7)
    const failed = await editSelected(records, owner, { member: 'new' }, async () => {
      throw { status: 403 }
    }, () => true, new AbortController().signal, vi.fn())
    expect(failed.failed).toHaveLength(3)
    expect(failed.remaining).toHaveLength(5)
  })
})
