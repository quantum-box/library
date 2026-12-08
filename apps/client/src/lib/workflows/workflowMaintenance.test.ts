import { describe, expect, it } from 'vitest'
import type { LibraryDataItem, LibraryProperty } from '../recordsApi'
import { findMaintenanceIssues, normalizeMaintenanceSettings, resolveMaintenanceSettings, type WorkflowMaintenanceSettings } from './workflowMaintenance'

const status: LibraryProperty = {
  id: 'status', name: 'status', displayName: 'Status', typ: 'Select',
  meta: { options: [
    { id: 'proposed', name: 'Proposed' },
    { id: 'accepted', name: 'Accepted' },
    { id: 'superseded', name: 'Superseded' },
  ] },
}
const supersedes: LibraryProperty = { id: 'supersedes', name: 'supersedes', displayName: '置き換える ADR', typ: 'Relation', meta: { databaseId: 'db' } }
const related: LibraryProperty = { id: 'related', name: 'related', displayName: '関連 ADR', typ: 'Relation', meta: { databaseId: 'db' } }

const settings: WorkflowMaintenanceSettings = {
  statusPropertyId: 'status', replacesPropertyId: 'supersedes',
  replacedOptionIds: ['superseded'], draftOptionIds: ['proposed'], staleDays: 30,
}

function item(id: string, state: string, links: Record<string, string[]> = {}, updatedAt = '2026-12-01T00:00:00Z'): LibraryDataItem {
  return {
    id, name: id, updatedAt,
    propertyData: [
      { propertyId: 'status', value: { optionId: state } },
      ...Object.entries(links).map(([propertyId, dataIds]) => ({ propertyId, value: { dataIds } })),
    ],
  }
}

const now = Date.parse('2026-12-08T00:00:00Z')
const kinds = (issues: { kind: string; recordId: string }[]) => issues.map((issue) => `${issue.kind}:${issue.recordId}`)

describe('workflow maintenance', () => {
  it('fills settings from the repository names', () => {
    expect(resolveMaintenanceSettings({}, [status, supersedes, related], [supersedes, related])).toEqual(settings)
  })

  it('keeps explicit settings and drops options of another property', () => {
    const resolved = resolveMaintenanceSettings(
      { statusPropertyId: 'status', replacedOptionIds: ['accepted', 'gone'], staleDays: 7 },
      [status, supersedes], [supersedes],
    )
    expect(resolved.replacedOptionIds).toEqual(['accepted'])
    expect(resolved.staleDays).toBe(7)
    expect(normalizeMaintenanceSettings({ staleDays: -1, draftOptionIds: ['a', 'a', 3] })).toEqual({ draftOptionIds: ['a'] })
  })

  it('reports a replaced record whose state was not updated, and a replaced state without successor', () => {
    const issues = findMaintenanceIssues({
      items: [
        item('new', 'accepted', { supersedes: ['old'] }),
        item('old', 'accepted', { related: ['orphaned'] }),
        item('orphaned', 'superseded'),
      ],
      relationProperties: [supersedes, related], settings, complete: true, now,
    })
    expect(kinds(issues)).toEqual(['replacedStatusMissing:old', 'replacedWithoutSuccessor:orphaned'])
    expect(issues[0].relatedIds).toEqual(['new'])
  })

  it('reports replacement cycles, broken references only when complete, stale drafts and isolated records', () => {
    const items = [
      item('a', 'superseded', { supersedes: ['b'] }),
      item('b', 'superseded', { supersedes: ['a'], related: ['deleted'] }),
      item('draft', 'proposed', {}, '2026-10-01T00:00:00Z'),
    ]
    const complete = findMaintenanceIssues({ items, relationProperties: [supersedes, related], settings, complete: true, now })
    expect(kinds(complete)).toEqual(['replaceCycle:a', 'brokenReference:b', 'staleDraft:draft', 'isolated:draft'])
    expect(complete[0].relatedIds).toEqual(['b'])
    const partial = findMaintenanceIssues({ items, relationProperties: [supersedes, related], settings, complete: false, now })
    expect(kinds(partial)).not.toContain('brokenReference:b')
  })
})
