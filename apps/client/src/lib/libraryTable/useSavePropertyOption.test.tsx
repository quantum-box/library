import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryProperty } from '../recordsApi'

const mocks = vi.hoisted(() => ({
  fetchLibraryRepoProperties: vi.fn(),
  updateRepositoryProperty: vi.fn(),
  rememberProperty: vi.fn(),
}))

vi.mock('../recordsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../recordsApi')>(),
  fetchLibraryRepoProperties: mocks.fetchLibraryRepoProperties,
}))
vi.mock('../repositorySettingsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../repositorySettingsApi')>(),
  updateRepositoryProperty: mocks.updateRepositoryProperty,
}))
vi.mock('../libraryReadCache', () => ({ rememberProperty: mocks.rememberProperty }))

import { RepositorySettingsApiError } from '../repositorySettingsApi'
import { useSavePropertyOption } from './useSavePropertyOption'

const target = { org: 'acme', repo: 'docs' }
const cacheTarget = { ...target, databaseId: 'db-1' }
const todo = { id: 'op-1', key: 'todo', name: 'Todo' }
const doing = { id: 'op-2', key: 'doing', name: 'Doing' }
const stale: LibraryProperty = { id: 'prop', name: 'status', typ: 'Select', meta: { options: [todo] } }
const latest: LibraryProperty = { ...stale, meta: { options: [todo, doing] } }

describe('useSavePropertyOption', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.fetchLibraryRepoProperties.mockResolvedValue([latest])
    mocks.updateRepositoryProperty.mockImplementation(async (_target, _id, draft) => ({
      meta: { options: draft.options.map((option: { identifier: string; label: string }, index: number) => ({
        id: `op-${index + 1}`, key: option.identifier, name: option.label,
      })) },
    }))
  })

  it('adds to the newest options, not the ones on screen, and tells every screen', async () => {
    const { result } = renderHook(() => useSavePropertyOption(target, cacheTarget))
    let id: string | undefined
    await act(async () => { id = await result.current.saveOption(stale, 'Done') })

    expect(id).toBe('op-3')
    const [place, saved] = mocks.rememberProperty.mock.calls[0]
    expect(place).toBe(cacheTarget)
    expect(saved.meta.options.map((option: { name: string }) => option.name)).toEqual(['Todo', 'Doing', 'Done'])
    expect(result.current).toMatchObject({ busy: false, denied: false })
  })

  it('refuses when the property changed type, without writing', async () => {
    mocks.fetchLibraryRepoProperties.mockResolvedValue([{ ...latest, typ: 'String' }])
    const { result } = renderHook(() => useSavePropertyOption(target, cacheTarget))
    await act(async () => { await expect(result.current.saveOption(stale, 'Done')).rejects.toThrow() })
    expect(mocks.updateRepositoryProperty).not.toHaveBeenCalled()
  })

  it('stops offering edits after a permission refusal', async () => {
    mocks.updateRepositoryProperty.mockRejectedValue(new RepositorySettingsApiError('no', 403, 'permission'))
    const { result } = renderHook(() => useSavePropertyOption(target, cacheTarget))
    await act(async () => { await expect(result.current.saveOption(stale, 'Done')).rejects.toThrow() })
    expect(result.current.denied).toBe(true)
    expect(mocks.rememberProperty).not.toHaveBeenCalled()
  })
})
