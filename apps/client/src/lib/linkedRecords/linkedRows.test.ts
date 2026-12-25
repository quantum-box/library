import { describe, expect, it } from 'vitest'
import type { RecordLink, RecordLinkDetails } from '../recordsApi'
import { incomingGroups, linkSections, linkedGroupLabel } from './linkedRows'

function link(dataId: string, details: Partial<RecordLinkDetails> = {}, extra: Partial<RecordLink> = {}): RecordLink {
  return {
    incoming: true, propertyId: 'prop_project', propertyLabel: 'project', databaseId: 'db_issues',
    repo: 'issues', repoName: 'Issues', dataId, name: dataId, recordVersion: '1',
    details: { status: null, parent: null, blockedBy: [], dependency: null, ...details },
    ...extra,
  }
}

const compare = (left: string, right: string) => left.localeCompare(right)

describe('incomingGroups', () => {
  it('groups by the column that points here and ignores outgoing links', () => {
    const groups = incomingGroups([
      link('a'), link('b'),
      link('c', { dependency: 'blockedBy' }, { propertyId: 'prop_blocked', propertyLabel: 'ブロック元' }),
      link('d', {}, { incoming: false }),
      link('e', {}, { databaseId: 'db_docs', repo: 'docs', repoName: 'Docs' }),
    ])
    expect(groups.map((group) => [group.repoName, group.links.length, group.ambiguous])).toEqual([
      ['Issues', 2, true], ['Issues', 1, true], ['Docs', 1, false],
    ])
    const t = (key: string) => key
    expect(groups.map((group) => linkedGroupLabel(group, t))).toEqual([
      'Issues · project', 'linkedRecords.dependents', 'Docs',
    ])
  })
})

describe('linkSections', () => {
  const todo = { key: 'todo', name: 'Todo', index: 0 }
  const done = { key: 'done', name: 'Done', index: 1 }
  const epic = { dataId: 'epic', name: 'Epic' }
  const links = [
    link('b', { status: done, parent: epic }),
    link('c', { status: todo }),
    link('a', { status: todo, parent: epic }),
  ]
  const ids = (sections: ReturnType<typeof linkSections>) =>
    sections.map((section) => [section.parent, section.rows.map((row) => row.dataId)])

  it('sorts by status, then name', () => {
    expect(ids(linkSections(links, { status: '', sort: 'status', byParent: false }, compare)))
      .toEqual([[null, ['a', 'c', 'b']]])
  })

  it('groups by parent with the rest last, and filters by status', () => {
    expect(ids(linkSections(links, { status: '', sort: 'name', byParent: true }, compare)))
      .toEqual([['Epic', ['a', 'b']], ['', ['c']]])
    expect(ids(linkSections(links, { status: 'Done', sort: 'name', byParent: true }, compare)))
      .toEqual([['Epic', ['b']]])
    expect(linkSections(links, { status: 'Gone', sort: 'name', byParent: false }, compare)).toEqual([])
  })
})
