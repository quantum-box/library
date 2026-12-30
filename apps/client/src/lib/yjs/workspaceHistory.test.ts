import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { fetchUpdates } from 'y-indexeddb'
import { restoreWorkspaceHistory } from './workspaceHistory'

vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    _dbref = 0
    once(_event: string, callback: () => void) {
      queueMicrotask(callback)
    }
  },
  fetchUpdates: vi.fn(async () => undefined),
}))

let worker: HistoryWorker

class HistoryWorker {
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage!: (event: { data: { update: Uint8Array; last: number } }) => void
  onerror!: (event: Event) => void
}

beforeEach(() => {
  worker = new HistoryWorker()
  vi.stubGlobal('Worker', vi.fn(function () { return worker }))
  vi.stubGlobal('indexedDB', {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('does not echo replay as an edit or restore deleted data', async () => {
  const source = new Y.Doc()
  const frames: Uint8Array[] = []
  source.on('update', (update: Uint8Array) => frames.push(update))
  source.getArray('rows').push(['gone', 'kept'])
  source.getArray('rows').delete(0, 1)
  const doc = new Y.Doc()
  const history = restoreWorkspaceHistory('mine', doc)
  const origins: boolean[] = []
  doc.on('update', (_update, origin) => origins.push(history.isReplay(origin)))
  await Promise.resolve()
  expect(worker.postMessage).toHaveBeenCalledWith('mine')
  worker.onmessage({ data: { update: Y.mergeUpdates(frames), last: 33 } })
  await history.synced
  expect(history.open()._dbref).toBe(34)
  expect(doc.getArray('rows').toArray()).toEqual(['kept'])
  doc.getArray('rows').push(['new'])
  expect(origins).toEqual([true, false])
  expect(worker.terminate).toHaveBeenCalledOnce()
})

it('opens the writer on the first local edit and ignores a late worker reply', async () => {
  const doc = new Y.Doc()
  const history = restoreWorkspaceHistory('mine', doc)
  expect(history.isReplay(null)).toBe(false)
  await Promise.resolve()
  doc.getArray('rows').push(['typed'])
  expect(worker.terminate).toHaveBeenCalledOnce()
  worker.onmessage({ data: { update: new Uint8Array([0, 0]), last: 500 } })
  await history.synced
  expect(history.open()._dbref).toBe(0)
  expect(doc.getArray('rows').toArray()).toEqual(['typed'])
  expect(history.open()).toBe(history.open())
})

it.each(['error', 'timeout'])('uses ordinary persistence after worker %s', async (failure) => {
  vi.useFakeTimers()
  const history = restoreWorkspaceHistory('mine', new Y.Doc())
  await Promise.resolve()
  if (failure === 'error') worker.onerror(new Event('error'))
  else await vi.advanceTimersByTimeAsync(3_000)
  await history.synced
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(history.open()._dbref).toBe(0)
})

it('falls back to the original log if the merged update cannot be applied', async () => {
  const history = restoreWorkspaceHistory('mine', new Y.Doc())
  await Promise.resolve()
  worker.onmessage({ data: { update: new Uint8Array([255]), last: 10 } })
  await history.synced
  expect(fetchUpdates).toHaveBeenCalledWith(history.open())
  expect(history.open()._dbref).toBe(0)
})
