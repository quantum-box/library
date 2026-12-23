import { describe, expect, it } from 'vitest'

import { countRecordsByRepository } from './repositoryRecordCounts'

const issues = { id: 'db-issues', orgUsername: 'acme', repoUsername: 'issues', label: 'acme / issues' }

describe('countRecordsByRepository', () => {
  it('counts a record whose project property names something else', () => {
    const source = { orgUsername: 'acme', repoUsername: 'issues' }
    const counts = countRecordsByRepository(
      [{ ...source, project: 'acme / issues' }, { ...source, project: 'Website redesign' }],
      [issues],
    )

    expect(counts.get('db-issues')).toBe(2)
  })

  it('does not let a project property move a record into another repository', () => {
    const counts = countRecordsByRepository(
      [{ orgUsername: 'acme', repoUsername: 'other', project: 'acme / issues' }],
      [issues],
    )

    expect(counts.get('db-issues')).toBe(0)
  })

  it('places a record without a source repository by its project label', () => {
    expect(countRecordsByRepository([{ project: 'acme / issues' }], [issues]).get('db-issues')).toBe(1)
  })
})
