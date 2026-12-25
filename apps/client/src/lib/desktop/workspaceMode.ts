import { appKitConfig, namespacedKey } from '../../app/kitConfig'
import { loadStoredAuthIdentity } from '../auth'

export type WorkspaceMode = 'cloud' | 'local'

/** The signed-in account's ID, or an empty string while signed out. */
export function activeAccountId() {
  return loadStoredAuthIdentity()?.userId ?? ''
}

function storageKey() {
  return namespacedKey(appKitConfig.storage.workspaceModeKeyPrefix, activeAccountId() || 'signed-out')
}

/** The workspace this account last switched to. Cloud until it picks local. */
export function loadWorkspaceMode(): WorkspaceMode {
  try {
    return window.localStorage.getItem(storageKey()) === 'local' ? 'local' : 'cloud'
  } catch {
    return 'cloud'
  }
}

export function saveWorkspaceMode(mode: WorkspaceMode): void {
  try {
    window.localStorage.setItem(storageKey(), mode)
  } catch {
    // Storage can be full or disabled; new tabs then keep opening the cloud.
  }
}
