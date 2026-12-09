import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import type { DatabaseRecord } from '../data/mock'
import type { LibraryDataItem, LibraryProperty } from '../lib/recordsApi'
import { WorkflowView } from './WorkflowView'

const properties: LibraryProperty[] = [
  { id: 'status', name: 'status', displayName: 'Status', typ: 'Select', meta: { options: [
    { id: 'proposed', name: 'Proposed' },
    { id: 'accepted', name: 'Accepted' },
    { id: 'superseded', name: 'Superseded' },
  ] } },
  { id: 'supersedes', name: 'supersedes', displayName: 'Supersedes', typ: 'Relation', meta: { databaseId: 'decisions' } },
  { id: 'related', name: 'related', displayName: 'Related', typ: 'Relation', meta: { databaseId: 'decisions' } },
]

const day = 24 * 60 * 60 * 1000
const decision = (id: string, name: string, status: string, links: Record<string, string[]> = {}, age = 3): LibraryDataItem => ({
  id, name, updatedAt: new Date(Date.now() - age * day).toISOString(),
  propertyData: [
    { propertyId: 'status', value: { optionId: status } },
    ...Object.entries(links).map(([propertyId, dataIds]) => ({ propertyId, value: { dataIds, databaseId: 'decisions' } })),
  ],
})

const initialItems = [
  decision('auth-v2', 'Split authentication from authorization', 'accepted', { supersedes: ['auth-v1'], related: ['tokens'] }),
  decision('auth-v1', 'One auth layer for every service', 'accepted'),
  decision('tokens', 'Short-lived access tokens', 'accepted', { related: ['auth-v2'] }),
  decision('queue', 'Run jobs on a managed queue', 'superseded'),
  decision('search', 'Search with a hosted index', 'proposed', {}, 90),
]

const toRecord = (item: LibraryDataItem): DatabaseRecord => ({
  id: item.id, identifier: item.id, title: item.name, description: '', status: 'todo', priority: 'none',
  assignee: null, labels: [], project: 'Decisions', createdAt: item.updatedAt!, updatedAt: item.updatedAt!,
})

function DecisionGraph() {
  const [items, setItems] = useState(initialItems)
  const patch = (id: string, propertyId: string, value: LibraryDataItem['propertyData'][number]['value']) =>
    setItems((current) => current.map((item) => item.id !== id ? item : {
      ...item, propertyData: [...item.propertyData.filter((entry) => entry.propertyId !== propertyId), { propertyId, value }],
    }))
  return <div className="h-[720px]">
    <WorkflowView
      databaseId="story-decisions" repositoryId="decisions" records={items.map(toRecord)}
      properties={properties} items={items} itemsComplete
      onChangeRelation={async (propertyId, source, target, remove) => {
        const current = items.find((item) => item.id === source)?.propertyData.find((entry) => entry.propertyId === propertyId)?.value.dataIds ?? []
        patch(source, propertyId, { dataIds: remove ? current.filter((id) => id !== target) : [...new Set([...current, target])] })
      }}
      onChangeOption={async (recordId, propertyId, optionId) => patch(recordId, propertyId, { optionId })}
    />
  </div>
}

const meta = {
  title: 'Workflow/Decision maintenance',
  component: DecisionGraph,
} satisfies Meta<typeof DecisionGraph>

export default meta

export const Default: StoryObj<typeof meta> = {}
