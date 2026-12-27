import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LibraryDataItem } from '../../lib/recordsApi'
import { useBulkSelection } from './useBulkSelection'

const records: LibraryDataItem[] = Array.from({ length: 7 }, (_, i) => ({
  id: String(i), name: String(i), recordVersion: '2', propertyData: [],
}))

function start() {
  let release!: () => void
  const gate = new Promise<void>((done) => { release = done })
  const write = vi.fn(async (patch: LibraryDataItem) => {
    await gate
    return { ...patch, recordVersion: '3' }
  })
  const initialProps = { repository: 'repo', scope: 'initial', onFinish: vi.fn() }
  const hook = renderHook((props) => useBulkSelection({
    ...props, locked: false, eligible: () => true, write,
  }), { initialProps })
  act(() => {
    hook.result.current.rows.current = records
    hook.result.current.select(records)
  })
  let done!: Promise<void>
  act(() => {
    done = hook.result.current.submit({ id: 'owner', name: 'Owner', typ: 'Member' }, { member: 'person' })
  })
  return { ...hook, initialProps, write, settle: () => act(async () => { release(); await done }) }
}

describe('bulk edit acknowledgement', () => {
  it('stops on a view switch and refreshes the new scope with accepted writes only', async () => {
    const { result, initialProps, write, rerender, settle } = start()
    const next = vi.fn()
    expect(result.current.busy).toBe(true)
    expect(write).toHaveBeenCalledTimes(3)
    rerender({ ...initialProps, scope: 'another view', onFinish: next })
    expect(result.current.selection).toBeUndefined()
    await settle()
    expect(write).toHaveBeenCalledTimes(3)
    expect(initialProps.onFinish).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].map((item: LibraryDataItem) => item.id)).toEqual(['0', '1', '2'])
    expect(result.current.report).toBeUndefined()
  })

  it.each(['account', 'repository', 'unmount'])('does not share records across a change of %s', async (boundary) => {
    const { initialProps, rerender, unmount, settle, write } = start()
    if (boundary === 'account') act(() => { window.dispatchEvent(new Event('library-auth-change')) })
    if (boundary === 'repository') rerender({ ...initialProps, repository: 'other', scope: 'other' })
    if (boundary === 'unmount') unmount()
    await settle()
    expect(initialProps.onFinish).not.toHaveBeenCalled()
    expect(write).toHaveBeenCalledTimes(3)
  })
})
