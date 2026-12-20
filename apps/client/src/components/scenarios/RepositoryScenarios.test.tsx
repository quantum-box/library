import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  branches: vi.fn(),
  createBranch: vi.fn(),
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
  sequenceId: 1,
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

function mount(item = example(), head: Scenario | undefined = parent, history: Scenario[] = [item, parent]) {
  const rows = [item, parent, newer, ...history]
  api.list.mockImplementation(async (query: ScenarioQuery) => ({
    items: query.latest
      ? head
        ? [head.summary]
        : []
      : query.version
        ? rows.filter((row) => row.summary.version === query.version).map((row) => row.summary)
        : query.asOf
          ? [parent.summary]
          : history.map((row) => row.summary),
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

  it('clears private history once if access to a comparison is revoked during simulation', async () => {
    const declined = example({ reviewedAt: '2026-12-13T12:00:00Z', reviewedBy: 'reviewer' })
    api.list.mockImplementation(async (query: ScenarioQuery) => ({
      items: query.version || query.latest ? [parent.summary] : [declined.summary, parent.summary],
      next: null,
    }))
    api.get.mockImplementation(async (id: string) => id === 'draft' ? declined : parent)
    api.branches.mockResolvedValue({ items: [], next: null })
    api.simulate.mockRejectedValue(new ScenarioError(403, 'Denied'))
    render(<RepositoryScenarios organization="org" repository="plans" select={select}
      revision="draft" compare="draft" />)
    await screen.findByText('Only repository editors can access scenarios.')
    expect(screen.queryByText('Draft for April')).toBeNull()
    expect(screen.queryByText('Budget approved')).toBeNull()
    expect(screen.queryByRole('region', { name: 'What if we had chosen it?' })).toBeNull()
    expect(api.branches).toHaveBeenCalledTimes(1)
    expect(api.createBranch).not.toHaveBeenCalled()
    expect(api.review).not.toHaveBeenCalled()
  })

  it('keeps the adopted path and alternatives together, including versions effective on the same day', async () => {
    const draft = example()
    const other = example({ id: 'other', model: 'travel', title: 'Other model' })
    const later = example({ id: 'later', base: 2, title: 'Next generation' })
    const rejected = example({ id: 'old', title: 'Old option', passed: true, reviewedAt: '2026-12-15T01:00:00Z' })
    // Neither the parent nor the latest approved revision is in the loaded page.
    const view = mount(draft, newer, [draft, other, later, rejected])
    const track = within(await screen.findByRole('group', { name: t('scenario.origin') }))
    const first = within(track.getByRole('group', { name: /Plans from this point · v1/ }))
    const second = within(track.getByRole('group', { name: /Plans from this point · v2/ }))
    const adopted = track.getByRole('button', { name: /v2 · New plan · Adopted/ })
    expect(adopted).toHaveAttribute('aria-pressed', 'false')
    expect(track.getByRole('button', { name: /v1 · Budget approved/ })).toHaveAttribute('aria-pressed', 'true')
    expect(track.getByRole('button', { name: /v1 ·/ })).toHaveAccessibleName(/Plans from this point 3/)
    expect(adopted).toHaveAccessibleName(/Plans from this point 1/)
    expect(track.getAllByText('New plan')).toHaveLength(1)
    expect(first.getByRole('button', { name: /Draft for April/ })).toHaveAttribute('aria-pressed', 'true')
    expect(first.getByRole('button', { name: /Old option/ })).toHaveTextContent(t('scenario.rejected'))
    expect(first.getByRole('button', { name: /Old option/ })).toHaveTextContent(t('scenario.passed'))
    expect(first.queryByText('Next generation')).toBeNull()
    expect(track.queryByText('Other model')).toBeNull()
    expect(second.getByText('Next generation')).toBeVisible()
    fireEvent.click(adopted)
    expect(select).toHaveBeenCalledWith('new')
    view.rerender(<RepositoryScenarios organization="org" repository="plans" revision="new" select={select} />)
    await screen.findByRole('heading', { name: 'New plan' })
    expect(adopted).toHaveAttribute('aria-pressed', 'true')
    expect(first.getByText('Draft for April')).toBeVisible()
    expect(second.getByText('Next generation')).toBeVisible()
    click(t('scenario.branch'))
    expect(api.simulate).toHaveBeenCalledWith('hiring', 2, expect.anything(), expect.any(AbortSignal))
    expect(api.propose).not.toHaveBeenCalled()
  })

  it('retains a directly linked plan outside the loaded page when following the next generation', async () => {
    const draft = example()
    const later = example({ id: 'later', base: 2, title: 'Next generation' })
    const view = mount(draft, newer, [later, newer])
    const show = (revision: string) =>
      view.rerender(<RepositoryScenarios organization="org" repository="plans" revision={revision} select={select} />)
    show('draft')
    const track = within(await screen.findByRole('group', { name: t('scenario.origin') }))
    fireEvent.click(track.getByRole('button', { name: /Next generation/ }))
    show('later')
    await screen.findByRole('heading', { name: 'Next generation' })
    expect(track.getByText('Budget approved')).toBeVisible()
    expect(track.getByText('Draft for April')).toBeVisible()
    expect(track.getAllByText('New plan')).toHaveLength(1)
  })

  it('keeps all siblings available at their own origin', async () => {
    const draft = example()
    const plans = Array.from({ length: 5 }, (_, i) =>
      example({ id: `sibling-${i}`, sequenceId: i + 3, title: `Alternative ${i}` }),
    )
    mount(draft, parent, [draft, ...plans])
    const choices = within(await screen.findByRole('group', { name: /Plans from this point · v1/ }))
    expect(choices.getAllByRole('button')).toHaveLength(6)
    expect(choices.getByText('Alternative 4')).toBeVisible()
    expect(choices.getByText('Draft for April')).toBeVisible()
    expect(select).not.toHaveBeenCalled()
  })

  it('shows a collection on the timeline without offering a plan', async () => {
    const collection = example({ kind: 'records', id: 'collection', base: 0, version: 1 })
    mount(collection, collection, [collection])
    await screen.findByRole('group', { name: t('scenario.origin') })
    expect(screen.queryByRole('group', { name: /Plans from this point/ })).toBeNull()
    expect(screen.queryByRole('button', { name: t('scenario.branch') })).toBeNull()
  })

  it('only reports plan counts after loading the remaining history and can jump to an older point', async () => {
    const draft = example()
    const policies = [3, 4].map((version) =>
      example({
        kind: 'policy',
        id: `policy-${version}`,
        title: `Budget ${version}`,
        version,
        base: version - 1,
      }),
    )
    mount(draft, policies[1])
    api.list.mockImplementation(async (query: ScenarioQuery) => {
      if (query.latest) return { items: [policies[1].summary], next: null }
      if (query.version) return { items: [parent.summary], next: null }
      if (query.before) return { items: [policies[0].summary, newer.summary, parent.summary], next: null }
      return { items: [draft.summary], next: 5 }
    })
    const track = within(await screen.findByRole('group', { name: t('scenario.origin') }))
    expect(track.getByRole('button', { name: /v1 ·/ })).not.toHaveAccessibleName(/Plans from this point/)
    expect(document.querySelector('.decision-route[data-gap]')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: t('libraryTable.loadMore') }).at(-1)!)
    const menu = await screen.findByRole('combobox', { name: t('scenario.origin') })
    expect(within(menu).getAllByRole('option')).toHaveLength(4)
    expect(track.getAllByRole('button', { name: /· v\d ·/ })).toHaveLength(4)
    expect(document.querySelector('.decision-route[data-gap]')).toBeNull()
    expect(track.getByRole('button', { name: /v1 ·/ })).toHaveAccessibleName(/Plans from this point 2/)
    fireEvent.change(menu, { target: { value: 'policy-4' } })
    expect(select).toHaveBeenCalledWith('policy-4')
  })

  it('promotes the approved plan once and reloads through older branches after another page shift', async () => {
    const old = example({ id: 'rejected', sequenceId: 3, title: 'Earlier plan', reviewedAt: '2026-12-15T00:00:00Z' })
    const sibling = example({ id: 'sibling', sequenceId: 4, title: 'Another June plan', base: 2, passed: true })
    const draft = example({ id: 'third', sequenceId: 5, title: 'Later plan', base: 2, passed: true })
    const future = example({ id: 'future', sequenceId: 6, title: 'New alternative', base: 3 })
    const approved = example({ ...draft.summary, reviewedAt: '2026-12-16T00:00:00Z', version: 3 })
    let rows = [draft, sibling, old, newer, parent]
    const view = mount(draft, newer, rows)
    api.get.mockImplementation(async (id: string) => rows.find((row) => row.summary.id === id))
    api.list.mockImplementation(async (query: ScenarioQuery) => {
      if (query.latest || query.version) {
        const found = rows.find(({ summary }) => query.latest ? !!summary.version : summary.version === query.version)
        return { items: [found!.summary], next: null }
      }
      const page = rows.map((row) => row.summary).filter((row) => !query.before || row.sequenceId < query.before)
      return { items: page.slice(0, 2), next: page.length > 2 ? page[1].sequenceId : null }
    })
    api.review.mockImplementation(async () => {
      rows = [future, approved, sibling, old, newer, parent]
      return approved
    })
    await screen.findByLabelText('Decision rationale')
    fireEvent.click(screen.getAllByRole('button', { name: t('libraryTable.loadMore') }).at(-1)!)
    const before = within(screen.getByRole('group', { name: t('scenario.origin') }))
    await before.findByText('Earlier plan')
    expect(before.getByRole('button', { name: /v1 · Base revision/ })).toBeDisabled()
    expect(before.getByRole('button', { name: /Later plan/ })).toHaveTextContent(t('scenario.pending'))
    fill('Decision rationale', 'Meets the new staffing requirements')
    click('Approve')
    await waitFor(() => expect(select).toHaveBeenCalledWith('third'))
    view.rerender(<RepositoryScenarios organization="org" repository="plans" revision="third" select={select} />)
    const chosen = await screen.findByRole('button', { name: /v3 · Later plan · Adopted/ })
    expect(chosen).toHaveAttribute('aria-pressed', 'true')
    const track = within(screen.getByRole('group', { name: t('scenario.origin') }))
    expect(track.getAllByText('Later plan')).toHaveLength(1)
    expect(track.getAllByText(t('scenario.adopted'))).toHaveLength(2)
    expect(track.getByText('Budget approved')).toBeVisible()
    expect(track.getByText('Earlier plan')).toBeVisible()
    expect(track.getByRole('button', { name: /Another June plan/ })).toHaveTextContent(t('scenario.pending'))
    expect(track.getByText('New alternative')).toBeVisible()
    click(t('scenario.branch'))
    expect(api.simulate).toHaveBeenCalledWith('hiring', 3, expect.anything(), expect.any(AbortSignal))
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
    const february = within(screen.getByRole('group', { name: /Plans from this point · v1/ }))
    const march = within(screen.getByRole('group', { name: /Plans from this point · v3/ }))
    fireEvent.click(february.getByRole('button', { name: /10 in April/ }))
    expect(screen.getByRole('status')).toHaveTextContent(/short by 2 hires/)
    click(/v2 · 12 in June · Adopted/)
    expect(screen.getByRole('status')).toHaveTextContent(/saves ¥12M/)
    expect(february.getByRole('button', { name: /8 in April, 4 in October/ })).toHaveTextContent(t('scenario.passed'))
    fireEvent.click(screen.getByRole('checkbox', { name: 'At least 8 in April' }))
    expect(screen.getByRole('status')).toHaveTextContent(/June hires cannot cover April/)
    expect(march.getByRole('button', { name: /12 in June/ })).toHaveAttribute('aria-pressed', 'true')
    expect(february.getByRole('button', { name: /8 in April, 4 in October/ })).toBeVisible()
    fireEvent.click(march.getByRole('button', { name: /8 in April, 4 in October/ }))
    expect(screen.getByRole('status')).toHaveTextContent(/saves ¥12M/)
    click('Start with this plan')
    expect(screen.getByRole('checkbox', { name: 'At least 8 in April' })).toBeChecked()
    expect(screen.getByText(/April hires 8 people/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Submit for review' })).toBeDisabled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0])
    const restored = within(screen.getByRole('group', { name: /Plans from this point · v3/ }))
    expect(restored.getByRole('button', { name: /8 in April, 4 in October/ })).toHaveAttribute(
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
