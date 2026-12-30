import { PGlite } from '@electric-sql/pglite'
import { createPGliteStore } from '@quantum-box/photon/store-pglite'
import { t } from '../../i18n'
import { withTimeout } from '../withTimeout'
import type { DatabaseAssets } from './initdb.worker'

// PGlite ships these files beside its JS, without package subpath exports.
// Import only the URLs. Only the owner of the store downloads the assets.
import postgresUrl from '/node_modules/@electric-sql/pglite/dist/pglite.wasm?url'
import initdbUrl from '/node_modules/@electric-sql/pglite/dist/initdb.wasm?url'
import bundleUrl from '/node_modules/@electric-sql/pglite/dist/pglite.data?url'

// On a new device, initdb can stop input and painting for a second.
// Only that step runs in a worker. Queries still use the regular store,
// and PGlite itself refuses to import an image over an existing database.
async function initialImage(dataDir: string, assets: DatabaseAssets): Promise<Blob | undefined> {
  if (!globalThis.Worker || !dataDir.startsWith('idb://') || !globalThis.indexedDB?.databases) return
  // The optional check for an existing database must not block opening it.
  const databases = await withTimeout(indexedDB.databases(), 3_000)
  const directory = dataDir.slice('idb://'.length)
  if (databases.some(({ name }) => name?.endsWith(directory))) return

  const worker = new Worker(new URL('./initdb.worker.js', import.meta.url), { type: 'module' })
  try {
    const image = new Promise<Blob>((resolve, reject) => {
      const fail = () => reject(new Error('Could not initialize PGlite in a worker'))
      worker.onerror = fail
      worker.onmessageerror = fail
      worker.onmessage = ({ data }: MessageEvent<Blob | string>) => {
        if (data instanceof Blob) resolve(data)
        else reject(new Error(data))
      }
      worker.postMessage(assets)
    })
    return await withTimeout(image, 10_000)
  } finally {
    worker.terminate()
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
  const assets = { pgliteWasmModule, initdbWasmModule, fsBundle }
  const loadDataDir = await initialImage(dataDir, assets).catch((error) => {
    // Some WebViews forbid workers or cannot pass a compiled WASM module.
    console.warn('Using built-in PGlite initialization', error)
    return undefined
  })
  const client = await PGlite.create({ dataDir, ...assets, loadDataDir })
  return createPGliteStore({ dataDir, client })
}
