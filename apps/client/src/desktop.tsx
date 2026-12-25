import { LocalWorkspace } from './components/desktop/LocalWorkspace'
import { desktopEntryRedirect } from './lib/desktop/desktopEntry'
import { isLocalWorkspaceEntry } from './lib/desktop/localWorkspace'
import { mountClient } from './mountClient'

const { pathname, search, hash } = window.location

void desktopEntryRedirect({ pathname, href: pathname + search + hash }).then((target) => {
  if (target) {
    window.location.replace(target)
  } else if (isLocalWorkspaceEntry(pathname)) {
    mountClient(<LocalWorkspace />, { automaticUpdates: false })
  } else {
    // Importing the cloud router starts record synchronization.
    void import('./main')
  }
})
