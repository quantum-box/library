import { describe, expect, it } from 'vitest'
import { inheritConditions, normalizeConditions } from './conditions'
import { listingRequest } from '../libraryTable/useListingScope'
import type { LibraryProperty } from '../recordsApi'
import type { DatabaseViewFilters, ViewCondition } from './types'
import { createNewDatabaseView } from './databaseViews'
import { fromRepositoryView, repositoryViewDefinition } from './repositoryViews'

const fields: LibraryProperty[] = [
  { id: 'person', name: 'Owner', typ: 'Member', meta: { options: [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }] } },
  { id: 'range', name: 'Period', typ: 'Relation', meta: { databaseId: 'periods' } },
  { id: 'state', name: 'State', typ: 'Select', meta: { options: [{ id: 'open' }, { id: 'closed' }] } },
  { id: 'date', name: 'Due', typ: 'Date' },
  { id: 'flag', name: 'Published', typ: 'Boolean' },
  { id: 'body', name: 'Body', typ: 'RichText' },
]
const rules: ViewCondition[] = [
  { propertyId: 'person', op: 'me' },
  { propertyId: 'range', op: 'currentPeriod', startId: 'from', endId: 'to' },
  { propertyId: 'state', op: 'isNot', values: ['closed'] },
  { propertyId: 'date', op: 'today' },
]

describe('listing conditions', () => {
  it('sends only criteria and matching directory IDs to the listing API', () => {
    const f: DatabaseViewFilters = { search: '', labels: [], conditions: rules, matchAny: true, options: { flag: 'false' } }
    const args = listingRequest(f, 'Ｂob', { id: 'property:person', desc: true }, fields)
    expect(args).toEqual({
      filters: [{ propertyId: 'flag', value: 'false' }],
      view: { conditions: rules, matchAny: true, offsetMinutes: -new Date().getTimezoneOffset(), search: 'Ｂob',
        orderBy: 'property:person', descending: true, memberMatches: ['b'], memberOrder: ['a', 'b'] },
    })
    expect(listingRequest(undefined, '', { id: 'property:body', desc: true }, fields)).toEqual({})
    expect(listingRequest(undefined, '', { id: 'name', desc: false }, [], 'de')).toEqual({
      view: { orderBy: 'name', descending: false, locale: 'de' },
    })
    expect(listingRequest(undefined, '', { id: 'property:date', desc: false }, fields).view?.offsetMinutes)
      .toBe(-new Date().getTimezoneOffset())
  })
  it('keeps shared definitions free of query text, names, resolved periods, and aggregate data', () => {
    const original = createNewDatabaseView('team/pages', 'list', 0, 'Mine')
    const summary = { databaseId: 'source', relationId: 'ref', groupId: 'state', completeId: 'done' }
    const untrusted = { ...summary, records: [{ name: 'private', total: 2 }] }
    const filters = { ...original.filters, conditions: rules.map((c) => ({ ...c, resolved: ['private'] })), matchAny: true, search: 'private' }
    const definition = repositoryViewDefinition({ ...original, filters }, { layout: { order: [], hidden: [], widths: {}, summary: untrusted } })
    expect(JSON.stringify(definition)).not.toContain('private')
    const restored = fromRepositoryView('team/pages', { id: 'shared', revision: 1, definition })
    expect(restored.filters.conditions).toEqual(rules)
    expect(restored.filters.matchAny).toBe(true)
    expect(restored.shared?.layout?.summary).toEqual(summary)
    expect(normalizeConditions([{ propertyId: 'person', op: 'me', values: ['private'] }])).toEqual([rules[0]])
  })
  it('prefills only unambiguous, positive values, keeping explicit inputs', () => {
    const resolved = [['a'], ['ref'], ['closed'], ['2026-12-21']]
    expect(inheritConditions(fields, [{ propertyId: 'flag', value: 'false' }], rules, false, resolved, [])).toEqual([
      { propertyId: 'flag', value: { boolean: false } },
      { propertyId: 'person', value: { member: 'a' } },
      { propertyId: 'range', value: { databaseId: 'periods', dataIds: ['ref'] } },
      { propertyId: 'date', value: { date: '2026-12-21' } },
    ])
    const lane = [{ propertyId: 'person', value: { member: 'b' } }]
    expect(inheritConditions(fields, [], rules, true, resolved, lane)).toEqual(lane)
    expect(inheritConditions(fields, [], rules, false, [['a'], ['p', 'q'], [], []], lane)).toEqual(lane)
    expect(inheritConditions(fields, [{ propertyId: 'state', value: 'open' }], [
      { propertyId: 'state', op: 'is', values: ['closed'] },
    ], false, undefined, [])).toEqual([])
  })
})
