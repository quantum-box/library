import { describe, expect, it, vi } from 'vitest'
import type { LibraryDataItem } from '../recordsApi'
import { mergeLibraryDataProperty } from './libraryPropertyInput'
import { RowEdits } from './rowEdits'

function deferred() {
  let resolve!: (value: LibraryDataItem) => void
  let reject!: (error: Error) => void
  const promise = new Promise<LibraryDataItem>((accept, refuse) => { resolve = accept; reject = refuse })
  return { promise, resolve, reject }
}

const row: LibraryDataItem = {
  id: '1', name: 'Page', propertyData: [
    { propertyId: 'body', value: { preview: { text: 'preview', truncated: true } } },
    { propertyId: 'tags', value: { string: 'before' } },
  ],
}

describe('optimistic repository edits', () => {
  it('allows only untouched cells to follow the exact local save that advanced the row', async () => {
    const edits = new RowEdits()
    const before = { ...row, recordVersion: '41' }
    const commit = vi.fn()
    edits.onCommit(commit)
    edits.edit(before, mergeLibraryDataProperty(before, 'tags', { string: 'Launch' }), async () => ({
      id: row.id, name: row.name, recordVersion: '42',
      propertyData: [{ propertyId: 'cycle', value: { string: 'Spring' } }],
    }))
    await edits.whenSettled(row.id)
    const saved: LibraryDataItem = commit.mock.calls[0][0]
    const next = mergeLibraryDataProperty(saved, 'due', { date: '2027-01-06' })
    expect(edits.canCommit(saved, next, '41')).toBe(true)
    expect(edits.canCommit(saved, next, '40')).toBe(false)
    expect(edits.canCommit({ ...saved, propertyData: [...saved.propertyData] }, next, '41')).toBe(false)
    expect(edits.canCommit({ ...saved, recordVersion: '43' }, next, '41')).toBe(false)
    expect(edits.canCommit(saved, mergeLibraryDataProperty(saved, 'tags', { string: 'Other' }), '41')).toBe(false)
    expect(edits.canCommit(saved, mergeLibraryDataProperty(saved, 'cycle', { string: 'Summer' }), '41')).toBe(false)
  })

  it('opens on the edited title and keeps a complete body from the cache', async () => {
    const edits = new RowEdits()
    const write = deferred()
    const next = { ...row, name: 'New title' }
    edits.edit(row, next, () => write.promise)
    const opening = edits.opening(row.id)
    expect(opening?.saving).toBe(true)
    expect(opening?.merge(null)).toEqual(next)
    write.resolve(next)
    await edits.whenSettled(row.id)
    const full = mergeLibraryDataProperty(row, 'body', { richText: 'A complete document' })
    expect(opening?.merge(full)).toEqual({ ...full, name: next.name })
    expect(edits.opening(row.id)).toBeUndefined()
  })

  it('allows independent rows while coalescing edits to the same row', async () => {
    const edits = new RowEdits()
    const first = deferred()
    const write = vi.fn(async (item: LibraryDataItem) => item).mockReturnValueOnce(first.promise)
    const commit = vi.fn()
    edits.onCommit(commit)
    const rename = { ...row, name: 'Revised' }
    edits.edit(row, rename, write)
    const one = mergeLibraryDataProperty(rename, 'tags', { string: 'one' })
    edits.edit(rename, one, write)
    const two = mergeLibraryDataProperty(one, 'tags', { string: 'two' })
    edits.edit(one, two, write)
    edits.edit({ ...row, id: '2' }, { ...rename, id: '2' }, write)
    expect(write.mock.calls.map(([item]) => item.id)).toEqual(['1', '2'])
    expect(edits.snapshot().get('1')?.draft).toEqual(two)
    await Promise.resolve()
    expect(edits.snapshot().has('2')).toBe(false)
    first.resolve({ ...rename, recordVersion: '2' })
    await first.promise
    expect(edits.snapshot().get('1')?.draft).toEqual({ ...two, recordVersion: '2' })
    expect(write).toHaveBeenLastCalledWith({
      id: '1', name: 'Revised', recordVersion: '2', propertyData: [{ propertyId: 'tags', value: { string: 'two' } }],
    }, false)
    await Promise.resolve()
    expect(edits.snapshot().size).toBe(0)
    expect(commit.mock.calls.at(-1)?.[0]).toEqual({ ...two, recordVersion: '2' })
  })

  it('keeps newer values on failure and retries only touched properties', async () => {
    const edits = new RowEdits()
    const first = deferred()
    const write = vi.fn(async (item: LibraryDataItem) => item).mockReturnValueOnce(first.promise)
    const one = mergeLibraryDataProperty(row, 'tags', { string: 'one' })
    const two = mergeLibraryDataProperty(one, 'tags', { string: 'two' })
    edits.edit(row, one, write)
    edits.edit(one, { ...two, name: 'Final' }, write)
    first.reject(new Error('offline'))
    await first.promise.catch(() => undefined)
    expect(edits.snapshot().get('1')?.error?.message).toBe('offline')
    expect(edits.snapshot().get('1')?.draft.name).toBe('Final')
    edits.retry('1', write)
    edits.retry('1', write)
    expect(write).toHaveBeenCalledTimes(2)
    expect(write).toHaveBeenLastCalledWith({
      id: '1', name: 'Final', propertyData: [{ propertyId: 'tags', value: { string: 'two' } }],
    }, true)
    await Promise.resolve()
    expect(edits.snapshot().size).toBe(0)
  })

  it('allows discarding just the failed edit and never rolls back another row', async () => {
    const edits = new RowEdits()
    const write = vi.fn().mockRejectedValue(new Error('offline'))
    for (const id of ['a', 'b']) edits.edit({ ...row, id }, { ...row, id, name: 'new' }, write)
    edits.discard('a')
    expect(edits.snapshot().size).toBe(2)
    await Promise.resolve()
    edits.discard('a')
    expect([...edits.snapshot().keys()]).toEqual(['b'])
  })

  it('keeps a page edit visible on return and queues a second edit from the table', async () => {
    const edits = new RowEdits()
    const write = vi.fn(async (patch: LibraryDataItem) => patch)
    const next = { ...row, name: 'New title' }
    const finish = edits.beginPageWrite(row, next)
    const changed = mergeLibraryDataProperty(next, 'tags', { string: 'added' })
    edits.edit(next, changed, write)
    const done = edits.whenSettled(row.id)
    expect(write).not.toHaveBeenCalled()
    expect(edits.snapshot().get(row.id)?.draft).toEqual(changed)
    finish({ ...next, recordVersion: '2' }, new Map())
    expect(write).toHaveBeenCalledWith({
      id: row.id, name: next.name, recordVersion: '2', propertyData: [{ propertyId: 'tags', value: { string: 'added' } }],
    }, false)
    await done
    expect(edits.snapshot().size).toBe(0)
  })

  it('restores only failed fields over a fresh page and discards without undoing other saves', async () => {
    const edits = new RowEdits()
    const first = mergeLibraryDataProperty(row, 'tags', { string: 'draft' })
    const second = { ...first, name: 'Saved title' }
    const earlier = edits.beginPageWrite(row, first)
    const latest = edits.beginPageWrite(first, second)
    earlier(first, new Map())
    expect(edits.snapshot().get(row.id)?.draft).toEqual(second)
    latest({ ...row, name: 'Saved title' }, new Map([['tags', 'write failed']]))
    await edits.whenSettled(row.id)
    expect(edits.snapshot().get(row.id)?.confirmed).toEqual({ ...row, name: 'Saved title' })
    const failed = new Map()
    const remote = mergeLibraryDataProperty({ ...row, name: 'Remote title' }, 'body', { richText: 'Remote body' })
    const restored = mergeLibraryDataProperty(remote, 'tags', { string: 'draft' })
    expect(edits.restoreFailed(remote, failed)).toEqual(restored)
    expect([...failed]).toEqual([['tags', 'write failed']])
    expect(edits.snapshot().get(row.id)?.confirmed).toEqual(remote)
    expect(edits.snapshot().get(row.id)?.draft).toEqual(restored)
    const write = vi.fn(async (patch: LibraryDataItem) => patch)
    edits.retry(row.id, write)
    expect(write).toHaveBeenCalledWith({
      id: row.id, name: 'Remote title', propertyData: [{ propertyId: 'tags', value: { string: 'draft' } }],
    }, false)
    await edits.whenSettled(row.id)
    expect(edits.snapshot().size).toBe(0)
  })
})
