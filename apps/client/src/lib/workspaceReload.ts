/** How old a listing may be before coming back to the tab reads it again. */
export const staleWorkspaceAfterMs = 55 * 60 * 1000

/**
 * Reload workspace-wide listings when the account changes, not when its token
 * is only renewed.
 *
 * The session renews its token shortly before it expires, whether or not anyone
 * is looking at the tab, and announces that on `library-auth-change` like a
 * sign-in. Reading every repository again on each renewal sent several requests
 * per repository from every tab left open, so a renewal reads nothing once the
 * last read succeeded. Coming back to a tab whose read is old reloads it
 * instead.
 *
 * `loadedAt` is when the last read succeeded, or null while there is none, and
 * `reload` must reset it before it starts. Without a successful read a renewal
 * retries, since the read may have needed the new token.
 */
export function subscribeWorkspaceReload(
  reload: () => void,
  loadedAt: () => number | null,
): () => void {
  const onAuthChange = (event: Event) => {
    const renewed = event instanceof CustomEvent && event.detail?.reason === 'refreshed'
    if (renewed && loadedAt() !== null) return
    reload()
  }
  const onReturn = () => {
    if (document.visibilityState !== 'visible') return
    const last = loadedAt()
    if (last !== null && Date.now() - last >= staleWorkspaceAfterMs) reload()
  }

  window.addEventListener('library-auth-change', onAuthChange)
  window.addEventListener('focus', onReturn)
  document.addEventListener('visibilitychange', onReturn)
  return () => {
    window.removeEventListener('library-auth-change', onAuthChange)
    window.removeEventListener('focus', onReturn)
    document.removeEventListener('visibilitychange', onReturn)
  }
}
