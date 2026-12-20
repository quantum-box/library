import { describe, expect, it } from 'vitest'
import type { LibraryProperty } from '../recordsApi'
import { canRenameProperty, propertyOptionDraft, propertyRenameDraft, tablePropertyTypeChoices } from './propertyDrafts'

describe('propertyDrafts', () => {
  const original = { id: 'o1', key: 'in_review', name: 'In Review' }
  const tags: LibraryProperty = {
    id: 'p2', name: 'tags', displayName: 'Labels', typ: 'MultiSelect',
    meta: { options: [original, { id: 'o2', key: 'option', name: '開発中' }] },
  }

  it('keeps existing IDs, keys and order when relabelling a shared option', () => {
    const { draft } = propertyOptionDraft(tags, ' 確認中 ', original)
    expect(draft).toEqual({
      name: 'tags', displayName: 'Labels', type: 'MULTI_SELECT',
      options: [
        { id: 'o1', identifier: 'in_review', label: '確認中' },
        { id: 'o2', identifier: 'option', label: '開発中' },
      ],
    })
    expect(original.name).toBe('In Review')
  })

  it('derives keys for additions and avoids collisions even when a label has no Latin characters', () => {
    expect(propertyOptionDraft(tags, 'New tag').draft.options?.at(-1)).toEqual({
      identifier: 'newTag', label: 'New tag',
    })
    expect(propertyOptionDraft(tags, '完了').draft.options?.at(-1)).toEqual({
      identifier: 'option2', label: '完了',
    })
  })

  it('refuses duplicate labels, stale renames and incomplete definitions', () => {
    expect(() => propertyOptionDraft(tags, ' in REVIEW ')).toThrow(/already exists/)
    expect(() => propertyOptionDraft(tags, '開発中', original)).toThrow(/already exists/)
    expect(() => propertyOptionDraft(tags, 'Done', { ...original, name: 'Old' })).toThrow(/changed/)
    expect(() => propertyOptionDraft({ ...tags, meta: null }, 'Done')).toThrow(/changed/)
  })

  it('renames a Select display label without changing its key or options', () => {
    const property: LibraryProperty = {
      id: 'p1',
      name: 'status',
      typ: 'Select',
      meta: { options: [{ id: 'o1', key: 'draft', name: 'Draft' }] },
    }
    expect(propertyRenameDraft(property, 'state')).toEqual({
      name: 'status',
      displayName: 'state',
      type: 'SELECT',
      options: [{ id: 'o1', identifier: 'draft', label: 'Draft' }],
    })
  })

  it('renames an Id display label without changing its key or generator', () => {
    const property: LibraryProperty = {
      id: 'p2',
      name: 'id',
      typ: 'Id',
      meta: { autoGenerate: true },
    }
    expect(propertyRenameDraft(property, 'key')).toEqual({
      name: 'id',
      displayName: 'key',
      type: 'ID',
      autoGenerateId: true,
    })
  })

  it('renames a Relation display label without changing its key or target', () => {
    const property: LibraryProperty = {
      id: 'p3',
      name: 'linked',
      typ: 'Relation',
      meta: { databaseId: 'repo-9' },
    }
    expect(propertyRenameDraft(property, 'related')).toEqual({
      name: 'linked',
      displayName: 'related',
      type: 'RELATION',
      relationDatabaseId: 'repo-9',
    })
  })

  /** Without the metadata the rename would switch generation off silently. */
  it('refuses a rename the listing cannot describe', () => {
    const property: LibraryProperty = { id: 'p4', name: 'id', typ: 'Id', meta: null }
    expect(canRenameProperty(property)).toBe(false)
    expect(propertyRenameDraft(property, 'key')).toBeNull()
  })

  it('offers Relation in the header but leaves expressions to the settings editor', () => {
    const choices = [{ value: 'STRING' as const }, { value: 'RELATION' as const }, { value: 'ROLLUP' as const }]
    expect(tablePropertyTypeChoices(choices)).toEqual([{ value: 'STRING' }, { value: 'RELATION' }])
  })
})
