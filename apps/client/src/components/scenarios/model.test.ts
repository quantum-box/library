import { describe, expect, it } from 'vitest'
import { t } from '../../i18n'
import type { Snapshot } from '../../lib/scenariosApi'
import { amount, asDraft, changedLines, hiring, isHiring, relatedMetrics, toPolicy, variableValues } from './model'

function snapshot(): Snapshot {
  const { policy, values } = toPolicy(hiring(t))
  return {
    policy,
    inputs: values,
    records: [],
    result: { passed: false, errors: {}, findings: [], values, dependencies: {} },
  }
}

describe('scenario definitions and exact values', () => {
  it('can edit a saved formula without changing its expression tree', () => {
    const saved = snapshot()
    expect(isHiring(saved.policy)).toBe(true)
    const next = toPolicy(asDraft(saved))
    expect(next.policy).toEqual(saved.policy)
    expect(next.values).toEqual(saved.inputs)
    expect(next.policy.formulas[1].expression).toMatchObject({
      op: 'multiply',
      right: { op: 'property', id: 'salary' },
    })
  })

  it('does not round large values or fractional differences in the table', () => {
    expect(amount('en', '9999999999999999.999999999999', 'JPY')).toBe('9,999,999,999,999,999.999999999999 JPY')
    expect(amount('ja', '-0.000000000001')).toBe('-0.000000000001')
    expect(amount('en', null)).toBe('—')
  })

  it('never submits a client-supplied number for a source', () => {
    const draft = hiring(t)
    const salary = draft.inputs[3]
    salary.kind = 'source'
    salary.source = { dataId: 'd', propertyId: 'rate' }
    const { values, policy } = toPolicy(draft)
    expect(values).toEqual({ apr: '0', jun: '0', oct: '0' })
    expect(policy.inputs[3]).not.toHaveProperty('value')
    expect(policy.inputs[3].source).toEqual(salary.source)
    draft.inputs[1].key = 'apr'
    expect(() => toPolicy(draft)).toThrow()
    draft.inputs[1].key = 'constructor'
    expect(() => toPolicy(draft)).toThrow()
  })

  it('copies only variables that are still variables with the same unit', () => {
    const old = snapshot()
    old.inputs = { apr: '8', jun: '10', oct: '4', salary: '1' }
    const current = snapshot()
    current.policy.inputs[1].kind = 'constant'
    current.policy.inputs[2].unit = 'teams'
    current.inputs.oct = '2'
    expect(variableValues(current, old)).toEqual({ apr: '8', oct: '2' })
    expect(current.inputs.apr).toBe('0')
  })

  it('traverses shared sources and impacts transitively in both directions', () => {
    const result = snapshot().result
    result.dependencies = {
      months: ['apr', 'jun'],
      cost: ['months', 'salary'],
      total: ['cost', 'apr'],
      staff: ['apr', 'jun'],
    }
    expect(relatedMetrics(result, 'cost')).toEqual({
      sources: new Set(['months', 'apr', 'jun', 'salary']),
      affected: new Set(['total']),
    })
    expect(relatedMetrics(result, 'apr').affected).toEqual(new Set(['months', 'cost', 'total', 'staff']))
    expect(relatedMetrics(result, 'salary').affected.has('staff')).toBe(false)
  })

  it('compares text inside a record without restating the common lines', () => {
    expect(changedLines('第一条\n旧\n第三条', '第一条\n新\n第三条')).toEqual({ removed: '旧', added: '新' })
    expect(changedLines('only', 'only\nlast')).toEqual({ removed: '', added: 'last' })
    expect(changedLines('one\ntwo', 'two')).toEqual({ removed: 'one', added: '' })
    expect(changedLines('one', 'one')).toEqual({ removed: '', added: '' })
  })
})
