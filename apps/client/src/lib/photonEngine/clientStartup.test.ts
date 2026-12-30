import { openPGliteStore } from './openPGliteStore'
import { expect, it, vi } from 'vitest'
import { __testOnly, getClientEngineDebugState, listClientEngineRecords } from './client'

vi.mock('@quantum-box/photon/wasm', () => ({ loadPhotonKernel: async () => ({}) }))
vi.mock('./openPGliteStore', () => ({ openPGliteStore: vi.fn() }))

it('shares an aborted open across cache reads and retries once after the startup burst', async () => {
  vi.useFakeTimers()
  // A WebView without Web Locks uses the direct PGlite adapter.
  vi.stubGlobal('navigator', {})
  const error = new WebAssembly.RuntimeError('Aborted()')
  const open = vi.mocked(openPGliteStore).mockRejectedValue(error)
  try {
    await expect(getClientEngineDebugState()).rejects.toBe(error)
    await expect(listClientEngineRecords('library_read_workspace')).rejects.toBe(error)
    vi.advanceTimersByTime(9_999)
    await expect(listClientEngineRecords('library_read_details')).rejects.toBe(error)
    expect(open).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    await Promise.all([
      expect(getClientEngineDebugState()).rejects.toBe(error),
      expect(listClientEngineRecords('library_read_workspace')).rejects.toBe(error),
    ])
    expect(open).toHaveBeenCalledTimes(2)
  } finally {
    await __testOnly.reset()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
