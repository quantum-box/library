import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchLibrarySidebarPageOrder, updateLibrarySidebarPageOrder } from '../recordsApi'
import { useSidebarTreeOrder } from './useSidebarPreferences'
import { notifySidebarPageOrderChanged } from './workspaceEvents'

vi.mock('../recordsApi', () => ({
  fetchLibrarySidebarPageOrder: vi.fn(),
  updateLibrarySidebarPageOrder: vi.fn(),
}))

const target = { org: 'team', repo: 'handbook' }
const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

describe('sidebar page order', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(fetchLibrarySidebarPageOrder).mockResolvedValue({})
  })

  it('loads only open trees and retries an interrupted first load', async () => {
    const fetchOrder = vi.mocked(fetchLibrarySidebarPageOrder)
    fetchOrder.mockImplementationOnce((_target, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason))
    }))
    fetchOrder.mockResolvedValueOnce({ null: ['c', 'a', 'b'] })
    const view = renderHook((open) => useSidebarTreeOrder(target, open), { initialProps: false })
    expect(fetchOrder).not.toHaveBeenCalled()
    view.rerender(true)
    view.rerender(false)
    view.rerender(true)
    await waitFor(() => expect(view.result.current.sortPages(null, rows)[0].id).toBe('c'))
    expect(fetchOrder).toHaveBeenCalledTimes(2)
    view.rerender(false)
    view.rerender(true)
    expect(fetchOrder).toHaveBeenCalledTimes(2)
  })

  it('keeps older and not-yet-loaded siblings in place when reordering children', async () => {
    vi.mocked(fetchLibrarySidebarPageOrder).mockResolvedValue({ parent: ['b', 'unloaded', 'a'], null: ['parent'] })
    const { result } = renderHook(() => useSidebarTreeOrder(target, true))
    const pages = [
      { id: 'a', createdAt: '2026-04-03' },
      { id: 'b', createdAt: '2026-04-04' },
      { id: 'older', createdAt: '2026-04-01' },
    ]
    const ids = () => result.current.sortPages('parent', pages).map(({ id }) => id)
    await waitFor(() => expect(ids()).toEqual(['older', 'b', 'a']))
    await act(() => result.current.reorderPages('parent', 'a', 'b', false, ids()))
    expect(ids()).toEqual(['older', 'a', 'b'])
    expect(updateLibrarySidebarPageOrder).toHaveBeenCalledWith(target, {
      parent: ['older', 'a', 'b', 'unloaded'], null: ['parent'],
    })
  })

  it('does not undo a newer drag when an earlier save completes and rolls back only the failed save', async () => {
    let finishFirst!: () => void
    let failSecond!: () => void
    vi.mocked(updateLibrarySidebarPageOrder)
      .mockImplementationOnce(async (_target, order) => {
        await new Promise<void>((resolve) => { finishFirst = resolve })
        notifySidebarPageOrderChanged({ ...target, order })
      })
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        failSecond = () => reject(new Error('offline'))
      }))
    const { result } = renderHook(() => useSidebarTreeOrder(target, true))
    const ids = () => result.current.sortPages(null, rows).map(({ id }) => id)
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => { first = result.current.reorderPages(null, 'b', 'a', false, ids()) })
    expect(ids()).toEqual(['b', 'a', 'c'])
    await act(async () => { second = result.current.reorderPages(null, 'c', 'b', false, ids()) })
    expect(ids()).toEqual(['c', 'b', 'a'])
    await act(async () => {
      finishFirst()
      await first
    })
    expect(ids()).toEqual(['c', 'b', 'a'])
    await act(async () => {
      failSecond()
      await expect(second).rejects.toThrow('offline')
    })
    expect(ids()).toEqual(['b', 'a', 'c'])
  })
})
