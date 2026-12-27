import { describe, expect, it } from 'vitest'
import {
  canReuseRecords,
  changedRecordIds,
  FULL_SYNC_INTERVAL_MS,
  hasComputedProperty,
  recordSchemaSignature,
} from './recordDelta'

describe('recordDelta', () => {
  it('names only new and updated records', () => {
    const local = new Map([
      ['same', { updatedAt: '1' }],
      ['old', { updatedAt: '1' }],
      ['deleted', { updatedAt: '1' }],
    ])
    expect(changedRecordIds(
      [{ id: 'same', updatedAt: '1' }, { id: 'old', updatedAt: '2' }, { id: 'new', updatedAt: '1' }],
      local,
    )).toEqual(['old', 'new'])
  })

  it('lists in full after a schema change or once a day', () => {
    const schema = recordSchemaSignature('repo', [{ id: 'p' }])
    const state = { schema, fullAt: 1000 }
    expect(canReuseRecords(state, schema, 2000)).toBe(true)
    expect(canReuseRecords(state, recordSchemaSignature('repo', []), 2000)).toBe(false)
    expect(canReuseRecords(state, schema, 1000 + FULL_SYNC_INTERVAL_MS)).toBe(false)
    expect(canReuseRecords(undefined, schema, 2000)).toBe(false)
  })

  it('treats formulas and rollups as computed', () => {
    expect(hasComputedProperty([{ typ: 'STRING' }])).toBe(false)
    expect(hasComputedProperty([{ typ: 'ROLLUP' }])).toBe(true)
    expect(hasComputedProperty([{ typ: 'Formula' }])).toBe(true)
  })
})
