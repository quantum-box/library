import { useCallback, useMemo, useState } from 'react'
import { t } from '../../i18n'
import { rememberProperty, type ReadCacheRepository } from '../libraryReadCache'
import { fetchLibraryRepoProperties } from '../recordsApi'
import { isRepositoryPermissionError, updateRepositoryProperty } from '../repositorySettingsApi'
import type { LibraryRepoTarget } from './libraryDataCrud'
import { propertyOptionDraft, type SavePropertyOption } from './propertyDrafts'

/**
 * Add or rename one option of a select Property.
 *
 * The saved definition reaches every open screen of the repository, and the
 * cached ones, through `rememberProperty`; a screen shows it by subscribing.
 */
export function useSavePropertyOption(target: LibraryRepoTarget, cacheTarget: ReadCacheRepository) {
  const { org, repo, operatorId } = target
  const propertyTarget = useMemo(
    () => ({ orgUsername: org, repoUsername: repo, ...(operatorId ? { operatorId } : {}) }),
    [operatorId, org, repo],
  )
  const [busy, setBusy] = useState(false)
  const [denied, setDenied] = useState(false)

  const saveOption = useCallback<SavePropertyOption>(async (property, label, original) => {
    setBusy(true)
    try {
      // An update replaces the entire column. Re-read it so another editor's
      // new choices and unrelated label changes travel back with this one.
      const latest = (await fetchLibraryRepoProperties(target)).find((entry) => entry.id === property.id)
      if (!latest || latest.typ !== property.typ) throw new Error(t('libraryTable.optionsChanged'))
      const { draft, identifier } = propertyOptionDraft(latest, label, original)
      const saved = await updateRepositoryProperty(propertyTarget, property.id, draft)
      const options = saved.meta?.options?.flatMap(({ id, key, name }) => id ? [{ id, key, name }] : [])
      const option = options?.find((entry) => entry.key === identifier)
      if (!option || (original && option.id !== original.id)) throw new Error(t('libraryTable.optionsChanged'))
      rememberProperty(cacheTarget, { ...latest, meta: { ...latest.meta, options } })
      return option.id
    } catch (error) {
      if (isRepositoryPermissionError(error)) {
        setDenied(true)
        throw new Error(t('repoSettings.permissionRequired'))
      }
      throw error
    } finally {
      setBusy(false)
    }
  }, [cacheTarget, propertyTarget, target])

  return { saveOption, busy, denied }
}
