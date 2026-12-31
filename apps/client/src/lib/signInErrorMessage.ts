import { t } from '../i18n'
import { ServiceOutageError } from './auth'

/** What the sign-in form says about a failed sign-in. */
export function signInErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ServiceOutageError) {
    return error.part === 'database' ? t('auth.databaseUnavailable') : t('auth.serverUnavailable')
  }
  return error instanceof Error ? error.message : fallback
}
