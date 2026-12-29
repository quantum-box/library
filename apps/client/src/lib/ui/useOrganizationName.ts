import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { loadStoredAuthIdentity } from '../auth'

/**
 * What to call an organization on screen. The API names a personal space by the
 * user's ID, so it is shown as "Personal space · username" everywhere instead.
 */
export function useOrganizationName() {
  const { t } = useI18n()
  const [username, setUsername] = useState(() => loadStoredAuthIdentity()?.username?.trim())

  useEffect(() => {
    const update = () => setUsername(loadStoredAuthIdentity()?.username?.trim())
    window.addEventListener('library-auth-change', update)
    return () => window.removeEventListener('library-auth-change', update)
  }, [])

  return useCallback(
    (organization: { label: string; isPersonalSpace?: boolean }) => {
      if (!organization.isPersonalSpace) return organization.label
      return username
        ? t('sidebar.personalSpace.option', { username })
        : t('sidebar.personalSpace.open')
    },
    [t, username],
  )
}
