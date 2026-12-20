import { configuredLibraryApiBaseUrl, libraryGraphqlHeaders } from './libraryGraphql'
import type { Expression } from './numericPropertyConfig'

export interface ScenarioTarget {
  organization: string
  repository: string
  operatorId?: string
}

export type Values = Record<string, string>
export interface Metric {
  key: string
  label: string
  unit: string
}
export interface ScenarioInput extends Metric {
  kind: 'variable' | 'constant' | 'source'
  integer: boolean
  minimum?: string | null
  maximum?: string | null
  source?: { dataId: string; propertyId: string } | null
}
export interface Constraint {
  label: string
  metric: string
  operator: 'lte' | 'gte' | 'eq'
  limit: string
}

export interface Policy {
  name: string
  inputs: ScenarioInput[]
  formulas: (Metric & { expression: Expression })[]
  constraints: Constraint[]
  recordIds: string[]
}

export interface Evidence {
  id: string
  databaseId: string
  title: string
  recordVersion: string
  markdown: string
  fields?: { id: string; name: string; value: unknown }[]
  relations: { property: string; databaseId: string; targets: string[] }[]
  numbers: Values
  labels: Values
  units?: Values
}

export interface Evaluation {
  values: Values
  dependencies: Record<string, string[]>
  errors: Values
  findings: { actual: string | null; passed: boolean }[]
  passed: boolean
}

export interface Summary {
  sequenceId: number
  id: string
  model: string
  base: number
  kind: 'policy' | 'records' | 'plan'
  title: string
  reason: string
  effectiveOn: string
  createdAt: string
  createdBy: string
  passed: boolean
  version: number | null
  reviewedBy: string | null
  reviewedAt: string | null
  reviewNote: string | null
}

export interface Snapshot {
  policy: Policy
  inputs: Values
  records: Evidence[]
  result: Evaluation
}
export interface Scenario {
  summary: Summary
  snapshot: Snapshot
}
export interface ScenarioHistory {
  items: Summary[]
  next: number | null
}
export interface ScenarioBranch {
  id: string
  parentId: string | null
  forkVersion: number
  title: string
  variables: Record<string, { value: string; unit: string }>
}
export interface NewScenarioBranch extends Omit<ScenarioBranch, 'id' | 'variables'> {
  values: Values
}
export interface Proposal {
  model: string
  base: number
  title: string
  reason: string
  effectiveOn: string
  values: Values
  policy?: Policy
}
export interface ScenarioQuery {
  latest?: boolean
  model?: string
  dataId?: string
  asOf?: string
  knownAt?: string
  before?: number
  version?: number
}

export class ScenarioError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Never store drafts or frozen record bodies in the browser cache. */
export function scenarioApi(target: ScenarioTarget) {
  const base = configuredLibraryApiBaseUrl()
  const path = `${base}/v1beta/repos/${encodeURIComponent(target.organization)}/${encodeURIComponent(target.repository)}/scenarios`
  async function request<T>(suffix: string, signal?: AbortSignal, payload?: unknown): Promise<T> {
    const headers = await libraryGraphqlHeaders(target.operatorId)
    const response = await fetch(path + suffix, {
      headers,
      cache: 'no-store',
      redirect: 'error',
      signal,
      method: payload === undefined ? 'GET' : 'POST',
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    if (!response.ok) {
      const data = await response.json().catch(() => null)
      throw new ScenarioError(response.status, typeof data?.message === 'string' ? data.message : '')
    }
    return response.json()
  }
  function list(query: ScenarioQuery, signal?: AbortSignal) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value))
    }
    return request<ScenarioHistory>(params.size ? '?' + params.toString() : '', signal)
  }
  async function get(id: string, signal?: AbortSignal) {
    const detail = await request<Scenario>('/' + encodeURIComponent(id), signal)
    if (detail.summary.id !== id) throw new ScenarioError(404, '')
    return detail
  }
  return {
    list,
    get,
    branches: (id: string, after?: number, signal?: AbortSignal) =>
      request<{ items: ScenarioBranch[]; next: number | null }>(
        '/' + encodeURIComponent(id) + '/branches' + (after ? '?after=' + after : ''),
        signal,
      ),
    createBranch: (id: string, input: NewScenarioBranch) =>
      request<ScenarioBranch>('/' + encodeURIComponent(id) + '/branches', undefined, input),
    simulate: (model: string, base: number, values: Values, signal?: AbortSignal) =>
      request<Evaluation>('/simulate', signal, { model, base, values }),
    propose: (proposal: Proposal) => request<Scenario>('/propose', undefined, proposal),
    review: (id: string, approve: boolean, note: string) =>
      request<Scenario>('/review', undefined, { id, approve, note }),
  }
}
export type ScenarioApi = ReturnType<typeof scenarioApi>
