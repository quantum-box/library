import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createLibraryRelationRecordLoader } from './relationRecords'

const mocks = vi.hoisted(() => ({
  fetchLibraryRepositories: vi.fn(),
  fetchLibraryRepoTableData: vi.fn(),
  fetchLibraryDataName: vi.fn(),
}))

vi.mock('../recordsApi', () => mocks)

describe('createLibraryRelationRecordLoader', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.fetchLibraryRepositories.mockResolvedValue([
      {
        id: 'rp_people',
        databases: ['db_target'],
        username: 'people',
        name: 'People',
        orgUsername: 'example',
        operatorId: 'operator-example',
      },
    ])
    mocks.fetchLibraryRepoTableData.mockResolvedValue({
      items: [{ id: 'data-1', name: 'Aoi Example', propertyData: [] }],
      properties: [],
      repoName: 'People',
      hasMore: true,
      nextPage: 2,
    })
  })

  it('resolves the canonical database id and keeps pagination', async () => {
    const loader = createLibraryRelationRecordLoader()
    await expect(loader.loadPage('db_target')).resolves.toEqual({
      items: [{ id: 'data-1', name: 'Aoi Example', repository: 'example/people' }],
      hasMore: true,
      nextPage: 2,
      repositoryLabel: 'example / People',
    })
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledWith({
      org: 'example',
      repo: 'people',
      operatorId: 'operator-example',
      databaseId: 'db_target',
      repoName: 'People',
    }, 1)
  })

  it('loads selected labels directly and preserves an unavailable id', async () => {
    mocks.fetchLibraryDataName
      .mockResolvedValueOnce('Haru Example')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
    const loader = createLibraryRelationRecordLoader()

    await expect(loader.loadSelected('db_target', ['data-2', 'missing', 'removed', 'data-2']))
      .resolves.toEqual([
        { id: 'data-2', name: 'Haru Example', repository: 'example/people' },
        { id: 'missing', name: 'missing', unavailable: true },
        { id: 'removed', name: 'removed', unavailable: true },
      ])
  })

  it('rejects a target repository the caller cannot see', async () => {
    const loader = createLibraryRelationRecordLoader()
    await expect(loader.loadPage('other-database'))
      .rejects.toThrow('Relation target unavailable')
  })

  it('deduplicates concurrent title requests for the same selected record', async () => {
    mocks.fetchLibraryDataName.mockResolvedValue('Haru Example')
    const loader = createLibraryRelationRecordLoader()

    await Promise.all([
      loader.loadSelected('db_target', ['data-2']),
      loader.loadSelected('db_target', ['data-2']),
    ])

    expect(mocks.fetchLibraryDataName).toHaveBeenCalledTimes(1)
  })

  it('propagates transient title failures and permits a retry', async () => {
    mocks.fetchLibraryDataName
      .mockRejectedValueOnce(Object.assign(new Error('temporary failure'), { status: 503 }))
      .mockResolvedValueOnce('Haru Example')
    const loader = createLibraryRelationRecordLoader()

    await expect(loader.loadSelected('db_target', ['data-2']))
      .rejects.toThrow('temporary failure')
    await expect(loader.loadSelected('db_target', ['data-2']))
      .resolves.toEqual([{ id: 'data-2', name: 'Haru Example', repository: 'example/people' }])
    expect(mocks.fetchLibraryDataName).toHaveBeenCalledTimes(2)
  })

  it('retries repository discovery after a failed request', async () => {
    mocks.fetchLibraryRepositories
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce([
        {
          id: 'rp_people',
          databases: ['db_target'],
          username: 'people',
          name: 'People',
          orgUsername: 'example',
        },
      ])
    const loader = createLibraryRelationRecordLoader()

    await expect(loader.loadPage('db_target')).rejects.toThrow('temporary failure')
    await expect(loader.loadPage('db_target')).resolves.toMatchObject({
      repositoryLabel: 'example / People',
    })
    expect(mocks.fetchLibraryRepositories).toHaveBeenCalledTimes(2)
  })
  it('resolves a backing Database ID for a distinct Repo ID', async () => {
    mocks.fetchLibraryRepositories.mockResolvedValue([{ id: 'rp_people', databases: ['db_people'], username: 'people', name: 'People', orgUsername: 'example' }])
    await createLibraryRelationRecordLoader().loadPage('db_people')
    expect(mocks.fetchLibraryRepoTableData).toHaveBeenCalledWith(expect.objectContaining({ databaseId: 'db_people', repo: 'people' }), 1)
  })

})
