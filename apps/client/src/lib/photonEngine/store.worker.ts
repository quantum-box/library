import { createSharedLocalStore } from '@quantum-box/photon'
import { openLocalStore, storeChannel, type StoreOptions } from './storeChannel'

// The tab holding the Web Lock owns this dedicated worker. Run the entire
// PGlite lifetime here: an existing database can spend seconds in synchronous
// Postgres recovery, even when the initial download was already cached.
self.onmessage = async ({ data }: MessageEvent<StoreOptions>) => {
  try {
    const local = await openLocalStore(data)
    // Finish replay and restore the journal sequence *before* exposing a
    // port. Photon can re-post an in-flight migrate() on the owner handshake.
    // A second migrate can finish while the first is still replaying, letting
    // a write made during handover reuse an old sequence number.
    await local.migrate()
    const { port1, port2 } = new MessageChannel()
    const owner = await createSharedLocalStore({
      key: data.dataDir,
      channel: storeChannel(port1),
      // Only this worker serves this port. Election between tabs stays in
      // client.ts, including handover to an older version of the app.
      elect: (_, win) => {
        win()
        return { isOwner: true, close() {} }
      },
      open: async () => local,
    })
    self.onmessage = async () => {
      try {
        await owner.close()
        self.postMessage('closed')
      } catch (error) {
        self.postMessage(String(error))
      }
    }
    self.postMessage(port2, { transfer: [port2] })
  } catch (error) {
    self.postMessage(String(error))
  }
}

self.postMessage('ready')
