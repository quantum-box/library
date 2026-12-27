import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useSidebarRepositoryOrder } from './sidebarRepositoryOrder'

const repositories = ['a', 'b', 'c'].map((name) => ({ id: `team/${name}`, databaseId: name }))
const all = ['a', 'b', 'c']

describe('sidebar repository order', () => {
  beforeEach(() => window.localStorage.clear())

  it('keeps the default order until a repository is moved, then persists it per viewer', () => {
    const { result } = renderHook(() => useSidebarRepositoryOrder('me'))
    const ids = () => result.current.sortRepositories(repositories).map(({ databaseId }) => databaseId)
    expect(ids()).toEqual(['a', 'b', 'c'])
    act(() => result.current.moveRepository('c', 'a', false, all))
    expect(ids()).toEqual(['c', 'a', 'b'])
    act(() => result.current.moveRepository('c', 'a', true, all))
    expect(ids()).toEqual(['a', 'c', 'b'])

    const reopened = renderHook(() => useSidebarRepositoryOrder('me')).result.current
    expect(reopened.sortRepositories(repositories).map(({ databaseId }) => databaseId)).toEqual(['a', 'c', 'b'])
    const other = renderHook(() => useSidebarRepositoryOrder('someone-else')).result.current
    expect(other.sortRepositories(repositories)).toEqual(repositories)
  })

  it('puts new repositories last and survives renames and repositories that are not loaded', () => {
    const { result } = renderHook(() => useSidebarRepositoryOrder('me'))
    act(() => result.current.moveRepository('c', 'a', false, all))
    act(() => result.current.moveRepository('b', 'c', false, ['c', 'b']))
    const later = [{ id: 'team/new', databaseId: 'new' }, { id: 'team/renamed', databaseId: 'a' }, ...repositories.slice(1)]
    expect(result.current.sortRepositories(later).map(({ databaseId }) => databaseId)).toEqual(['b', 'c', 'a', 'new'])
  })
})
