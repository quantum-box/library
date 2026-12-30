import { openPersistence } from '../lib/yjs/yjsProvider.js'

// Preserve the package's synchronous IndexeddbPersistence export. The app
// itself only needs idbSynced and can prepare a large history in a worker.
export const persistence = openPersistence()

export {
  connectWs,
  connectionStatus,
  databaseViewsArray,
  disconnectWs,
  idbSynced,
  initialSyncReady,
  recordsArray,
  startWorkspaceSync,
  syncPresence,
  ydoc,
} from '../lib/yjs/yjsProvider.js'

export type { ConnectionStatus, SyncPresence } from '../lib/yjs/yjsProvider.js'
