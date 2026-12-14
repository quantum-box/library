import { afterEach, describe, expect, it, vi } from 'vitest'
import * as cache from '../libraryReadCache'
import * as api from '../recordsApi'
import { moveLibraryDataToParent } from './childData'
import * as crud from './libraryDataCrud'

const repo = { org: 'team', repo: 'handbook' }
const primary = { id: 'p1', name: 'parent', typ: 'Parent' }
const secondary = { id: 'p2', name: 'section', typ: 'Parent' }

describe('moving a sidebar page to the top level', () => {
  afterEach(() => vi.restoreAllMocks())

  function setup(parents: string[]) {
    vi.spyOn(api, 'fetchLibraryRepoProperties').mockResolvedValue([primary, secondary])
    vi.spyOn(api, 'fetchLibraryDataRelations').mockResolvedValue({
      id: 'page', name: 'Notes',
      propertyData: parents.map((propertyId) => ({ propertyId, value: { dataIds: ['chapter'] } })),
    })
    vi.spyOn(cache, 'forgetDataPages').mockResolvedValue(undefined)
    return vi.spyOn(crud, 'updateLibraryData').mockImplementation(async (_target, _properties, item) => item)
  }

  it('clears only the parent field used by the tree', async () => {
    const update = setup([secondary.id])
    await moveLibraryDataToParent(repo, 'page', null)
    expect(update).toHaveBeenCalledWith(repo, [secondary], {
      id: 'page', name: 'Notes', propertyData: [{ propertyId: secondary.id, value: { dataIds: [] } }],
    })
  })

  it('leaves unrelated parent relationships intact when there are several', async () => {
    const update = setup([primary.id, secondary.id])
    await expect(moveLibraryDataToParent(repo, 'page', null)).rejects.toThrow()
    expect(update).not.toHaveBeenCalled()
  })

  it('skips writing a page that already has no parent', async () => {
    const update = setup([])
    await moveLibraryDataToParent(repo, 'page', null)
    expect(update).not.toHaveBeenCalled()
  })
})
