import {
  ScenarioError,
  type Evaluation,
  type NewScenarioBranch,
  type Policy,
  type Scenario,
  type ScenarioApi,
  type ScenarioBranch,
  type Snapshot,
  type Summary,
  type Values,
} from '../../lib/scenariosApi'

export interface Moment {
  version: number
  date: string
  title: string
  chosen?: string
}

export interface Conditions {
  policy: Policy
  inputs: Values
  actual?: Evaluation
  actualChanged: boolean
  simulate: (values: Values, signal: AbortSignal) => Promise<Evaluation>
}

export interface Comparison {
  origin: ScenarioBranch
  effectiveOn: string
  moments: Moment[]
  branches: ScenarioBranch[]
  load: (point: Moment, signal: AbortSignal) => Promise<Conditions>
  save: (input: NewScenarioBranch) => Promise<ScenarioBranch>
  example?: boolean
}

export function canReplay(item: Summary, head?: Summary) {
  return (
    item.kind === 'plan' && item.version === null && (!!item.reviewedAt || (head?.version ?? 0) > item.base)
  )
}

export function variables(policy: Policy, values: Values): ScenarioBranch['variables'] {
  return Object.fromEntries(
    policy.inputs
      .filter((row) => row.kind === 'variable')
      .map(({ key, unit }) => [key, { value: values[key], unit }]),
  )
}

// Keep the chosen variables fixed across actual policy changes, never the
// constants, evidence, formulas or constraints. Surface every substitution.
export function project(snapshot: Pick<Snapshot, 'policy' | 'inputs'>, choice: ScenarioBranch['variables']) {
  const inputs = snapshot.policy.inputs.filter((row) => row.kind === 'variable')
  const matched = new Set<string>()
  const values: Values = {}
  for (const input of inputs) {
    const prior = choice[input.key]
    if (Object.hasOwn(choice, input.key) && prior.unit === input.unit) {
      values[input.key] = prior.value
      matched.add(input.key)
    } else {
      values[input.key] = snapshot.inputs[input.key]
    }
  }
  const changed = matched.size !== Object.keys(choice).length || matched.size !== inputs.length
  return { values, changed, comparable: matched.size > 0 }
}

// Values on the wire are fixed-point decimal strings. Never convert a
// monetary delta through Number, including when two large values nearly agree.
export function difference(actual?: string, possible?: string) {
  if (!actual || !possible || ![actual, possible].every((s) => /^-?\d+(\.\d{1,12})?$/.test(s))) return
  const fixed = (s: string) => {
    const [whole, fraction = ''] = s.split('.')
    return BigInt(whole + fraction.padEnd(12, '0'))
  }
  const delta = fixed(possible) - fixed(actual)
  const digits = (delta < 0n ? -delta : delta).toString().padStart(13, '0')
  const tail = digits.slice(-12).replace(/0+$/, '')
  return (delta < 0n ? '-' : '') + digits.slice(0, -12) + (tail ? '.' + tail : '')
}

// At an earlier date, follow the selected path back to its then-active
// ancestor. A child never rewrites its parent's earlier comparisons.
export function lineage(origin: ScenarioBranch, branches: ScenarioBranch[], selected: string) {
  const byId = new Map(branches.map((branch) => [branch.id, branch]))
  const path: ScenarioBranch[] = []
  let node = byId.get(selected)
  while (node && path.length < branches.length) {
    path.push(node)
    node = node.parentId ? byId.get(node.parentId) : undefined
  }
  return [origin, ...path.reverse()]
}

export function choiceAt(path: ScenarioBranch[], version: number) {
  return path.findLast((node) => node.forkVersion <= version) ?? path[0]
}

export function asOf(moments: Moment[], date: string) {
  return moments.findLast((m) => m.date <= date) ?? moments[0]
}

async function listBranches(api: ScenarioApi, origin: string, signal: AbortSignal) {
  const branches: ScenarioBranch[] = []
  let after: number | undefined
  while (!signal.aborted) {
    const page = await api.branches(origin, after, signal)
    branches.push(...page.items)
    if (page.next === null) break
    if (page.next <= (after ?? 0)) throw new ScenarioError(409, '')
    after = page.next
  }
  return branches
}

async function approvedRevisions(api: ScenarioApi, origin: Summary, signal: AbortSignal) {
  // The repository sidebar may be paged or filtered to a single record.
  // Read only this model's summaries. A proposal's sequence is not its
  // approval order, so do not stop at the first old version encountered.
  const rows = new Map<number, Summary>()
  let before: number | undefined
  let latest = 0
  let start = 1
  while (!signal.aborted) {
    const page = await api.list({ model: origin.model, before }, signal)
    for (const row of page.items) {
      if (row.model !== origin.model || !row.version) continue
      rows.set(row.version, row)
      latest = Math.max(latest, row.version)
      if (row.kind === 'plan' && row.version <= origin.base) start = Math.max(start, row.version)
    }
    if (page.next === null) break
    if (before && page.next >= before) throw new ScenarioError(409, '')
    before = page.next
  }
  const approved = [...rows.values()]
    .filter((r) => r.version! >= start)
    .sort((a, b) => a.version! - b.version!)
  if (
    !rows.has(origin.base) ||
    rows.get(origin.base + 1)?.id === origin.id ||
    approved.length !== latest - start + 1 ||
    !canReplay(origin, rows.get(latest))
  ) {
    throw new ScenarioError(409, '')
  }
  return approved
}

export function invalidChoice(error: unknown) {
  return error instanceof ScenarioError && [400, 422].includes(error.status)
}

export async function repositoryComparison(
  api: ScenarioApi,
  item: Scenario,
  signal: AbortSignal,
): Promise<Comparison> {
  const { summary, snapshot } = item
  const [rows, branches] = await Promise.all([
    approvedRevisions(api, summary, signal),
    listBranches(api, summary.id, signal),
  ])
  if (branches.some((branch) => branch.forkVersion > rows.at(-1)!.version!)) {
    throw new ScenarioError(409, '')
  }
  const moments: Moment[] = []
  const targets = new Map<number, { row: Summary; plan?: Summary }>()
  let plan: Summary | undefined
  for (const row of rows) {
    if (row.kind === 'plan') plan = row
    if (row.version! < summary.base) continue
    moments.push({ version: row.version!, date: row.effectiveOn, title: row.title, chosen: plan?.title })
    targets.set(row.version!, { row, plan })
  }
  // Adjacent policy revisions often refer to the same adopted plan. Share
  // that one read per visible page and discard the private evidence bodies.
  const pages = new WeakMap<AbortSignal, Map<string, Promise<Omit<Snapshot, 'records'>>>>()
  const read = (ref: Summary, signal: AbortSignal) => {
    const page = pages.get(signal) ?? new Map<string, Promise<Omit<Snapshot, 'records'>>>()
    const pending = page.get(ref.id)
    if (pending) return pending
    const request = api.get(ref.id, signal).then((result) => {
      if (result.summary.model !== summary.model || result.summary.version !== ref.version) {
        throw new ScenarioError(409, '')
      }
      const { policy, inputs, result: stored } = result.snapshot
      return { policy, inputs, result: stored }
    })
    page.set(ref.id, request)
    pages.set(signal, page)
    return request
  }
  const load = async (point: Moment, signal: AbortSignal): Promise<Conditions> => {
    const { row, plan } = targets.get(point.version)!
    const [current, chosen] = await Promise.all([
      read(row, signal),
      plan && plan !== row ? read(plan, signal) : undefined,
    ])
    const simulate = (values: Values, signal: AbortSignal) =>
      api.simulate(summary.model, point.version, values, signal)
    // Policy approvals freeze rules, not a new choice. Re-evaluate the
    // last approved plan on the new rules instead of treating policy test
    // values as a human decision. Before the first plan label the baseline.
    let actual: Evaluation | undefined = current.result
    let actualChanged = false
    if (chosen) {
      const carried = project(current, variables(chosen.policy, chosen.inputs))
      actualChanged = carried.changed
      actual = carried.comparable
        ? await simulate(carried.values, signal).catch((error) => {
            if (!invalidChoice(error)) throw error
            return undefined
          })
        : undefined
    }
    return { policy: current.policy, inputs: current.inputs, actual, actualChanged, simulate }
  }

  return {
    origin: {
      id: summary.id,
      parentId: null,
      forkVersion: summary.base,
      title: summary.title,
      variables: variables(snapshot.policy, snapshot.inputs),
    },
    effectiveOn: summary.effectiveOn,
    moments,
    branches,
    load,
    save: (input) => api.createBranch(summary.id, input),
  }
}
