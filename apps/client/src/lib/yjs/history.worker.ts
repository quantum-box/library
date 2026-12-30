import { mergeUpdates } from 'yjs'

// Read only the existing y-indexeddb log. In particular, do not create a
// database with no stores on a device opening the workspace for the first time.
function readHistory(name: string): Promise<{ updates: Uint8Array[]; last: number }> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onupgradeneeded = () => open.transaction?.abort()
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        // The key and the data must describe the SAME snapshot. An edit
        // from a second tab during the merge must still be read afterwards.
        const tx = db.transaction('updates', 'readonly')
        const store = tx.objectStore('updates')
        const entries = store.getAll()
        const cursor = store.openKeyCursor(null, 'prev')
        tx.onabort = () => reject(tx.error)
        tx.oncomplete = () => {
          const last = cursor.result?.primaryKey
          if (entries.result.length > 1 && typeof last === 'number' && Number.isSafeInteger(last)) {
            resolve({ updates: entries.result, last })
          } else {
            reject()
          }
        }
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    const { updates, last } = await readHistory(data)
    // Like merging the frames of a room join, this keeps missing dependencies
    // pending but pays to decode them once, not once per subsequent update.
    const update = mergeUpdates(updates)
    self.postMessage({ update, last }, { transfer: [update.buffer] })
  } catch {
    self.postMessage(null)
  }
}
