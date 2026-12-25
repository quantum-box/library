import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseRecord } from '../data/mock'
import { LibraryHome } from './LibraryHome'
import { RepositoryOverview } from './RepositoryOverview'

const mocks = vi.hoisted(() => ({ records: [] as DatabaseRecord[] }))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
}))
vi.mock('./DataLink', () => ({
  DataLink: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))
vi.mock('./RepositoryTabs', () => ({ RepositoryTabs: () => null }))
vi.mock('./CreateRecordModal', () => ({ CreateRecordModal: () => null }))
vi.mock('../contexts/RecordsContext', () => ({
  useDatabaseRecords: () => ({ records: mocks.records }),
}))
vi.mock('../contexts/DatabasesContext', () => ({
  useWorkspaceDatabases: () => ({
    databases: [{ id: 'team/docs', label: 'Docs', orgUsername: 'team', repoUsername: 'docs' }],
    organizations: [],
    selectedOrganizationId: null,
  }),
}))

function record(id: string, overrides: Partial<DatabaseRecord> = {}): DatabaseRecord {
  return {
    id,
    identifier: id,
    title: `Document ${id}`,
    status: 'backlog',
    priority: 'none',
    assignee: null,
    labels: [],
    project: 'Docs',
    createdAt: '2026-07-17T00:00:00.000Z',
    updatedAt: '2026-07-17T00:00:00.000Z',
    description: '',
    orgUsername: 'team',
    repoUsername: 'docs',
    ...overrides,
  }
}

const overview = () => render(<RepositoryOverview organization="team" repository="docs" />)

describe('status on the overview screens', () => {
  beforeEach(() => {
    // One read by this version, and one cached before the marker existed.
    mocks.records = [record('a', { statusKnown: false }), record('b')]
  })

  it('keeps totals and recent updates but no status for documents alone', () => {
    overview()

    expect(screen.getByText('Total').previousElementSibling).toHaveTextContent('2')
    expect(screen.getByText('Document a')).toBeInTheDocument()
    expect(screen.queryByText('Open')).not.toBeInTheDocument()
    expect(screen.queryByText('Backlog')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Backlog')).not.toBeInTheDocument()
    expect(screen.queryByText('None')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Labels' })).not.toBeInTheDocument()
  })

  it('counts only the records whose status is known', () => {
    mocks.records.push(
      record('c', { status: 'in_progress', statusKnown: true, priority: 'high', labels: ['api'] }),
      record('d', { status: 'done', statusKnown: true }),
    )
    overview()

    expect(screen.getByText('Total').previousElementSibling).toHaveTextContent('4')
    expect(screen.getByText('Open').previousElementSibling).toHaveTextContent('1')
    expect(screen.getByLabelText('In Progress')).toBeInTheDocument()
    expect(screen.queryByText('Backlog')).not.toBeInTheDocument()
    expect(screen.getByText('High')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Labels' })).toBeInTheDocument()
  })

  it('leaves documents out of open work on Home', () => {
    const { rerender } = render(<LibraryHome />)

    expect(screen.getAllByText('Document a').length).toBeGreaterThan(0)
    expect(screen.queryByRole('region', { name: 'Working set' })).not.toBeInTheDocument()
    expect(screen.queryByText('Backlog')).not.toBeInTheDocument()

    mocks.records = [...mocks.records, record('c', { status: 'todo', statusKnown: true })]
    rerender(<LibraryHome />)

    const workingSet = screen.getByRole('region', { name: 'Working set' })
    expect(workingSet).toHaveTextContent('Document c')
    expect(workingSet).not.toHaveTextContent('Document a')
  })
})
