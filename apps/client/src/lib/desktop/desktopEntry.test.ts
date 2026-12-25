import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearAuthTokens, storeAuthTokens } from '../auth'
import { desktopEntryRedirect } from './desktopEntry'
import { saveWorkspaceMode } from './workspaceMode'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}))

const root = { pathname: '/', href: '/' }

function signIn(userId: string) {
  storeAuthTokens({
    accessToken: 'token', refreshToken: '', expiresAt: Date.now() / 1000 + 3600,
    userId, email: '', username: userId,
  })
}

beforeEach(() => {
  window.localStorage.clear()
  invoke.mockReset().mockResolvedValue(null)
  vi.stubEnv('TAURI_ENV_PLATFORM', 'darwin')
  vi.stubGlobal('__TAURI_INTERNALS__', {})
})

afterEach(() => {
  clearAuthTokens()
  window.localStorage.clear()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('opens the cloud until the account switches to local', async () => {
  signIn('ann')
  expect(await desktopEntryRedirect(root)).toBeNull()
  saveWorkspaceMode('local')
  expect(await desktopEntryRedirect(root)).toBe('/local')
  expect(await desktopEntryRedirect({ pathname: '/home', href: '/home' })).toBeNull()

  signIn('bob')
  expect(await desktopEntryRedirect(root)).toBeNull()
  signIn('ann')
  saveWorkspaceMode('cloud')
  expect(await desktopEntryRedirect(root)).toBeNull()
})

it('returns to the restored tab before the preferred workspace', async () => {
  signIn('ann')
  saveWorkspaceMode('local')
  invoke.mockResolvedValue('/acme/docs/data?view=board')
  expect(await desktopEntryRedirect(root)).toBe('/acme/docs/data?view=board')
  expect(invoke).toHaveBeenCalledWith('restore_window_tabs', { account: 'ann' })
})

it('stays put when the restored tab is already open', async () => {
  invoke.mockResolvedValue('/home')
  expect(await desktopEntryRedirect({ pathname: '/home', href: '/home' })).toBeNull()
  expect(invoke).toHaveBeenCalledWith('restore_window_tabs', { account: '' })
})

it('still opens when the tabs cannot be restored', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  invoke.mockRejectedValue(new Error('no such command'))
  expect(await desktopEntryRedirect(root)).toBeNull()
})

it('has no window tabs to restore outside macOS', async () => {
  vi.stubEnv('TAURI_ENV_PLATFORM', 'windows')
  saveWorkspaceMode('local')
  expect(await desktopEntryRedirect(root)).toBe('/local')
  expect(invoke).not.toHaveBeenCalled()
})
