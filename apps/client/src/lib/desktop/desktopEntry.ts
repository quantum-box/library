import { supportsLocalWorkspace } from './localWorkspace'
import { restoreWindowTabs } from './windowTabs'
import { activeAccountId, loadWorkspaceMode } from './workspaceMode'

/**
 * Where this page should be instead of `href`, or null to stay. A launch goes
 * back to the account's last tabs; the bare `/` of a new tab opens the
 * workspace the account last used.
 */
export async function desktopEntryRedirect({ pathname, href }: {
  pathname: string
  href: string
}): Promise<string | null> {
  if (!supportsLocalWorkspace()) return null
  if (import.meta.env.TAURI_ENV_PLATFORM === 'darwin') {
    try {
      const restored = await restoreWindowTabs(activeAccountId())
      if (restored && restored !== href) return restored
    } catch (error) {
      // Losing the old tabs must not keep the app from opening.
      console.error(error)
    }
  }
  return pathname === '/' && loadWorkspaceMode() === 'local' ? '/local' : null
}
