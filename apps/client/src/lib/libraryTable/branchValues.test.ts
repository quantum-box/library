import { describe, expect, it, vi } from 'vitest'
import type { BranchDetail, BranchField } from '../recordBranches'
import { branchRelationLoader, branchValue, editValue } from './branchValues'

function field(typeKey: string, proposed: unknown = null): BranchField {
  return { typeKey, propertyId: 'pr_1', key: 'original', label: 'Value', proposed,
    editable: true, conflict: false, changed: true, base: null, main: null, relationDatabaseId: null }
}

describe('typed branch edits', () => {
  it('preserves false, zero, quantities and the full block document', () => {
    for (const [type, value] of [
      ['boolean', false], ['integer', 0], ['decimal', '123456789012345678.001'],
      ['quantity', { value: '2.50', unit: 'kg' }],
      ['location', { latitude: 34.123, longitude: -72.22 }],
      ['rich_text', [{ type: 'paragraph', content: [{ type: 'text', text: 'Draft', styles: { bold: true } }] }]],
      ['relation', { database_id: 'db_people', data_ids: ['person-1', 'person-2'] }],
    ] as const) {
      const item = field(type, value)
      expect(branchValue(item, editValue(item))).toEqual(value)
    }
  })

  it('keeps invalid inputs distinct from an explicit clear', () => {
    for (const [type, input] of [['integer', '3.5'], ['integer', '2147483648'], ['decimal', '1e-6'],
      ['quantity', '1 something'], ['rich_text', '{}'], ['location', '100, 12']]) {
      expect(branchValue(field(type), input)).toBeUndefined()
      expect(branchValue(field(type), '')).toBeNull()
    }
  })

  it('shows new records only in the right database and never looks them up on main', async () => {
    const api = {
      loadPage: vi.fn().mockResolvedValue({ items: [{ id: 'old', name: 'Original' }], hasMore: false, repositoryLabel: 'People' }),
      loadSelected: vi.fn().mockResolvedValue([{ id: 'old', name: 'Original' }]),
    }
    const detail = { records: [
      { databaseId: 'people', dataId: 'reserved', name: 'Draft', baseVersion: null },
      { databaseId: 'other', dataId: 'private', name: 'Hidden', baseVersion: null },
      { databaseId: 'people', dataId: 'old', name: 'Rename', baseVersion: '1' },
    ] } as BranchDetail
    const loader = branchRelationLoader(detail, api)
    expect((await loader.loadPage('people')).items.map((row) => row.name)).toEqual(['Draft', 'Original'])
    expect((await loader.loadPage('people', 2)).items.map((row) => row.name)).toEqual(['Original'])
    expect(await loader.loadSelected('people', ['reserved'])).toEqual([{ id: 'reserved', name: 'Draft' }])
    expect(api.loadSelected).not.toHaveBeenCalled()
    expect((await loader.loadSelected('people', ['old', 'reserved'])).map((row) => row.name)).toEqual(['Original', 'Draft'])
    expect(api.loadSelected).toHaveBeenCalledWith('people', ['old'])
  })
})
