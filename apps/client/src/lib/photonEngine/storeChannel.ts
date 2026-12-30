import { PGlite, type PGliteOptions } from '@electric-sql/pglite'
import type { StoreChannel, StoreMessage } from '@quantum-box/photon'
import { createPGliteStore } from '@quantum-box/photon/store-pglite'

export type StoreOptions = Pick<PGliteOptions, 'pgliteWasmModule' | 'initdbWasmModule' | 'fsBundle'> & {
  dataDir: string
}

export async function openLocalStore(options: StoreOptions) {
  const client = await PGlite.create(options)
  return createPGliteStore({ dataDir: options.dataDir, client })
}

// Use Photon's own store protocol over a private port. Each request covers
// a whole store operation (including the journal), not individual SQL calls.
export function storeChannel(port: MessagePort): StoreChannel {
  return {
    post(message) {
      // The owner cannot change on this private port. Its ready message
      // is buffered until the tab subscribes, so no owner probes or
      // promotion notices are needed. The outer store broadcasts writes.
      if (message.t === 'req' || message.t === 'res' || (message.t === 'hello' && message.serving)) {
        port.postMessage(message)
      }
    },
    subscribe(listener) {
      const receive = (event: MessageEvent<StoreMessage>) => listener(event.data)
      port.addEventListener('message', receive)
      port.start()
      return () => port.removeEventListener('message', receive)
    },
    close: () => port.close(),
  }
}
