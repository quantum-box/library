import { createSharedLocalStore, type LocalStore } from '@quantum-box/photon'
import { t } from '../../i18n'
import { withTimeout } from '../withTimeout'
import { openLocalStore, storeChannel, type StoreOptions } from './storeChannel'

// PGlite ships these files beside its JS, without package subpath exports.
// Import only the URLs. Only the owner of the store downloads the assets.
import postgresUrl from '/node_modules/@electric-sql/pglite/dist/pglite.wasm?url'
import initdbUrl from '/node_modules/@electric-sql/pglite/dist/initdb.wasm?url'
import bundleUrl from '/node_modules/@electric-sql/pglite/dist/pglite.data?url'

function reply(worker: Worker, timeout: number): Promise<string | MessagePort> {
  return withTimeout(new Promise<string | MessagePort>((resolve, reject) => {
    const fail = (event: Event) => {
      event.preventDefault()
      reject(new Error('PGlite worker unavailable'))
    }
    worker.onerror = fail
    worker.onmessageerror = fail
    worker.onmessage = ({ data }) => resolve(data)
  }), timeout, () => new DOMException('PGlite worker timed out', 'TimeoutError')).finally(() => {
    worker.onerror = null
    worker.onmessageerror = null
    worker.onmessage = null
  })
}

async function openInWorker(options: StoreOptions): Promise<LocalStore> {
  let worker: Worker
  try {
    worker = new Worker(new URL('./store.worker.js', import.meta.url), { type: 'module' })
  } catch {
    return openLocalStore(options)
  }
  try {
    if (await reply(worker, 10_000) !== 'ready') throw new Error('PGlite worker did not start')
    worker.postMessage(options)
  } catch (error) {
    // A WebView may block module workers or cloning a compiled WASM module.
    // Nothing has touched the directory yet, so direct access is safe.
    worker.terminate()
    // A slow download is not evidence that workers are unsupported.
    if (error instanceof DOMException && error.name === 'TimeoutError') throw error
    console.warn('Using built-in PGlite initialization', error)
    return openLocalStore(options)
  }

  try {
    // Never retry a real database failure on the UI thread. Opening the
    // very same directory again would repeat the stall on every page.
    const port = await reply(worker, 30_000)
    if (!(port instanceof MessagePort)) throw new Error(String(port))
    const store = await createSharedLocalStore({
      key: options.dataDir,
      channel: storeChannel(port),
      elect: () => ({ isOwner: false, close() {} }),
      open: async () => { throw new Error('Only the worker can open this store') },
    })
    const disconnect = store.close.bind(store)
    const close = async () => {
      try {
        await disconnect()
        worker.postMessage('close')
        const result = await reply(worker, 5_000)
        if (result !== 'closed') throw new Error(String(result))
      } catch (error) {
        // The outer store releases the Web Lock after close resolves.
        // Never strand the next tab behind a worker that stopped replying.
        console.warn('Could not close the PGlite worker cleanly', error)
      } finally {
        worker.terminate()
      }
    }
    let closing: Promise<void> | undefined
    store.close = () => closing ??= close()
    return store
  } catch (error) {
    worker.terminate()
    throw error
  }
}

/**
 * PGlite 0.4 caches even failed downloads. If a WASM fetch fails, the
 * Emscripten startup callback never runs and the store stays locked.
 * Supply the modules up front so a failed transfer rejects the open before
 * there is a database connection, and the next attempt can fetch again.
 */
export async function openPGliteStore(dataDir: string) {
  const abort = new AbortController()
  const download = async (url: string) => {
    const response = await fetch(url, { signal: abort.signal })
    if (!response.ok) throw new Error(`${t('workspace.dataLoadFailed')} (HTTP ${response.status})`)
    return response
  }
  const loadModule = async (url: string) => {
    const response = await download(url)
    if (WebAssembly.compileStreaming && response.headers.get('content-type') === 'application/wasm') {
      return WebAssembly.compileStreaming(response)
    }
    return WebAssembly.compile(await response.arrayBuffer())
  }
  const downloads = Promise.all([
    loadModule(postgresUrl),
    loadModule(initdbUrl),
    download(bundleUrl).then((response) => response.blob()),
  ])
  const [pgliteWasmModule, initdbWasmModule, fsBundle] = await withTimeout(downloads, 30_000)
    .finally(() => abort.abort())
  const options = { dataDir, pgliteWasmModule, initdbWasmModule, fsBundle }
  return globalThis.Worker && globalThis.MessageChannel && dataDir.startsWith('idb://')
    ? openInWorker(options)
    : openLocalStore(options)
}
