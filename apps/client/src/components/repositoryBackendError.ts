import type { I18nContextValue } from '../i18n'
import { RecordApiError } from '../lib/recordsApi'

export function repositoryBackendError(error: unknown, t: I18nContextValue['t']) {
  if (error instanceof RecordApiError) {
    if (error.status === 401 || error.status === 403) return t('repoBackend.denied')
    if (error.status === 404) return t('repoBackend.missing')
    if (error.status === 409) return t('repoBackend.conflict')
    if (error.status === 400) return t('repoBackend.invalidFile')
  }
  return t('repoBackend.unavailable')
}
