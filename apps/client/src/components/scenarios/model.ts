import type { I18nContextValue, Locale } from '../../i18n'
import { numberFormatter } from '../../i18n/format'
import { formatFormula, parseFormula } from '../../lib/numericPropertyConfig'
import type { Constraint, Metric, Policy, ScenarioInput, Snapshot, Values } from '../../lib/scenariosApi'

export type Template = 'hiring' | 'custom' | 'records'
export type Draft = {
  name: string
  inputs: Array<ScenarioInput & { value: string }>
  formulas: Array<Metric & { formula: string }>
  constraints: Constraint[]
  recordIds: string[]
}

export const signs = { lte: '≤', gte: '≥', eq: '=' }

export function validKey(key: string) {
  return (
    /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key) && !['constructor', 'prototype', 'toString', 'valueOf'].includes(key)
  )
}

export function today() {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

export function amount(locale: Locale, value?: string | null, unit?: string) {
  if (value === undefined || value === null) return '—'
  // Intl accepts decimal strings directly (ECMA-402). Do not round 28-digit
  // values through a JavaScript Number on the way to the formatter.
  const formatter = numberFormatter(locale, { maximumFractionDigits: 12 })
  const display = (formatter.format as (text: string) => string)(value)
  return unit ? `${display} ${unit}` : display
}

export function blankInput(key: string): Draft['inputs'][number] {
  return { key, label: '', unit: '', kind: 'variable', integer: false, value: '0' }
}

export const hiringPlans = [
  { labelKey: 'scenario.planA', values: { apr: '12', jun: '0', oct: '0' } },
  { labelKey: 'scenario.planB', values: { apr: '10', jun: '0', oct: '0' } },
  { labelKey: 'scenario.planC', values: { apr: '0', jun: '12', oct: '0' } },
  { labelKey: 'scenario.planD', values: { apr: '8', jun: '0', oct: '4' } },
] as const

// Additional what-ifs shown only after adopting the split plan in the public example.
export const hiringFollowUps = [
  { labelKey: 'scenario.planE', values: { apr: '9', jun: '0', oct: '3' } },
  { labelKey: 'scenario.planF', values: { apr: '8', jun: '0', oct: '3' } },
] as const

export type HiringChoice = {
  plan: (typeof hiringPlans | typeof hiringFollowUps)[number]
  early: boolean
  atRule?: boolean
}
export const hiringTerms = { salary: 500_000, budget: 60_000_000, target: 12, minimumApril: 8 }

export function aprilMinimum(t: I18nContextValue['t']): Constraint {
  return {
    label: t('scenario.early'),
    metric: 'apr',
    operator: 'gte',
    limit: String(hiringTerms.minimumApril),
  }
}

export function hiring(t: I18nContextValue['t'], choice?: HiringChoice): Draft {
  return {
    name: t('scenario.hiring'),
    inputs: [
      ...(['apr', 'jun', 'oct'] as const).map((key) => ({
        ...blankInput(key),
        value: choice?.plan.values[key] ?? '0',
        label: t(`scenario.${key}`),
        minimum: '0',
        integer: true,
        unit: t('scenario.people'),
      })),
      {
        ...blankInput('salary'),
        label: t('scenario.salary'),
        unit: 'JPY',
        kind: 'constant',
        value: String(hiringTerms.salary),
        minimum: '0',
      },
    ],
    formulas: [
      { key: 'hired', label: t('scenario.hired'), unit: t('scenario.people'), formula: 'apr + jun + oct' },
      {
        key: 'cost',
        label: t('scenario.cost'),
        unit: 'JPY',
        formula: '(apr * 12 + jun * 10 + oct * 6) * salary',
      },
    ],
    constraints: [
      { label: t('scenario.budget'), metric: 'cost', operator: 'lte', limit: String(hiringTerms.budget) },
      { label: t('scenario.target'), metric: 'hired', operator: 'gte', limit: String(hiringTerms.target) },
      ...(choice?.early ? [aprilMinimum(t)] : []),
    ],
    recordIds: [],
  }
}

export function isHiring(policy: Policy | Draft) {
  const keys = policy.inputs.filter((row) => row.kind === 'variable').map((row) => row.key)
  return (
    keys.length === 3 &&
    ['apr', 'jun', 'oct'].every((key) => keys.includes(key)) &&
    policy.formulas.some((row) => row.key === 'cost') &&
    policy.formulas.some((row) => row.key === 'hired')
  )
}

export function asDraft(snapshot: Snapshot): Draft {
  const { policy, inputs } = snapshot
  return {
    ...policy,
    inputs: policy.inputs.map((row) => ({ ...row, value: inputs[row.key] })),
    formulas: policy.formulas.map(({ expression, ...rest }) => ({
      ...rest,
      formula: formatFormula(expression, []),
    })),
  }
}

export function toPolicy(draft: Draft): { policy: Policy; values: Values } {
  const keys = [...draft.inputs, ...draft.formulas].map((row) => row.key)
  const fields = keys.map((id) => ({ id, name: id }))
  const values: Values = {}
  if (new Set(keys).size !== keys.length || !keys.every(validKey)) {
    throw new Error('key')
  }
  const inputs = draft.inputs.map(({ value, ...input }) => {
    if (input.kind !== 'source') values[input.key] = value.trim()
    return {
      ...input,
      source: input.kind === 'source' ? input.source : undefined,
      minimum: input.minimum || undefined,
      maximum: input.maximum || undefined,
    }
  })
  const formulas = draft.formulas.map(({ formula, ...row }) => ({
    ...row,
    expression: parseFormula(formula, fields),
  }))
  return { policy: { ...draft, inputs, formulas }, values }
}

/** Traverse both directions, including formulas derived from formulas. */
export function relatedMetrics(result: Snapshot['result'], key: string) {
  const dependencies = result.dependencies
  const downstream: Record<string, string[]> = Object.create(null)
  for (const [to, refs] of Object.entries(dependencies)) {
    for (const from of refs) (downstream[from] ??= []).push(to)
  }
  function walk(graph: Record<string, string[]>) {
    const seen = new Set<string>()
    const queue = [key]
    for (const node of queue) {
      for (const other of Object.hasOwn(graph, node) ? graph[node] : []) {
        if (other === key || seen.has(other)) continue
        seen.add(other)
        queue.push(other)
      }
    }
    return seen
  }
  return { sources: walk(dependencies), affected: walk(downstream) }
}

export function variableValues(snapshot: Snapshot, previous?: Snapshot): Values {
  return Object.fromEntries(
    snapshot.policy.inputs
      .filter((row) => row.kind === 'variable')
      .map((row) => {
        const old = previous?.policy.inputs.find(
          (p) => p.key === row.key && p.kind === 'variable' && p.unit === row.unit,
        )
        return [row.key, old && previous ? previous.inputs[row.key] : snapshot.inputs[row.key]]
      }),
  )
}

/** Keep context around one contiguous change without quadratic text diff work. */
export function changedLines(before: string, after: string) {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  let end = 0
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++
  while (end < Math.min(a.length, b.length) - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
  return {
    removed: a.slice(start, a.length - end).join('\n'),
    added: b.slice(start, b.length - end).join('\n'),
  }
}
