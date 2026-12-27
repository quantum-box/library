import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseRecord, Status } from '../data/mock'
import type { SharedViewCanvas } from '../lib/databaseViews/types'
import { WorkflowView } from './WorkflowView'

interface TestNode {
  id: string
  position: { x: number; y: number }
  data: { recordId: string; title: string }
}

interface TestEdge {
  id: string
  source: string
  target: string
  selected?: boolean
}

interface CapturedFlowProps {
  nodes: TestNode[]
  edges: TestEdge[]
  children?: ReactNode
  onConnect?: (connection: { source: string; target: string; sourceHandle: null; targetHandle: null }) => void
  onNodeClick?: (event: React.MouseEvent, node: TestNode) => void
  onEdgeClick?: (event: React.MouseEvent, edge: TestEdge) => void
  onSelectionChange?: (selection: { nodes: TestNode[]; edges: TestEdge[] }) => void
}

const workflowMocks = vi.hoisted(() => ({
  flowProps: null as CapturedFlowProps | null,
  canvas: null as null | {
    databaseId: string
    selectedTemplateId: 'business-flow'
    nodes: Array<{
      id: string
      recordId: string
      templateId: 'business-flow'
      position: { x: number; y: number }
    }>
    edges: TestEdge[]
    updatedAt: string
  },
  saveWorkflowCanvas: vi.fn(),
  saveSyncedWorkflowCanvas: vi.fn(),
}))

vi.mock('@xyflow/react', () => ({
  Background: () => null,
  BackgroundVariant: { Dots: 'dots' },
  Controls: () => null,
  Handle: () => null,
  MiniMap: () => null,
  Position: { Left: 'left', Right: 'right' },
  ReactFlow: (props: CapturedFlowProps) => {
    workflowMocks.flowProps = props
    return (
      <div data-testid="mock-react-flow">
        {props.nodes.map((node) => (
          <button
            type="button"
            key={node.id}
            data-testid={`mock-workflow-node-${node.id}`}
            onClick={(event) => props.onNodeClick?.(event, node)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                props.onSelectionChange?.({ nodes: [node], edges: [] })
              }
            }}
          >
            {node.data.title}
          </button>
        ))}
        {props.edges.map((edge) => (
          <button
            type="button"
            key={edge.id}
            data-testid={`mock-workflow-edge-${edge.id}`}
            onClick={(event) => props.onEdgeClick?.(event, edge)}
          >
            Connection
          </button>
        ))}
        {props.children}
      </div>
    )
  },
  addEdge: (connection: TestEdge, edges: TestEdge[]) => [...edges, connection],
  applyEdgeChanges: (
    changes: Array<{ type: string; id?: string }>,
    edges: TestEdge[]
  ) =>
    edges.filter(
      (edge) => !changes.some((change) => change.type === 'remove' && change.id === edge.id)
    ),
  applyNodeChanges: (_changes: unknown, nodes: TestNode[]) => nodes,
}))

vi.mock('../lib/workflows/workflowDb', () => ({
  getWorkflowCanvas: vi.fn(async () => workflowMocks.canvas),
  saveWorkflowCanvas: workflowMocks.saveWorkflowCanvas.mockResolvedValue(undefined),
}))

vi.mock('../lib/workflows/workflowSync', () => ({
  getSyncedWorkflowCanvas: () => workflowMocks.canvas,
  saveSyncedWorkflowCanvas: workflowMocks.saveSyncedWorkflowCanvas,
  subscribeWorkflowCanvases: () => () => undefined,
}))

vi.mock('../lib/yjs/yjsProvider', () => ({
  idbSynced: Promise.resolve(),
  initialSyncReady: Promise.resolve(),
}))

vi.mock('./DetailPanel', () => ({
  DetailPanel: ({ record }: { record: DatabaseRecord }) => (
    <div data-testid="workflow-detail-panel">{record.title}</div>
  ),
}))

function record(id: string, title: string, status: Status = 'todo'): DatabaseRecord {
  return {
    id,
    identifier: `DATA-${id}`,
    title,
    status,
    priority: 'none',
    assignee: null,
    labels: [],
    project: 'Test',
    createdAt: '2026-05-15T00:00:00.000Z',
    updatedAt: '2026-05-15T00:00:00.000Z',
    description: '',
  }
}

describe('WorkflowView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    workflowMocks.flowProps = null
    workflowMocks.canvas = null
    workflowMocks.saveWorkflowCanvas.mockResolvedValue(undefined)
  })

  it('shows every database item, including cancelled data, in the mobile-capable panel', async () => {
    const records = Array.from({ length: 41 }, (_, index) =>
      record(String(index), `Item ${index}`, index === 40 ? 'cancelled' : 'todo')
    )

    render(<WorkflowView databaseId="database-all" records={records} />)

    expect(screen.getAllByTestId('workflow-database-item')).toHaveLength(41)
    expect(screen.getByText('Item 40')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-elements-panel')).not.toHaveClass('hidden')
    await waitFor(() => expect(workflowMocks.flowProps).not.toBeNull())
  })

  it('paginates more than 100 matching records without exceeding the DOM bound', async () => {
    const records = Array.from({ length: 160 }, (_, index) =>
      record(String(index), 'Shared result')
    )

    render(<WorkflowView databaseId="database-large" records={records} />)

    expect(screen.getAllByTestId('workflow-database-item')).toHaveLength(100)
    expect(screen.getByTestId('workflow-item-count')).toHaveTextContent(
      'Showing 1-100 of 160 matching items',
    )
    expect(screen.queryByText('DATA-159')).not.toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Library data' }), {
      target: { value: 'Shared result' },
    })

    expect(screen.getAllByTestId('workflow-database-item')).toHaveLength(100)
    fireEvent.click(screen.getByRole('button', { name: 'Next Library data page' }))

    expect(screen.getAllByTestId('workflow-database-item')).toHaveLength(60)
    expect(screen.getByText('DATA-159')).toBeInTheDocument()
    expect(screen.queryByText('DATA-0')).not.toBeInTheDocument()
    expect(screen.getByTestId('workflow-item-count')).toHaveTextContent(
      'Showing 101-160 of 160 matching items',
    )

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Library data' }), {
      target: { value: 'DATA-0' },
    })
    expect(screen.getAllByTestId('workflow-database-item')).toHaveLength(1)
    expect(screen.getByText('DATA-0')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Next Library data page' })).not.toBeInTheDocument()
  })

  it('opens details from single click and keyboard selection without an empty panel', async () => {
    const first = record('one', 'First node')
    workflowMocks.canvas = {
      databaseId: 'database-one',
      selectedTemplateId: 'business-flow',
      nodes: [
        {
          id: 'node-one',
          recordId: first.id,
          templateId: 'business-flow',
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
      updatedAt: '2026-05-15T00:00:00.000Z',
    }

    render(<WorkflowView databaseId="database-one" records={[first]} />)

    expect(screen.queryByTestId('workflow-detail-panel')).not.toBeInTheDocument()
    const node = await screen.findByTestId('mock-workflow-node-node-one')
    fireEvent.click(node)
    expect(screen.getByTestId('workflow-detail-panel')).toHaveTextContent('First node')

    fireEvent.keyDown(node, { key: 'Enter' })
    expect(screen.getByTestId('workflow-detail-panel')).toHaveTextContent('First node')
  })

  it('keeps selected details open when records hydrate for the same database', async () => {
    const first = record('one', 'Snapshot title')
    workflowMocks.canvas = {
      databaseId: 'database-one',
      selectedTemplateId: 'business-flow',
      nodes: [
        {
          id: 'node-one',
          recordId: first.id,
          templateId: 'business-flow',
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
      updatedAt: '2026-05-15T00:00:00.000Z',
    }

    const { rerender } = render(
      <WorkflowView databaseId="database-one" records={[first]} />
    )

    fireEvent.click(await screen.findByTestId('mock-workflow-node-node-one'))
    expect(screen.getByTestId('workflow-detail-panel')).toHaveTextContent('Snapshot title')

    rerender(
      <WorkflowView
        databaseId="database-one"
        records={[{ ...first, title: 'Hydrated title' }]}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('workflow-detail-panel')).toHaveTextContent('Hydrated title')
    })
  })

  it('provides a visible delete affordance for a selected connection', async () => {
    const first = record('one', 'First node')
    const second = record('two', 'Second node')
    workflowMocks.canvas = {
      databaseId: 'database-edge',
      selectedTemplateId: 'business-flow',
      nodes: [
        {
          id: 'node-one',
          recordId: first.id,
          templateId: 'business-flow',
          position: { x: 0, y: 0 },
        },
        {
          id: 'node-two',
          recordId: second.id,
          templateId: 'business-flow',
          position: { x: 300, y: 0 },
        },
      ],
      edges: [{ id: 'edge-one-two', source: 'node-one', target: 'node-two' }],
      updatedAt: '2026-05-15T00:00:00.000Z',
    }

    render(<WorkflowView databaseId="database-edge" records={[first, second]} />)

    fireEvent.click(await screen.findByTestId('mock-workflow-edge-edge-one-two'))
    fireEvent.click(screen.getByTestId('workflow-delete-edge'))

    await waitFor(() => {
      expect(screen.queryByTestId('mock-workflow-edge-edge-one-two')).not.toBeInTheDocument()
    })
  })
  it('persists connection labels and graph display settings', async () => {
    const first = record('one', 'First')
    const second = record('two', 'Second')
    workflowMocks.canvas = {
      databaseId: 'graph', selectedTemplateId: 'business-flow',
      nodes: [first, second].map((item) => ({ id: `node-${item.id}`, recordId: item.id, templateId: 'business-flow', position: { x: 0, y: 0 } })),
      edges: [{ id: 'edge', source: 'node-one', target: 'node-two' }], updatedAt: '',
    }
    render(<WorkflowView databaseId="graph" records={[first, second]}
      properties={[{ id: 'target', name: 'Target', typ: 'Integer' }]} />)
    fireEvent.click(await screen.findByTestId('mock-workflow-edge-edge'))
    fireEvent.change(screen.getByLabelText('Connection label'), { target: { value: '×' } })
    fireEvent.click(screen.getByTestId('workflow-display-settings'))
    fireEvent.click(screen.getByLabelText('Target'))
    await waitFor(() => expect(workflowMocks.saveSyncedWorkflowCanvas).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({ visiblePropertyIds: ['target'] }),
      edges: [expect.objectContaining({ label: '×' })],
    })))
  })

  it('routes relation removal through the repository and reports failure without removing the line', async () => {
    const first = record('one', 'First')
    const second = record('two', 'Second')
    workflowMocks.canvas = {
      databaseId: 'graph', selectedTemplateId: 'business-flow',
      nodes: [first, second].map((item) => ({ id: `node-${item.id}`, recordId: item.id, templateId: 'business-flow', position: { x: 0, y: 0 } })),
      edges: [], updatedAt: '',
    }
    const update = vi.fn().mockRejectedValue(new Error('denied'))
    render(<WorkflowView databaseId="graph" records={[first, second]} repositoryId="repo"
      properties={[{ id: 'parent', name: 'Children', typ: 'Relation', meta: { databaseId: 'repo' } }]}
      items={[{ id: 'one', name: 'First', propertyData: [{ propertyId: 'parent', value: { dataIds: ['two'] } }] }]}
      onChangeRelation={update} />)
    await screen.findByTestId('mock-workflow-node-node-one')
    fireEvent.click(screen.getByTestId('workflow-display-settings'))
    fireEvent.change(screen.getByLabelText('Connections'), { target: { value: 'parent' } })
    const edge = await screen.findByTestId('mock-workflow-edge-relation:parent:node-one:node-two')
    fireEvent.click(edge)
    fireEvent.click(screen.getByTestId('workflow-delete-edge'))
    await waitFor(() => expect(update).toHaveBeenCalledWith('parent', 'one', 'two', true))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save')
    expect(edge).toBeInTheDocument()
  })

  it('draws a Parent page relation from the parent to the child', async () => {
    const parent = record('one', 'Parent page')
    const child = record('two', 'Child page')
    workflowMocks.canvas = {
      databaseId: 'tree', selectedTemplateId: 'business-flow',
      nodes: [parent, child].map((item) => ({ id: `node-${item.id}`, recordId: item.id, templateId: 'business-flow', position: { x: 0, y: 0 } })),
      edges: [], updatedAt: '',
    }
    render(<WorkflowView databaseId="tree" records={[parent, child]} repositoryId="repo"
      properties={[{ id: 'parent', name: 'Parent page', typ: 'Parent', meta: { databaseId: 'repo' } }]}
      items={[{ id: child.id, name: child.title, propertyData: [{ propertyId: 'parent', value: { dataIds: [parent.id] } }] }]} />)
    await screen.findByTestId('mock-workflow-node-node-one')
    fireEvent.click(screen.getByTestId('workflow-template-tree'))
    expect(await screen.findByTestId('mock-workflow-edge-relation:parent:node-one:node-two')).toBeInTheDocument()
  })

  it('removes a node only from the view', async () => {
    const first = record('one', 'First')
    workflowMocks.canvas = {
      databaseId: 'graph', selectedTemplateId: 'business-flow',
      nodes: [{ id: 'node-one', recordId: 'one', templateId: 'business-flow', position: { x: 0, y: 0 } }],
      edges: [], updatedAt: '',
    }
    const remove = vi.fn()
    render(<WorkflowView databaseId="graph" records={[first]} onDeleteRecord={remove} />)
    const node = await screen.findByTestId('mock-workflow-node-node-one')
    expect(screen.queryByText('Remove from view')).not.toBeInTheDocument()
    fireEvent.click(node)
    fireEvent.click(screen.getByText('Remove from view'))
    expect(screen.queryByText('Remove from view')).not.toBeInTheDocument()
    expect(screen.queryByTestId('mock-workflow-node-node-one')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('workflow-database-item')).toHaveLength(1)
    expect(remove).not.toHaveBeenCalled()
  })

  it('adds every matching record that is not on the canvas yet, with its relation edges', async () => {
    const first = record('one', 'First decision')
    const second = record('two', 'Second decision')
    const third = record('three', 'Unrelated note')
    workflowMocks.canvas = {
      databaseId: 'bulk', selectedTemplateId: 'business-flow',
      nodes: [{ id: 'node-one', recordId: 'one', templateId: 'business-flow', position: { x: 0, y: 0 } }],
      edges: [], updatedAt: '',
    }
    render(<WorkflowView databaseId="bulk" records={[first, second, third]} repositoryId="repo"
      properties={[{ id: 'related', name: 'Related', typ: 'Relation', meta: { databaseId: 'repo' } }]}
      items={[{ id: second.id, name: second.title, propertyData: [{ propertyId: 'related', value: { dataIds: [first.id] } }] }]} />)
    await screen.findByTestId('mock-workflow-node-node-one')
    fireEvent.click(screen.getByTestId('workflow-display-settings'))
    fireEvent.change(screen.getByRole('combobox', { name: 'Connections' }), { target: { value: 'related' } })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Library data' }), { target: { value: 'decision' } })

    const addAll = screen.getByTestId('workflow-add-all-records')
    expect(addAll).toHaveTextContent('Add all matching data (1)')
    fireEvent.click(addAll)

    await waitFor(() => expect(workflowMocks.flowProps?.nodes.map((node) => node.data.recordId)).toEqual(['one', 'two']))
    expect(workflowMocks.flowProps?.edges.some((edge) => edge.id.startsWith('relation:related:'))).toBe(true)
    expect(screen.getByTestId('workflow-add-all-records')).toBeDisabled()
  })


  it('jumps to a record already on the canvas instead of placing it twice', async () => {
    workflowMocks.canvas = {
      databaseId: 'graph', selectedTemplateId: 'business-flow',
      nodes: [{ id: 'node-one', recordId: 'one', templateId: 'business-flow', position: { x: 0, y: 0 } }],
      edges: [], updatedAt: '',
    }
    render(<WorkflowView databaseId="graph" records={[record('one', 'First'), record('two', 'Second')]} />)
    await screen.findByTestId('mock-workflow-node-node-one')
    fireEvent.click(screen.getByRole('button', { name: 'Show on canvas: First' }))
    expect(workflowMocks.flowProps?.nodes).toHaveLength(1)
    expect(screen.getByText('Remove from view')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add: Second' }))
    expect(workflowMocks.flowProps?.nodes).toHaveLength(2)
  })

  it('shares only the arranged positions when adding a batch with relations', () => {
    const records = [record('one', 'First'), record('two', 'Second')]
    const onChange = vi.fn<(canvas: SharedViewCanvas) => void>()
    render(<WorkflowView databaseId="shared-bulk" records={records} repositoryId="repo"
      sharedCanvas={null} onSharedCanvasChange={onChange}
      properties={[{ id: 'related', name: 'related', typ: 'Relation', meta: { databaseId: 'repo' } }]}
      items={[{ id: 'two', name: 'Second', propertyData: [{ propertyId: 'related', value: { dataIds: ['one'] } }] }]} />)
    fireEvent.click(screen.getByTestId('workflow-display-settings'))
    fireEvent.change(screen.getByLabelText('Connections'), { target: { value: 'related' } })
    onChange.mockClear()
    fireEvent.click(screen.getByTestId('workflow-add-all-records'))

    expect(onChange).toHaveBeenCalledTimes(1)
    const saved = onChange.mock.calls[0][0].nodes
    expect(saved).toHaveLength(2)
    expect(saved.map((node) => node.position)).toEqual(workflowMocks.flowProps?.nodes.map((node) => node.position))
    expect(saved[1].position.x).toBeLessThan(saved[0].position.x)
    expect(workflowMocks.saveSyncedWorkflowCanvas).not.toHaveBeenCalled()
    expect(workflowMocks.saveWorkflowCanvas).not.toHaveBeenCalled()
  })

  describe('decision maintenance', () => {
    const status = { id: 'status', name: 'status', displayName: 'Status', typ: 'Select', meta: { options: [
      { id: 'proposed', name: 'Proposed' }, { id: 'accepted', name: 'Accepted' }, { id: 'superseded', name: 'Superseded' },
    ] } }
    const supersedes = { id: 'supersedes', name: 'supersedes', displayName: 'Supersedes', typ: 'Relation', meta: { databaseId: 'repo' } }
    const related = { id: 'related', name: 'related', displayName: 'Related', typ: 'Relation', meta: { databaseId: 'repo' } }
    const decisions = [record('new', 'New decision'), record('old', 'Old decision'), record('next', 'Next decision')]
    const items = [
      { id: 'new', name: 'New decision', propertyData: [
        { propertyId: 'status', value: { optionId: 'accepted' } },
        { propertyId: 'supersedes', value: { dataIds: ['old'] } },
        { propertyId: 'related', value: { dataIds: ['next'] } },
      ] },
      { id: 'old', name: 'Old decision', propertyData: [{ propertyId: 'status', value: { optionId: 'accepted' } }] },
      { id: 'next', name: 'Next decision', propertyData: [{ propertyId: 'status', value: { optionId: 'accepted' } }] },
    ]
    beforeEach(() => {
      workflowMocks.canvas = {
        databaseId: 'adr', selectedTemplateId: 'business-flow',
        nodes: decisions.map((item) => ({ id: `node-${item.id}`, recordId: item.id, templateId: 'business-flow', position: { x: 0, y: 0 } })),
        edges: [], updatedAt: '',
      }
    })

    it('colors nodes by state, overlays other relations and hides replaced states on request', async () => {
      render(<WorkflowView databaseId="adr" records={decisions} repositoryId="repo" properties={[status, supersedes, related]} items={items} />)
      await screen.findByTestId('mock-workflow-node-node-new')
      fireEvent.click(screen.getByTestId('workflow-display-settings'))
      fireEvent.change(screen.getByLabelText('Connections'), { target: { value: 'supersedes' } })
      fireEvent.click(within(screen.getByTestId('workflow-overlay-relations')).getByRole('checkbox', { name: 'Related' }))
      await waitFor(() => expect(workflowMocks.flowProps?.edges.map((edge) => edge.id)).toEqual([
        'relation:supersedes:node-new:node-old', 'overlay:related:node-new:node-next',
      ]))
      const node = () => workflowMocks.flowProps!.nodes.find((candidate) => candidate.id === 'node-old') as unknown as { hidden: boolean; data: { statusLabel: string } }
      expect(node().data.statusLabel).toBe('Accepted')
      fireEvent.click(within(screen.getByTestId('workflow-status-filter')).getByRole('button', { name: /Accepted/ }))
      await waitFor(() => expect(node().hidden).toBe(true))
    })

    it('lists inconsistencies and fixes a replaced record from the panel', async () => {
      const change = vi.fn().mockResolvedValue(undefined)
      render(<WorkflowView databaseId="adr" records={decisions} repositoryId="repo" properties={[status, supersedes, related]}
        items={items} itemsComplete onChangeOption={change} />)
      await screen.findByTestId('mock-workflow-node-node-new')
      fireEvent.click(screen.getByTestId('workflow-maintenance-toggle'))
      const group = screen.getByTestId('workflow-maintenance-replacedStatusMissing')
      expect(group).toHaveTextContent('Old decision')
      fireEvent.click(within(group).getByTestId('workflow-maintenance-fix'))
      await waitFor(() => expect(change).toHaveBeenCalledWith('old', 'status', 'superseded'))
    })

    it('offers to mark the target replaced after drawing a replaces connection', async () => {
      const relate = vi.fn().mockResolvedValue(undefined)
      const change = vi.fn().mockResolvedValue(undefined)
      render(<WorkflowView databaseId="adr" records={decisions} repositoryId="repo" properties={[status, supersedes, related]}
        items={items} onChangeRelation={relate} onChangeOption={change} />)
      await screen.findByTestId('mock-workflow-node-node-new')
      fireEvent.click(screen.getByTestId('workflow-display-settings'))
      fireEvent.change(screen.getByLabelText('Connections'), { target: { value: 'supersedes' } })
      act(() => workflowMocks.flowProps!.onConnect!({ source: 'node-next', target: 'node-new', sourceHandle: null, targetHandle: null }))
      await waitFor(() => expect(relate).toHaveBeenCalledWith('supersedes', 'next', 'new', false))
      const prompt = await screen.findByTestId('workflow-replaced-prompt')
      expect(prompt).toHaveTextContent('“New decision” is now replaced')
      fireEvent.click(within(prompt).getByText('Change to Superseded'))
      await waitFor(() => expect(change).toHaveBeenCalledWith('new', 'status', 'superseded'))
      await waitFor(() => expect(screen.queryByTestId('workflow-replaced-prompt')).not.toBeInTheDocument())
    })
  })
})
