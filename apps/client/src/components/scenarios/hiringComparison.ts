import type { I18nContextValue } from '../../i18n'
import { ScenarioError, type Evaluation, type ScenarioBranch, type Values } from '../../lib/scenariosApi'
import { variables, type Comparison, type Moment } from './comparison'
import { hiring, hiringPlans, hiringTerms, toPolicy, type HiringChoice } from './model'

export function staffing(values: Values) {
  const april = Number(values.apr)
  const june = Number(values.jun)
  const october = Number(values.oct)
  return Array.from({ length: 12 }, (_, i) => april + (i >= 2 ? june : 0) + (i >= 6 ? october : 0))
}

// Only used by the anonymous example. Workspace models always run against
// the server's immutable policy at the chosen version.
export function evaluateHiring(values: Values, early: boolean): Evaluation {
  const { salary, budget, target, minimumApril } = hiringTerms
  const [apr, jun, oct] = ['apr', 'jun', 'oct'].map((key) => {
    const s = values[key]?.trim()
    if (!s || !/^\d{1,16}$/.test(s)) throw new ScenarioError(422, '')
    return BigInt(s)
  })
  const hired = apr + jun + oct
  const cost = (apr * 12n + jun * 10n + oct * 6n) * BigInt(salary)
  const findings = [
    { actual: String(cost), passed: cost <= budget },
    { actual: String(hired), passed: hired >= target },
    ...(early ? [{ actual: String(apr), passed: apr >= minimumApril }] : []),
  ]
  return {
    values: {
      apr: String(apr),
      jun: String(jun),
      oct: String(oct),
      salary: String(salary),
      hired: String(hired),
      cost: String(cost),
    },
    dependencies: { hired: ['apr', 'jun', 'oct'], cost: ['apr', 'jun', 'oct', 'salary'] },
    errors: {},
    findings,
    passed: findings.every((finding) => finding.passed),
  }
}

export function hiringComparison(
  t: I18nContextValue['t'],
  choice: HiringChoice,
  adopted: boolean,
  branches: ScenarioBranch[],
  append: (branch: ScenarioBranch) => void,
): Comparison {
  const [, , june, split] = hiringPlans
  const model = (early: boolean) => toPolicy(hiring(t, { plan: june, early }))
  const base = choice.early ? 3 : 1
  const moments: Moment[] = [
    { version: 1, date: '2026-02-01', title: t('scenario.budgetSet') },
    { version: 2, date: '2026-02-15', title: t(june.labelKey), chosen: t(june.labelKey) },
    { version: 3, date: '2026-03-01', title: t('scenario.aprilSet'), chosen: t(june.labelKey) },
  ]
  if (adopted)
    moments.push({
      version: 4,
      date: '2026-03-15',
      title: t(split.labelKey),
      chosen: t(split.labelKey),
    })
  return {
    example: true,
    origin: {
      id: choice.plan.labelKey,
      title: t(choice.plan.labelKey),
      parentId: null,
      forkVersion: base,
      variables: variables(model(choice.early).policy, choice.plan.values),
    },
    effectiveOn: moments[base].date,
    moments: moments.slice(base - 1),
    branches,
    async load({ version }) {
      const early = version >= 3
      const { policy, values } = model(early)
      const actual =
        version === 1 ? { apr: '0', jun: '0', oct: '0' } : version === 4 ? split.values : june.values
      return {
        policy,
        inputs: { ...values, ...actual },
        actual: evaluateHiring(actual, early),
        actualChanged: false,
        simulate: async (values) => evaluateHiring(values, early),
      }
    },
    async save({ values, ...input }) {
      const early = input.forkVersion >= 3
      const result = evaluateHiring(values, early)
      const branch = {
        ...input,
        id: crypto.randomUUID(),
        variables: variables(model(early).policy, result.values),
      }
      append(branch)
      return branch
    },
  }
}
