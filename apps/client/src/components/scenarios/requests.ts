import type { I18nContextValue } from '../../i18n'
import { ScenarioError, type Scenario, type ScenarioApi, type Summary } from '../../lib/scenariosApi'

export function errorMessage(error: unknown, t: I18nContextValue['t']) {
  if (error instanceof ScenarioError) {
    if (error.status === 403 || error.status === 401) return t('scenario.denied')
    if (error.status === 409) return t('scenario.conflict')
    if (error.status === 404) return t('scenario.missing')
    if ([400, 413, 422].includes(error.status))
      return [t('scenario.invalid'), error.message].filter(Boolean).join(' ')
  }
  return t('scenario.unavailable')
}

export interface RevisionData {
  item: Scenario
  head?: Summary
  parent?: Scenario
}

export async function fetchRevision(api: ScenarioApi, id: string, signal: AbortSignal): Promise<RevisionData> {
  const item = await api.get(id, signal)
  const { model, base } = item.summary
  const [head, parent] = await Promise.all([
    api.list({ model, latest: true }, signal).then((rows) => rows.items[0]),
    base
      ? api.list({ model, version: base }, signal).then((rows) => api.get(rows.items[0].id, signal))
      : undefined,
  ])
  return { item, head, parent }
}
