import { PGlite, type PGliteOptions } from '@electric-sql/pglite'

export type DatabaseAssets = Pick<PGliteOptions, 'pgliteWasmModule' | 'initdbWasmModule' | 'fsBundle'>

// Produce a blank database in memory. This worker never opens IndexedDB
// and receives neither an account name nor an existing data directory.
self.onmessage = async ({ data }: MessageEvent<DatabaseAssets>) => {
  try {
    const db = await PGlite.create(data)
    const image = await db.dumpDataDir('none')
    await db.close()
    self.postMessage(image)
  } catch (error) {
    self.postMessage(String(error))
  }
}
