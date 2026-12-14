import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { t } from '../../i18n'
import {
  ScenarioError,
  type Evidence,
  type Scenario,
  type ScenarioQuery,
  type Summary,
} from '../../lib/scenariosApi'
import { RepositoryScenarios } from './RepositoryScenarios'
import { PinnedRecords } from './SnapshotView'
import { hiring, toPolicy } from './model'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  simulate: vi.fn(),
  propose: vi.fn(),
  review: vi.fn(),
}))
vi.mock('../../lib/scenariosApi', async () => ({
  ...(await vi.importActual('../../lib/scenariosApi')),
  scenarioApi: () => api,
}))
vi.mock('../RepositoryTabs', () => ({ RepositoryTabs: () => null }))
vi.mock('../DataLink', () => ({
  DataLink: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}))
vi.mock('../../lib/recordsApi', () => ({
  fetchLibraryRepoTableData: vi.fn(),
  fetchLibraryDataName: async () => 'Rate schedule',
}))

function example(fields: Partial<Summary> = {}): Scenario {
  const { policy, values } = toPolicy(hiring(t))
  const passed = fields.passed ?? false
  const inputs = { ...values, apr: passed ? '8' : '12', oct: passed ? '4' : '0' }
  const cost = passed ? '60000000' : '72000000'
  return {
    summary: {
      sequenceId: 2,
      id: 'draft',
      kind: 'plan',
      model: 'hiring',
      base: 1,
      version: null,
      title: 'Draft for April',
      createdBy: 'proposer',
      createdAt: '2026-12-13T01:00:00Z',
      reason: 'Hiring round',
      effectiveOn: '2027-04-01',
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
      passed,
      ...fields,
    },
    snapshot: {
      policy,
      inputs,
      records: [],
      result: {
        values: { ...inputs, cost, hired: '12' },
        errors: {},
        dependencies: { cost: ['apr', 'salary'], hired: ['apr'] },
        findings: [
          { passed, actual: cost },
          { passed: true, actual: '12' },
        ],
        passed,
      },
    },
  }
}
const parent = example({
  id: 'policy',
  base: 0,
  version: 1,
  kind: 'policy',
  title: 'Budget approved',
  reviewedAt: '2026-12-13T00:00:00Z',
})
const newer = example({
  id: 'new',
  version: 2,
  passed: true,
  title: 'New plan',
  reviewedAt: '2026-12-13T12:00:00Z',
})
const select = vi.fn()

function mount(item = example(), head: Scenario | undefined = parent) {
  const rows = [item, parent, newer]
  api.list.mockImplementation(async (query: ScenarioQuery) => ({
    items: query.latest
      ? head
        ? [head.summary]
        : []
      : query.version || query.asOf
        ? [parent.summary]
        : [item.summary, parent.summary],
    next: null,
  }))
  api.get.mockImplementation(async (id: string) => rows.find((row) => row.summary.id === id))
  api.simulate.mockResolvedValue(item.snapshot.result)
  return render(<RepositoryScenarios organization="org" repository="plans" select={select} />)
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('repository scenario review', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  })

  it('allows rejection but never approval for a failing plan', async () => {
    mount()
    await screen.findByLabelText('Decision rationale')
    fill('Decision rationale', '  Over budget  ')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    api.review.mockResolvedValue(example({ reviewedAt: '2026-12-13T02:00:00Z' }))
    click('Reject')
    await waitFor(() => expect(api.review).toHaveBeenCalledWith('draft', false, 'Over budget'))
  })

  it('follows references in both directions and shows earlier cell values as inert text', async () => {
    const rate: Evidence = {
      id: 'rate',
      databaseId: 'db',
      title: 'Rates',
      recordVersion: '2',
      markdown: 'Title\nNew rate',
      relations: [],
      numbers: { cost: '100' },
      labels: { cost: 'Amount' },
      fields: [{ id: 'notes', name: 'Comment', value: { Html: '<button>Run</button>' } }],
    }
    const policy: Evidence = {
      ...rate,
      id: 'policy',
      title: 'Travel policy',
      numbers: {},
      fields: [],
      relations: [{ property: 'Cost table', databaseId: 'db', targets: ['rate'] }],
    }
    const old = {
      ...rate,
      recordVersion: '1',
      markdown: 'Title\nOld rate',
      numbers: { cost: '30' },
      fields: [{ id: 'notes', name: 'Comment', value: { Markdown: 'Original' } }],
    }
    render(<PinnedRecords records={[policy, rate]} databaseId="org/repo" before={[old]} />)
    expect(screen.getByRole('link', { name: 'Rates' })).toHaveAttribute('href', '#source-rate')
    expect(screen.getByRole('link', { name: 'Travel policy' })).toHaveAttribute('href', '#source-policy')
    expect(screen.getByText('Old rate')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Properties'))
    expect(await screen.findByText(/Original/)).toBeInTheDocument()
    expect(screen.getByText(/<button>Run<\/button>/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull()
  })

  it('requires a rationale and sends no editable payload on approval', async () => {
    mount(example({ passed: true }))
    const approve = await screen.findByRole('button', { name: 'Approve' })
    expect(approve).toBeDisabled()
    fill('Decision rationale', '   ')
    expect(approve).toBeDisabled()
    fill('Decision rationale', 'Checked the budget')
    api.review.mockResolvedValue(newer)
    fireEvent.click(approve)
    await waitFor(() => expect(api.review).toHaveBeenCalledWith('draft', true, 'Checked the budget'))
    expect(select).toHaveBeenCalledWith('new')
  })

  it('distinguishes an unapproved starting simulation from the rules to be approved', async () => {
    mount(example({ kind: 'policy' }))
    await screen.findByLabelText('Decision rationale')
    fill('Decision rationale', 'Reviewing the thresholds')
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Approve rules' })).toBeEnabled()
    expect(screen.getAllByText(/Approving rules saves/)).toHaveLength(1)
  })

  it('blocks stale approval and evaluates the old inputs against the new base', async () => {
    mount(example({ passed: true }), newer)
    await screen.findByLabelText('Decision rationale')
    fill('Decision rationale', 'Compare')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    click(/Try with the latest rules/)
    await screen.findByText(/Only variables with matching keys/)
    expect(api.simulate).toHaveBeenCalledWith(
      'hiring',
      2,
      { apr: '8', jun: '0', oct: '4' },
      expect.any(AbortSignal),
    )
    expect(screen.getByLabelText('April hires · people')).toHaveValue('8')
    expect(api.propose).not.toHaveBeenCalled()
  })

  it('keeps the effective date separate from the review cutoff', async () => {
    mount()
    fireEvent.click(await screen.findByText(/Find revision ·/))
    fill('Effective on', '2027-04-12')
    fill('Known by', '2026-12-14T10:35')
    click('Find revision')
    await waitFor(() => expect(select).toHaveBeenCalledWith('policy'))
    expect(api.list).toHaveBeenCalledWith({
      model: 'hiring',
      asOf: '2027-04-12',
      knownAt: new Date('2026-12-14T10:35').toISOString(),
    })
  })

  it('clears private summaries and details on loss of access', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Draft for April' })
    api.list.mockRejectedValue(new ScenarioError(403, 'Denied'))
    api.get.mockClear()
    click('Refresh')
    await screen.findByRole('alert')
    expect(screen.queryByText('Draft for April')).toBeNull()
    expect(screen.queryByText('Hiring round')).toBeNull()
    expect(screen.getByRole('button', { name: 'New model' })).toBeDisabled()
    expect(api.get).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: /Try without saving/ })).toHaveAttribute('href', '/scenarios')
  })

  it('reloads the selected revision after a successful refresh', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Draft for April' })
    api.get.mockResolvedValueOnce(example({ title: 'Revised dates' }))
    click('Refresh')
    await screen.findByRole('heading', { name: 'Revised dates' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('looks up the current record and includes it in the first collection', async () => {
    api.list.mockResolvedValue({ items: [], next: null })
    const clear = vi.fn()
    render(
      <RepositoryScenarios
        organization="org"
        repository="plans"
        select={select}
        dataId="schedule"
        clearRecord={clear}
      />,
    )
    await screen.findByText('Rate schedule')
    expect(screen.queryByText(/Try without saving/)).toBeNull()
    expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ dataId: 'schedule' }), expect.any(AbortSignal))
    click('All history')
    expect(clear).toHaveBeenCalledOnce()
    click(/Record collection/)
    expect(screen.getByRole('button', { name: 'Rate schedule' })).toBeDisabled()
    fill('Name', 'Rates for April')
    fill('Reason', 'Retain the approved rate')
    api.propose.mockResolvedValue(parent)
    click('Submit for review')
    await waitFor(() =>
      expect(api.propose).toHaveBeenCalledWith(
        expect.objectContaining({
          base: 0,
          values: {},
          policy: expect.objectContaining({ recordIds: ['schedule'] }),
        }),
      ),
    )
  })

  it('lets people test the four hiring choices before saving any rules or plans', async () => {
    api.list.mockResolvedValue({ items: [], next: null })
    render(<RepositoryScenarios organization="org" repository="plans" select={select} />)
    await screen.findByRole('heading', { name: /When can we hire 12 people/ })
    expect(screen.getByRole('status')).toHaveTextContent(/exceeds the budget by ¥12M/)
    click(/10 in April/)
    expect(screen.getByRole('status')).toHaveTextContent(/short by 2 hires/)
    click(/12 in June/)
    expect(screen.getByRole('status')).toHaveTextContent(/saves ¥12M/)
    expect(screen.getAllByRole('button', { name: /All checks passed/ })).toHaveLength(2)
    fireEvent.click(screen.getByRole('checkbox', { name: 'At least 8 in April' }))
    expect(screen.getByRole('status')).toHaveTextContent(/June hires cannot cover April/)
    expect(screen.getAllByRole('button', { name: /All checks passed/ })).toHaveLength(1)
    click(/8 in April, 4 in October/)
    expect(screen.getByRole('status')).toHaveTextContent(/saves ¥12M/)
    click('Start with this plan')
    expect(screen.getByRole('checkbox', { name: 'At least 8 in April' })).toBeChecked()
    expect(screen.getByText(/April hires 8 people/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Submit for review' })).toBeDisabled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0])
    expect(screen.getByRole('button', { name: /8 in April, 4 in October/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('checkbox', { name: 'At least 8 in April' })).toBeChecked()
    click('Start with this plan')
    expect(api.simulate).not.toHaveBeenCalled()
    expect(api.propose).not.toHaveBeenCalled()
    expect(api.review).not.toHaveBeenCalled()

    api.propose.mockResolvedValue(parent)
    fill('Reason', 'Meet the budget and cover the April opening')
    click('Submit for review')
    await waitFor(() => expect(api.propose).toHaveBeenCalledOnce())
    expect(api.propose.mock.calls[0][0]).toMatchObject({
      base: 0,
      values: { apr: '8', jun: '0', oct: '4', salary: '500000' },
      policy: {
        constraints: expect.arrayContaining([expect.objectContaining({ metric: 'apr', limit: '8' })]),
      },
    })
    expect(api.review).not.toHaveBeenCalled()
  })

  it('keeps examples out of an existing revision and uses the server for real comparisons', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Draft for April' })
    expect(screen.queryByText(/Try without saving/)).toBeNull()
    click('New model')
    expect(screen.getByRole('heading', { name: /When can we hire/ })).toBeVisible()
    click('Cancel')
    click(t('scenario.branch'))
    await screen.findByText(/Change the numbers to compare/)
    expect(api.simulate).toHaveBeenCalledWith(
      'hiring',
      1,
      { apr: '0', jun: '12', oct: '0' },
      expect.any(AbortSignal),
    )
    click(/12 in June/)
    expect(screen.getByLabelText('June hires · people')).toHaveValue('12')
    expect(screen.getByRole('button', { name: /12 in June/ })).toHaveAttribute('aria-pressed', 'true')
    expect(api.propose).not.toHaveBeenCalled()
  })

  it('opens an editable hiring template and includes the optional April minimum', async () => {
    api.list.mockResolvedValue({ items: [], next: null })
    render(<RepositoryScenarios organization="org" repository="plans" select={select} />)
    fireEvent.click(await screen.findByRole('button', { name: /Hiring plan/ }))
    expect(screen.getByRole('button', { name: 'Detailed settings' })).toHaveAttribute('aria-expanded', 'false')
    fill('Model key', 'hiring')
    fill('Annual budget ≤ JPY', '65000000')
    fireEvent.click(screen.getByRole('checkbox', { name: 'At least 8 in April' }))
    fill('Reason', 'Initial budget')
    api.propose.mockResolvedValue(parent)
    click('Submit for review')
    await waitFor(() => expect(api.propose).toHaveBeenCalledOnce())
    const proposal = api.propose.mock.calls[0][0]
    expect(proposal).toMatchObject({
      base: 0,
      model: 'hiring',
      reason: 'Initial budget',
      values: { salary: '500000' },
    })
    expect(proposal.policy.constraints).toEqual([
      expect.objectContaining({ metric: 'cost', limit: '65000000' }),
      expect.objectContaining({ metric: 'hired', limit: '12' }),
      expect.objectContaining({ metric: 'apr', limit: '8' }),
    ])
  })
})
