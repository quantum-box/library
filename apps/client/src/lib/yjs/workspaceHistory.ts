import * as Y from 'yjs'
import { fetchUpdates, IndexeddbPersistence } from 'y-indexeddb'

interface History {
  update: Uint8Array
  last: number
}

/**
 * Only the initial read is accelerated. y-indexeddb still owns every write,
 * the initial save of changes made before opening, and compaction.
 */
export function restoreWorkspaceHistory(name: string, doc: Y.Doc) {
  let store: IndexeddbPersistence | undefined
  let worker: Worker | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let ready!: () => void
  const synced = new Promise<void>((resolve) => { ready = resolve })

  function start(history?: History | null) {
    if (store) return store
    doc.off('update', onEdit)
    clearTimeout(timeout)
    worker?.terminate()

    const provider = new IndexeddbPersistence(name, doc)
    store = provider
    // In y-indexeddb 9 the first fetch reads from _dbref (inclusive) when
    // the database opens asynchronously. Skip only the immutable prefix
    // returned by the worker. A concurrent compaction is itself a new entry.
    const prefix = provider._dbref === 0 ? history : null
    if (prefix) provider._dbref = prefix.last + 1
    provider.once('synced', () => {
      // Apply after the provider's initial save, or each open would append
      // the entire history again. Yjs resolves dependencies in either order.
      if (prefix) {
        try {
          Y.applyUpdate(doc, prefix.update, provider)
        } catch {
          // The worker never changes the log. If a merged update cannot
          // be applied, read the originals before marking the document ready.
          provider._dbref = 0
          void fetchUpdates(provider).then(ready)
          return
        }
      }
      ready()
    })
    return store
  }

  function onEdit(_update: Uint8Array, _origin: unknown, _doc: Y.Doc, tx: Y.Transaction) {
    // Never leave a local edit waiting on a worker download to be saved.
    if (tx.local) start()
  }

  function preload() {
    if (store) return
    try {
      worker = new Worker(new URL('./history.worker.js', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }: MessageEvent<History | null>) => start(data)
      worker.onerror = (event) => {
        event.preventDefault()
        start()
      }
      worker.onmessageerror = () => start()
      timeout = setTimeout(() => start(), 3_000)
      worker.postMessage(name)
    } catch {
      start()
    }
  }

  if (globalThis.Worker && globalThis.indexedDB) {
    doc.on('update', onEdit)
    queueMicrotask(preload)
  } else {
    start()
  }

  return {
    synced,
    open: () => start(),
    isReplay: (origin: unknown) => store !== undefined && origin === store,
  }
}
