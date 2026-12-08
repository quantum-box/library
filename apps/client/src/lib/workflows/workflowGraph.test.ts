import { describe, expect, it } from 'vitest'
import { hiddenWorkflowNodes, layoutWorkflowNodes, normalizeWorkflowSettings, wouldCreateCycle } from './workflowGraph'

const nodes = ['root', 'left', 'right', 'leaf', 'isolated'].map((id) => ({ id }))
const edges = [
  { source: 'root', target: 'left' },
  { source: 'root', target: 'right' },
  { source: 'left', target: 'leaf' },
  { source: 'right', target: 'leaf' },
]

describe('workflow graph', () => {
  it('rejects indirect cycles while allowing shared descendants', () => {
    expect(wouldCreateCycle(edges, 'leaf', 'root')).toBe(true)
    expect(wouldCreateCycle(edges, 'root', 'root')).toBe(true)
    expect(wouldCreateCycle(edges, 'left', 'right')).toBe(false)
  })
  it('lays out a DAG by longest path and keeps disconnected nodes', () => {
    const positions = layoutWorkflowNodes(nodes, edges)
    expect(positions.size).toBe(nodes.length)
    expect(positions.get('leaf')!.x).toBeGreaterThan(positions.get('left')!.x)
    expect(positions.get('left')!.x).toBe(positions.get('right')!.x)
    expect(positions.get('left')!.y).not.toBe(positions.get('right')!.y)
    expect(layoutWorkflowNodes(nodes, edges)).toEqual(positions)
  })
  it('wraps a tall layer into extra columns and keeps later layers to its right', () => {
    const roots = Array.from({ length: 100 }, (_, index) => ({ id: `root-${index}` }))
    const positions = layoutWorkflowNodes([...roots, { id: 'child' }], [{ source: 'root-0', target: 'child' }])
    const rootPositions = roots.map((root) => positions.get(root.id)!)
    const rowsPerColumn = new Set(rootPositions.map((position) => position.y)).size
    expect(rowsPerColumn).toBe(11)
    expect(new Set(rootPositions.map((position) => position.x)).size).toBe(Math.ceil(100 / 11))
    expect(positions.get('child')!.x).toBeGreaterThan(Math.max(...rootPositions.map((position) => position.x)))
  })
  it('terminates and retains every node for legacy graphs containing a cycle', () => {
    const cyclic = [...edges, { source: 'leaf', target: 'root' }]
    expect(layoutWorkflowNodes(nodes, cyclic).size).toBe(nodes.length)
    expect(hiddenWorkflowNodes(cyclic, ['root'])).toEqual(new Set(['left', 'right', 'leaf']))
  })
  it('restores a legacy canvas with defaults and filters malformed settings', () => {
    expect(normalizeWorkflowSettings()).toEqual({ visiblePropertyIds: [], collapsedNodeIds: [], relationPropertyId: '', overlayRelationPropertyIds: [], hiddenStatusOptionIds: [], maintenance: {} })
    expect(normalizeWorkflowSettings({ visiblePropertyIds: ['a', 'a'], relationPropertyId: 'parent' })).toEqual({ visiblePropertyIds: ['a'], relationPropertyId: 'parent', collapsedNodeIds: [], overlayRelationPropertyIds: [], hiddenStatusOptionIds: [], maintenance: {} })
  })
})
