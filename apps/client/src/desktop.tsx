import { LocalWorkspace } from './components/desktop/LocalWorkspace'
import { isLocalWorkspaceEntry } from './lib/desktop/localWorkspace'
import { mountClient } from './mountClient'

if (isLocalWorkspaceEntry(window.location.pathname)) {
  mountClient(<LocalWorkspace />, { automaticUpdates: false })
} else {
  // Importing the cloud router starts record synchronization.
  void import('./main')
}
