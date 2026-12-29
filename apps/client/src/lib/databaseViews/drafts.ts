import { appKitConfig, namespacedKey } from '../../app/kitConfig'
import { parseTableLayout } from '../libraryTable/tableLayout'
import { normalizeDatabaseView } from './databaseViews'
import type { DatabaseViewDefinition } from './types'

function getStorageKey(view: Pick<DatabaseViewDefinition, 'databaseId' | 'id'>) {
  return namespacedKey(appKitConfig.storage.databaseViewDraftKeyPrefix, `${view.databaseId}:${view.id}`)
}

// Drafts belong to this tab. Store only the editable settings so that a rename
// (also on another device) cannot be undone by saving an older draft.
export function loadDatabaseViewDraft(view: DatabaseViewDefinition): DatabaseViewDefinition | null {
  if (typeof window === 'undefined') return null
  try {
    const stored = window.sessionStorage.getItem(getStorageKey(view))
    if (!stored) return null
    const { filters, sorting, visibleProperties, board, timeline, shared, layout } = JSON.parse(stored)
    // A stale tab must keep its original revision for the conditional write.
    if (view.shared && !Number.isSafeInteger(shared?.revision)) return null
    if (!filters || !Array.isArray(visibleProperties)) return null
    return normalizeDatabaseView({ ...view, filters, sorting, visibleProperties, board, timeline,
      shared: view.shared ? shared : undefined, layout: layout ? parseTableLayout(layout) : undefined })
  } catch {
    return null
  }
}

export function saveDatabaseViewDraft(view: DatabaseViewDefinition) {
  if (typeof window === 'undefined') return
  try {
    const { filters, sorting, visibleProperties, board, timeline, layout } = view
    const draft = { filters, sorting, visibleProperties, board, timeline, shared: view.shared, layout }
    window.sessionStorage.setItem(getStorageKey(view), JSON.stringify(draft))
  } catch {
    // Editing the view remains available in memory in a private window.
  }
}

export function clearDatabaseViewDraft(view: Pick<DatabaseViewDefinition, 'databaseId' | 'id'>) {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.removeItem(getStorageKey(view))
  } catch {
    // Storage may be unavailable in a private window.
  }
}
