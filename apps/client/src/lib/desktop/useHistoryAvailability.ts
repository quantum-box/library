import { useSyncExternalStore } from 'react'

/** The part of the Navigation API this reads. Not every WebView has it. */
interface NavigationLike extends EventTarget {
  readonly currentEntry: unknown
  readonly canGoBack: boolean
  readonly canGoForward: boolean
}

function browserNavigation(): NavigationLike | null {
  const navigation = (window as unknown as { navigation?: NavigationLike }).navigation
  // Without a current entry the API is present but not tracking this document.
  return navigation?.currentEntry ? navigation : null
}

function subscribe(onChange: () => void) {
  const navigation = browserNavigation()
  navigation?.addEventListener('currententrychange', onChange)
  // A document restored from the back/forward cache kept its old answer.
  window.addEventListener('pageshow', onChange)
  return () => {
    navigation?.removeEventListener('currententrychange', onChange)
    window.removeEventListener('pageshow', onChange)
  }
}

/**
 * Whether this tab has a page to go back or forward to.
 *
 * The router cannot answer this: its index restarts whenever the cloud and
 * local workspaces, which are separate documents, load each other. A WebView
 * without the Navigation API reports both directions as available, since a
 * step past either end of the history does nothing.
 */
export function useHistoryAvailability() {
  const canGoBack = useSyncExternalStore(subscribe, () => browserNavigation()?.canGoBack ?? true)
  const canGoForward = useSyncExternalStore(subscribe, () => browserNavigation()?.canGoForward ?? true)
  return { canGoBack, canGoForward }
}
