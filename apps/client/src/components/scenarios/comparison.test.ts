import { describe, expect, it, vi } from 'vitest'
import { t } from '../../i18n'
import {
  ScenarioError,
  type Scenario,
  type ScenarioApi,
  type ScenarioBranch,
  type Summary,
  type Values,
} from '../../lib/scenariosApi'
import {
  asOf,
  canReplay,
  choiceAt,
  difference,
  lineage,
  project,
  repositoryComparison,
  variables,
} from './comparison'
import { evaluateHiring, hiringComparison } from './hiringComparison'
import { hiring, hiringPlans, toPolicy } from './model'

const [, , june, split] = hiringPlans
function scenario(id: string, version: number | null, plan = false, early = false): Scenario {
  const { policy, values } = toPolicy(hiring(t, { plan: version === 2 ? june : split, early }))
  return {
    summary: {
      sequenceId: version ?? 5,
      id,
      title: id,
      effectiveOn: version === 1 ? '2025-01-01' : '2025-02-01',
      base: version ? version - 1 : 1,
      model: 'hires',
      kind: plan ? 'plan' : 'policy',
      version,
      reviewedAt: '2025-01-01T00:00:00Z',
      reviewedBy: 'm',
      createdBy: 'u',
      reason: 'test',
      createdAt: '2024-12-30T00:00:00Z',
      reviewNote: 'noted',
      passed: true,
    },
    snapshot: { policy, inputs: values, records: [], result: evaluateHiring(values, early) },
  }
}

const origin = scenario('split', null, true)
const start = scenario('initial', 1)
const second = scenario('june', 2, true)
const changed = scenario('require-april', 3, false, true)
const create = (id: string, parentId: string | null, forkVersion: number): ScenarioBranch => ({
  id,
  title: id,
  parentId,
  forkVersion,
  variables: variables(start.snapshot.policy, start.snapshot.inputs),
})
const primary = create('a', null, 1)
const child = create('b', 'a', 3)
const sibling = create('c', null, 2)
const grandchild = create('d', 'b', 3)

describe('alternative histories', () => {
  it('only starts from a rejected plan or a proposal superseded by a real decision', () => {
    const pending = { ...origin.summary, reviewedAt: null }
    expect(canReplay(origin.summary, start.summary)).toBe(true)
    expect(canReplay(pending, start.summary)).toBe(false)
    expect(canReplay(pending, second.summary)).toBe(true)
    expect(canReplay(start.summary, second.summary)).toBe(false)
    expect(canReplay(second.summary, changed.summary)).toBe(false)
  })

  it('does not write a child into the earlier past or a sibling path, even at equal versions', () => {
    const path = lineage(create('root', null, 1), [primary, child, sibling, grandchild], grandchild.id)
    expect(path.map((row) => row.id)).toEqual(['root', 'a', 'b', 'd'])
    expect(choiceAt(path, 2)).toBe(primary)
    expect(choiceAt(path, 3)).toBe(grandchild)
    expect(choiceAt(path, 99)).toBe(grandchild)
  })

  it('carries matching variable keys and units, leaving current constants and incompatible values alone', () => {
    const from = variables(start.snapshot.policy, start.snapshot.inputs)
    const changes = { ...from, apr: { unit: 'kg', value: '123' }, salary: { unit: 'JPY', value: '2' } }
    expect(project(second.snapshot, changes)).toEqual({
      changed: true,
      comparable: true,
      values: { apr: '0', jun: '0', oct: '4' },
    })
    expect(project(second.snapshot, { old: from.apr }).comparable).toBe(false)
    expect(project(second.snapshot, from).changed).toBe(false)
  })

  it('subtracts exact decimals without fabricating deltas for missing calculations', () => {
    expect(difference('9999999999999999.999999999998', '9999999999999999.999999999999')).toBe(
      '0.000000000001',
    )
    expect(difference('0', '-0.012')).toBe('-0.012')
    expect(difference('-10.01', '-10.010')).toBe('0')
    expect(difference('-10.01', '4.5')).toBe('14.51')
    expect(difference(undefined, '4.5')).toBeUndefined()
    expect(difference('NaN', '1')).toBeUndefined()
  })

  it('orders model versions independently of page or proposal order and replays actual choices after rule changes', async () => {
    const controller = new AbortController()
    const signal = controller.signal
    const mixed = { ...changed.summary, model: 'different', version: 12 }
    const list = vi
      .fn()
      .mockResolvedValueOnce({ items: [mixed, origin.summary, start.summary], next: 41 })
      .mockResolvedValueOnce({ items: [changed.summary, second.summary], next: null })
    const branches = vi
      .fn()
      .mockResolvedValueOnce({ items: [primary], next: 50 })
      .mockResolvedValueOnce({ items: [child], next: null })
    const get = vi.fn(async (id: string) => [start, changed, second].find((row) => row.summary.id === id)!)
    const simulate = vi.fn(async (_model: string, base: number, v: Values) => evaluateHiring(v, base > 2))
    const api = { list, branches, get, simulate } as unknown as ScenarioApi
    const view = await repositoryComparison(api, origin, signal)
    expect(view.branches).toEqual([primary, child])
    expect(branches).toHaveBeenCalledWith(origin.summary.id, 50, signal)
    expect(list).toHaveBeenCalledWith({ model: 'hires', before: 41 }, signal)
    expect(view.moments.map((m) => m.version)).toEqual([1, 2, 3])
    expect(asOf(view.moments, '2025-01-25').version).toBe(1)
    expect(asOf(view.moments, '2025-02-01').version).toBe(3)
    expect(view.moments[2].chosen).toBe('june')
    const current = await view.load(view.moments[2], signal)
    await view.load(view.moments[1], signal)
    expect(get).toHaveBeenCalledTimes(2)
    expect(simulate).toHaveBeenCalledWith('hires', 3, june.values, signal)
    expect(current.actual?.passed).toBe(false)
    const projected = await current.simulate(project(current, view.origin.variables).values, signal)
    expect(projected.passed).toBe(true)
    expect(simulate).toHaveBeenCalledWith('hires', 3, split.values, signal)
    expect(changed.snapshot.result.passed).toBe(true)
  })

  it('rejects discontinuous history or a cursor loop instead of showing invented results', async () => {
    const signal = new AbortController().signal
    for (const page of [
      { items: [changed.summary, start.summary], next: null },
      { items: [start.summary], next: 11 },
    ] as { items: Summary[]; next: number | null }[]) {
      const api = {
        list: async () => page,
        branches: async () => ({ items: [], next: null }),
      } as unknown as ScenarioApi
      await expect(repositoryComparison(api, origin, signal)).rejects.toBeInstanceOf(ScenarioError)
    }
  })

  it('does not mistake a proposal just approved by someone else for a missed choice', async () => {
    const newlyAdopted = { ...origin.summary, version: 2 }
    const api = {
      list: async () => ({ items: [newlyAdopted, start.summary], next: null }),
      branches: async () => ({ items: [], next: null }),
    } as unknown as ScenarioApi
    await expect(repositoryComparison(api, { ...origin, summary: { ...origin.summary, reviewedAt: null } },
      new AbortController().signal)).rejects.toBeInstanceOf(ScenarioError)
  })

  it('keeps the example deterministic, including over-budget and short-staffed descendants', async () => {
    const append = vi.fn()
    const demo = hiringComparison(t, { plan: split, early: false }, false, [], append)
    const signal = new AbortController().signal
    expect((await demo.load(demo.moments[1], signal)).actual?.passed).toBe(true)
    const current = await demo.load(demo.moments[2], signal)
    expect(current.actual?.passed).toBe(false)
    const possible = await current.simulate(split.values, signal)
    expect(possible.passed).toBe(true)
    expect(possible.values.cost).toBe(current.actual?.values.cost)
    const values = { apr: '9', jun: '0', oct: '3' }
    expect((await current.simulate(values, signal)).values.cost).toBe('63000000')
    const branch = await demo.save({ parentId: null, forkVersion: 3, title: 'earlier', values })
    expect(append).toHaveBeenCalledWith(branch)
    expect(evaluateHiring({ ...values, apr: '8' }, true).values.hired).toBe('11')
    for (const apr of ['', '1.5', '-1', '1e9', '9'.repeat(17)]) {
      expect(() => evaluateHiring({ ...values, apr }, true)).toThrow(ScenarioError)
    }
  })
})
