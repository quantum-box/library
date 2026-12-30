import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import type { SyncTicketResult } from './syncTicket'
import { SYNC_MAX_UPDATE_BYTES } from './initialSyncUpload'

const room = 'tenant:library:workspace:library-default:user:us_01abc:records'
const roomUrl = `wss://sync.example.test/ws?room=${room}`

interface FakeSocketLike extends EventTarget {
  readyState: number
}

const mocks = vi.hoisted(() => ({
  requestSyncTicket: vi.fn<(url: string) => Promise<SyncTicketResult>>(),
  sockets: [] as string[],
  instances: [] as Array<FakeSocketLike>,
  sent: [] as unknown[],
  localLoaded: Promise.resolve() as Promise<void>,
  userId: 'us_01abc' as string | undefined,
  sync: {} as Record<string, unknown>,
}))

vi.mock('../auth', () => ({
  authStorageKey: 'library_auth',
  loadStoredAuthIdentity: () => (mocks.userId ? { userId: mocks.userId } : null),
}))

vi.mock('./syncTicket', () => ({ requestSyncTicket: mocks.requestSyncTicket }))
vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    once(event: string, callback: () => void) {
      if (event === 'synced') void mocks.localLoaded.then(callback)
    }
  },
}))
vi.mock('../../app/kitConfig.js', () => ({
  appKitConfig: {
    sync: mocks.sync,
    attachments: { yjsArrayName: 'attachments' },
  },
  buildRecordsRoomId: (scope: string, actor: string | undefined) =>
    actor ? `${scope}:user:${actor}:records` : undefined,
  resolveBrowserSyncWebsocketUrl: (configured: string | undefined) => configured,
}))

const baseSync = {
  yjsArrayName: 'records',
  databasesArrayName: 'databases',
  databaseViewsArrayName: 'databaseViews',
  workflowCanvasesMapName: 'workflowCanvases',
  persistenceKey: 'test',
  workspaceScope: 'tenant:library:workspace:library-default',
  recordsRoomId: room,
  websocketUrl: roomUrl,
  websocketPath: `/ws?room=${room}`,
  backend: 'cloudflare-durable-object',
}

class FakeWebSocket extends EventTarget {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = FakeWebSocket.CONNECTING
  binaryType = 'blob'
  constructor(url: string) {
    super()
    mocks.sockets.push(url)
    mocks.instances.push(this)
  }
  send(data: unknown) {
    mocks.sent.push(data)
  }
  /** What the relay does on join: open, its stored state, `synced`, then presence. */
  join(stored: Uint8Array) {
    this.readyState = FakeWebSocket.OPEN
    this.dispatchEvent(new Event('open'))
    this.dispatchEvent(new MessageEvent('message', { data: stored.slice().buffer }))
    this.text({ type: 'synced' })
    this.text({ type: 'presence', onlineCount: 1 })
  }
  text(frame: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const pageEvent = (type: 'pagehide' | 'pageshow', persisted: boolean) =>
  Object.assign(new Event(type), { persisted })

describe('records room connection', () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.sockets.length = 0
    mocks.instances.length = 0
    mocks.sent.length = 0
    mocks.localLoaded = Promise.resolve()
    mocks.userId = 'us_01abc'
    for (const key of Object.keys(mocks.sync)) delete mocks.sync[key]
    Object.assign(mocks.sync, baseSync)
    mocks.requestSyncTicket.mockReset()
    localStorage.clear()
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the room only with a ticket issued for it', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')

    expect(mocks.requestSyncTicket).toHaveBeenCalledWith(roomUrl)
    await vi.waitFor(() => expect(mocks.sockets).toEqual([`${roomUrl}&ticket=one`]))
    provider.disconnectWs()
  })

  it('waits for the workspace before joining on a page opened on a public route', async () => {
    mocks.sync.backend = 'rust-server'
    window.history.pushState({}, '', '/public/quantumbox/guide')
    try {
      const provider = await import('./yjsProvider')
      window.dispatchEvent(new Event('online'))
      expect(mocks.sockets).toEqual([])

      provider.startWorkspaceSync()
      expect(mocks.sockets).toEqual([roomUrl])
      provider.disconnectWs()
    } finally {
      window.history.pushState({}, '', '/')
    }
  })

  it('connects a Rust server directly, since it has no ticket endpoint', async () => {
    mocks.sync.backend = 'rust-server'
    const provider = await import('./yjsProvider')

    expect(mocks.requestSyncTicket).not.toHaveBeenCalled()
    expect(mocks.sockets).toEqual([roomUrl])
    provider.disconnectWs()
  })

  it('stays disconnected and does not retry when signed out', async () => {
    vi.useFakeTimers()
    try {
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'signed-out' })
      const provider = await import('./yjsProvider')
      await vi.waitFor(() => expect(provider.connectionStatus.value).toBe('disconnected'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.requestSyncTicket).toHaveBeenCalledTimes(1)
      expect(mocks.sockets).toEqual([])
      provider.disconnectWs()
    } finally {
      vi.useRealTimers()
    }
  })

  it('connects once a signed-out page gets its session back', async () => {
    mocks.requestSyncTicket
      .mockResolvedValueOnce({ kind: 'signed-out' })
      .mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=restored` })
    const provider = await import('./yjsProvider')
    await vi.waitFor(() => expect(provider.connectionStatus.value).toBe('disconnected'))
    expect(mocks.sockets).toEqual([])

    window.dispatchEvent(new Event('library-auth-change'))
    await vi.waitFor(() => expect(mocks.sockets).toEqual([`${roomUrl}&ticket=restored`]))
    provider.disconnectWs()
  })

  it('closes the room when the session ends, and does not reopen it for another account', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))

    mocks.userId = undefined
    window.dispatchEvent(new Event('library-auth-change'))
    expect(mocks.instances[0].readyState).toBe(FakeWebSocket.CLOSED)
    expect(provider.connectionStatus.value).toBe('disconnected')

    // Signed in as someone else without a reload: this page's room is not theirs.
    mocks.userId = 'us_someone_else'
    window.dispatchEvent(new Event('library-auth-change'))
    window.dispatchEvent(new Event('online'))
    expect(mocks.requestSyncTicket).toHaveBeenCalledTimes(1)
    expect(mocks.instances).toHaveLength(1)
    provider.disconnectWs()
  })

  it('closes the room when another tab signs out', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))

    // An unrelated key leaves the room alone.
    window.dispatchEvent(new StorageEvent('storage', { key: 'library-client-theme' }))
    mocks.userId = undefined
    window.dispatchEvent(new StorageEvent('storage', { key: 'library-client-theme' }))
    expect(mocks.instances[0].readyState).not.toBe(FakeWebSocket.CLOSED)

    window.dispatchEvent(new StorageEvent('storage', { key: 'library_auth' }))
    expect(mocks.instances[0].readyState).toBe(FakeWebSocket.CLOSED)
    expect(provider.connectionStatus.value).toBe('disconnected')
    provider.disconnectWs()
  })

  it('reconnects a page shown again while its ticket request was in flight', async () => {
    const first = deferred<SyncTicketResult>()
    mocks.requestSyncTicket
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=fresh` })
    const provider = await import('./yjsProvider')

    window.dispatchEvent(pageEvent('pagehide', true))
    window.dispatchEvent(pageEvent('pageshow', true))
    first.resolve({ kind: 'ticket', url: `${roomUrl}&ticket=stale` })

    await vi.waitFor(() => expect(mocks.sockets).toEqual([`${roomUrl}&ticket=fresh`]))
    expect(mocks.requestSyncTicket).toHaveBeenCalledTimes(2)
    provider.disconnectWs()
  })

  it('uploads nothing on join when the room already has the whole document', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    provider.recordsArray.push([new Y.Map<string>()])
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))

    const socket = mocks.instances[0] as unknown as FakeWebSocket
    socket.join(Y.encodeStateAsUpdate(provider.ydoc))

    expect(mocks.sent).toEqual([])
    provider.disconnectWs()
  })

  it('uploads only what the room lacks, once its stored state has arrived', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    const known = new Y.Map<string>()
    known.set('id', 'known')
    provider.recordsArray.push([known])
    const roomState = Y.encodeStateAsUpdate(provider.ydoc)
    const offline = new Y.Map<string>()
    offline.set('id', 'offline')
    provider.recordsArray.push([offline])
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))

    const socket = mocks.instances[0] as unknown as FakeWebSocket
    socket.join(roomState)

    expect(mocks.sent).toHaveLength(1)
    const sent = mocks.sent[0] as Uint8Array
    expect(sent.byteLength).toBeLessThan(Y.encodeStateAsUpdate(provider.ydoc).byteLength)
    const room = new Y.Doc()
    Y.applyUpdate(room, roomState)
    Y.applyUpdate(room, sent)
    expect(room.getArray<Y.Map<string>>('records').toArray().map((m) => m.get('id'))).toEqual([
      'known',
      'offline',
    ])
    provider.disconnectWs()
  })

  it('reassembles a chunked base alongside edits, then resumes from the acknowledged cursor', async () => {
    vi.useFakeTimers()
    const remote = new Y.Doc()
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: roomUrl + '&snapshotChunks=1' })
    const provider = await import('./yjsProvider')
    try {
      await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
      const socket = mocks.instances[0] as FakeWebSocket
      socket.readyState = FakeWebSocket.OPEN
      socket.dispatchEvent(new Event('open'))
      const records = remote.getMap('fields')
      records.set('title', 'before')
      records.set('wide', 'x'.repeat(600 * 1024))
      const base = Y.encodeStateAsUpdate(remote)
      const vector = Y.encodeStateVector(remote)
      records.set('title', 'during')
      const send = (part: Uint8Array) =>
        socket.dispatchEvent(new MessageEvent('message', { data: part.slice().buffer }))
      for (let offset = 0; offset < base.length; offset += 96 * 1024) {
        const part = base.subarray(offset, offset + 96 * 1024)
        socket.text({ type: 'snapshot-chunk', offset, length: part.length, total: base.length })
        send(part)
        if (offset === 0) {
          socket.text({ type: 'presence', onlineCount: 2 })
          send(Y.encodeStateAsUpdate(remote, vector))
        }
      }
      expect(provider.ydoc.getMap('fields').size).toBe(0)
      expect(localStorage.getItem('test:room-cursor')).toBeNull()
      const previous = Y.encodeStateVector(remote)
      records.set('after', 'tail')
      send(Y.encodeStateAsUpdate(remote, previous))
      socket.text({ type: 'synced', epoch: 'ep', seq: 7, resumed: false })
      expect(provider.ydoc.getMap('fields').toJSON()).toEqual(records.toJSON())
      expect(mocks.sent).toEqual([])
      socket.close()
      socket.dispatchEvent(new Event('close'))
      await vi.advanceTimersByTimeAsync(1000)
      const next = new URL(mocks.sockets[1]).searchParams
      expect(next.get('snapshotChunks')).toBe('1')
      expect(next.get('since')).toBe('ep:7')
    } finally {
      provider.disconnectWs()
      remote.destroy()
      vi.useRealTimers()
    }
  })

  it.each(['missing', 'truncated', 'gap', 'length', 'overlap', 'total', 'error', 'unfinished'])(
    'rejects a %s snapshot part without persisting a cursor and retries cleanly',
    async (fault) => {
      vi.useFakeTimers()
      const remote = new Y.Doc()
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: roomUrl + '&snapshotChunks=1' })
      const provider = await import('./yjsProvider')
      try {
        await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
        const socket = mocks.instances[0] as FakeWebSocket
        socket.readyState = FakeWebSocket.OPEN
        socket.dispatchEvent(new Event('open'))
        remote.getText('marker').insert(0, 'complete')
        const part = Y.encodeStateAsUpdate(remote)
        const length = part.length
        const total = length * 2
        socket.text({ type: 'snapshot-chunk', offset: 0, length, total })
        if (fault !== 'missing') {
          const bytes = fault === 'truncated' ? part.slice(1) : part
          socket.dispatchEvent(new MessageEvent('message', { data: bytes.slice().buffer }))
        }
        if (fault === 'error') socket.text({ type: 'sync-error' })
        if (['gap', 'overlap', 'length', 'total'].includes(fault)) {
          socket.text({
            type: 'snapshot-chunk',
            offset: fault === 'gap' ? length + 1 : fault === 'overlap' ? 0 : length,
            length: fault === 'length' ? 0 : length,
            total: fault === 'total' ? total + 1 : total,
          })
          expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
        }
        socket.text({ type: 'synced', epoch: 'wrong', seq: 4 })
        expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
        expect(provider.ydoc.getText('marker').toString()).toBe('')
        expect(localStorage.getItem('test:room-cursor')).toBeNull()
        expect(mocks.sent).toEqual([])
        await vi.advanceTimersByTimeAsync(1000)
        expect(mocks.instances).toHaveLength(2)
        expect(mocks.sockets[1]).not.toContain('since=')
        // The next connection may be served by a Worker predating chunks.
        const retry = mocks.instances[1] as FakeWebSocket
        retry.join(part)
        expect(provider.ydoc.getText('marker').toString()).toBe('complete')
      } finally {
        provider.disconnectWs()
        remote.destroy()
        vi.useRealTimers()
      }
    },
  )

  it('discards incomplete replay and retries once even if the close arrives late', async () => {
    vi.useFakeTimers()
    try {
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: roomUrl })
      const provider = await import('./yjsProvider')
      await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
      const socket = mocks.instances[0] as FakeWebSocket
      socket.readyState = FakeWebSocket.OPEN
      socket.dispatchEvent(new Event('open'))
      const partial = new Y.Doc()
      partial.getText('incomplete').insert(0, 'partial')
      socket.dispatchEvent(new MessageEvent('message', { data: Y.encodeStateAsUpdate(partial).slice().buffer }))
      socket.text({ type: 'sync-error' })
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
      socket.text({ type: 'synced', epoch: 'stale', seq: 42 })
      expect(provider.ydoc.getText('incomplete').toString()).toBe('')
      expect(mocks.sent).toEqual([])
      await vi.advanceTimersByTimeAsync(1000)
      expect(mocks.instances).toHaveLength(2)
      socket.dispatchEvent(new Event('close'))
      await vi.advanceTimersByTimeAsync(4000)
      expect(mocks.instances).toHaveLength(2)
      provider.disconnectWs()
      partial.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('recovers an edit sent during a failed resume even if it never reached the room', async () => {
    vi.useFakeTimers()
    const roomDoc = new Y.Doc()
    try {
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: roomUrl })
      const provider = await import('./yjsProvider')
      await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
      const first = mocks.instances[0] as FakeWebSocket
      first.readyState = FakeWebSocket.OPEN
      first.dispatchEvent(new Event('open'))
      first.dispatchEvent(new MessageEvent('message', { data: Y.encodeStateAsUpdate(roomDoc).slice().buffer }))
      first.text({ type: 'synced', epoch: 'ep', seq: 7, resumed: false })
      first.close()
      first.dispatchEvent(new Event('close'))
      await vi.advanceTimersByTimeAsync(1000)
      expect(new URL(mocks.sockets[1]).searchParams.get('since')).toBe('ep:7')

      const interrupted = mocks.instances[1] as FakeWebSocket
      interrupted.readyState = FakeWebSocket.OPEN
      interrupted.dispatchEvent(new Event('open'))
      provider.ydoc.getText('body').insert(0, 'edited during replay')
      expect(mocks.sent).toHaveLength(1)
      // Drop this send before the relay could persist it.
      mocks.sent.length = 0
      interrupted.text({ type: 'sync-error' })
      await vi.advanceTimersByTimeAsync(2000)
      expect(mocks.sockets[2]).not.toContain('since=')
      const retry = mocks.instances[2] as FakeWebSocket
      retry.join(Y.encodeStateAsUpdate(roomDoc))
      for (const update of mocks.sent) Y.applyUpdate(roomDoc, update as Uint8Array)
      expect(roomDoc.getText('body').toString()).toBe('edited during replay')
      expect(localStorage.getItem('test:unsent')).toBeNull()
      provider.disconnectWs()
    } finally {
      roomDoc.destroy()
      vi.useRealTimers()
    }
  })

  it('backs off when upgrades succeed but replay fails, until a join completes', async () => {
    vi.useFakeTimers()
    try {
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: roomUrl })
      const provider = await import('./yjsProvider')
      await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
      for (const [i, delay] of [1000, 2000, 4000, 1000].entries()) {
        const socket = mocks.instances[i] as FakeWebSocket
        socket.readyState = FakeWebSocket.OPEN
        socket.dispatchEvent(new Event('open'))
        if (i === 3) socket.text({ type: 'synced' })
        socket.close()
        socket.dispatchEvent(new Event('close'))
        await vi.advanceTimersByTimeAsync(delay - 1)
        expect(mocks.instances).toHaveLength(i + 1)
        await vi.advanceTimersByTimeAsync(1)
        expect(mocks.instances).toHaveLength(i + 2)
      }
      provider.disconnectWs()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for the Cloudflare relay\'s synced frame, whatever arrives before it', async () => {
    vi.useFakeTimers()
    try {
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
      const provider = await import('./yjsProvider')
      const known = new Y.Map<string>()
      provider.recordsArray.push([known])
      const roomState = Y.encodeStateAsUpdate(provider.ydoc)
      await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
      const socket = mocks.instances[0] as unknown as FakeWebSocket
      socket.readyState = FakeWebSocket.OPEN
      socket.dispatchEvent(new Event('open'))

      // Another client's update arrives before the room has read its storage.
      const other = new Y.Doc()
      other.getArray<string>('records').push(['from another client'])
      socket.dispatchEvent(
        new MessageEvent('message', { data: Y.encodeStateAsUpdate(other).slice().buffer })
      )
      // A peer leaving broadcasts presence before this socket's stored state.
      socket.text({ type: 'presence', onlineCount: 1 })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(mocks.sent).toEqual([])

      socket.dispatchEvent(new MessageEvent('message', { data: roomState.slice().buffer }))
      socket.text({ type: 'synced' })
      expect(mocks.sent).toEqual([])
      provider.disconnectWs()
    } finally {
      vi.useRealTimers()
    }
  })

  it('applies what the room sends on join once, when its synced frame arrives', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
    const socket = mocks.instances[0] as unknown as FakeWebSocket
    socket.readyState = FakeWebSocket.OPEN
    socket.dispatchEvent(new Event('open'))

    const roomDoc = new Y.Doc()
    const frames: Uint8Array[] = []
    roomDoc.on('update', (update: Uint8Array) => frames.push(update))
    for (let i = 0; i < 4; i++) roomDoc.getArray<string>('records').push([`row ${i}`])
    let remoteUpdates = 0
    provider.ydoc.on('update', () => { remoteUpdates += 1 })

    for (const frame of frames) {
      socket.dispatchEvent(new MessageEvent('message', { data: frame.slice().buffer }))
    }
    expect(remoteUpdates).toBe(0)

    socket.text({ type: 'synced' })
    expect(remoteUpdates).toBe(1)
    expect(provider.ydoc.getArray<string>('records').toArray()).toEqual([
      'row 0', 'row 1', 'row 2', 'row 3',
    ])
    provider.disconnectWs()
  })

  it('uploads history longer than one update in pieces the relay keeps', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
      const provider = await import('./yjsProvider')
      await vi.waitFor(() => expect(mocks.instances.length).toBeGreaterThan(0))
      // ~600 KiB of records, none too long alone: what a client accumulates.
      provider.recordsArray.push(
        Array.from({ length: 300 }, (_, i) => new Y.Map<string>([['body', `${i}`.padEnd(2048, 'x')]])),
      )
      ;(mocks.instances.at(-1) as unknown as FakeWebSocket).join(
        Y.encodeStateAsUpdate(new Y.Doc()),
      )

      const sent = mocks.sent as Uint8Array[]
      expect(sent.length).toBeGreaterThan(2)
      expect(sent.every((update) => update.byteLength <= SYNC_MAX_UPDATE_BYTES)).toBe(true)
      const room = new Y.Doc()
      for (const update of sent) Y.applyUpdate(room, update)
      expect(room.store.pendingStructs).toBeNull()
      expect(Y.equalSnapshots(Y.snapshot(room), Y.snapshot(provider.ydoc))).toBe(true)
      expect(warn).not.toHaveBeenCalled()
      provider.disconnectWs()
    } finally {
      warn.mockRestore()
    }
  })

  it('does not work out again, on the next page load, an upload the relay cannot take', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
      const load = async () => {
        const provider = await import('./yjsProvider')
        await vi.waitFor(() => expect(mocks.instances.length).toBeGreaterThan(0))
        return provider
      }
      // One value: Yjs cannot cut it, so no update can carry it.
      const big = 'x'.repeat(200 * 1024)
      const first = await load()
      first.ydoc.getMap<string>('blobs').set('big', big)
      const roomState = Y.encodeStateAsUpdate(new Y.Doc())
      ;(mocks.instances.at(-1) as unknown as FakeWebSocket).join(roomState)
      expect(mocks.sent).toEqual([])
      expect(warn).toHaveBeenCalled()
      const local = Y.encodeStateAsUpdate(first.ydoc)
      first.disconnectWs()

      // The same document, loaded again: IndexedDB would restore it.
      vi.resetModules()
      warn.mockClear()
      const second = await load()
      Y.applyUpdate(second.ydoc, local)
      ;(mocks.instances.at(-1) as unknown as FakeWebSocket).join(roomState)
      expect(mocks.sent).toEqual([])
      expect(warn).not.toHaveBeenCalled()
      second.disconnectWs()
    } finally {
      warn.mockRestore()
    }
  })

  it('resumes the next page load from where this one reached, without the snapshot', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const first = await import('./yjsProvider')
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
    const roomDoc = new Y.Doc()
    roomDoc.getArray<string>('records').push(['from the room'])
    const firstSocket = mocks.instances[0] as unknown as FakeWebSocket
    firstSocket.readyState = FakeWebSocket.OPEN
    firstSocket.dispatchEvent(new Event('open'))
    firstSocket.dispatchEvent(
      new MessageEvent('message', { data: Y.encodeStateAsUpdate(roomDoc).slice().buffer })
    )
    firstSocket.text({ type: 'synced', epoch: 'ep', seq: 7, resumed: false })
    expect(mocks.sockets[0]).not.toContain('since=')
    const restored = Y.encodeStateAsUpdate(first.ydoc)
    first.disconnectWs()

    // Reloaded: IndexedDB restores the document before the socket opens.
    vi.resetModules()
    mocks.sent.length = 0
    const loaded = deferred<void>()
    mocks.localLoaded = loaded.promise
    const second = await import('./yjsProvider')
    Y.applyUpdate(second.ydoc, restored, second.openPersistence())
    loaded.resolve()
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(2))
    expect(new URL(mocks.sockets[1]).searchParams.get('since')).toBe('ep:7')

    const later: Uint8Array[] = []
    roomDoc.on('update', (update: Uint8Array) => later.push(update))
    roomDoc.getArray<string>('records').push(['logged since'])
    const socket = mocks.instances[1] as unknown as FakeWebSocket
    socket.readyState = FakeWebSocket.OPEN
    socket.dispatchEvent(new Event('open'))
    socket.dispatchEvent(new MessageEvent('message', { data: later[0].slice().buffer }))
    socket.text({ type: 'synced', epoch: 'ep', seq: 8, resumed: true })

    expect(second.ydoc.getArray<string>('records').toArray()).toEqual([
      'from the room',
      'logged since',
    ])
    expect(mocks.sent).toEqual([])
    expect(JSON.parse(localStorage.getItem('test:room-cursor') ?? 'null')).toMatchObject({
      epoch: 'ep',
      seq: 8,
    })
    second.disconnectWs()
  })

  it('joins from the snapshot again after a change made while disconnected', async () => {
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
    const socket = mocks.instances[0] as unknown as FakeWebSocket
    socket.readyState = FakeWebSocket.OPEN
    socket.dispatchEvent(new Event('open'))
    socket.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([0, 0]).buffer }))
    socket.text({ type: 'synced', epoch: 'ep', seq: 3, resumed: false })
    provider.disconnectWs()

    provider.recordsArray.push([new Y.Map<string>([['id', 'offline']])])
    expect(localStorage.getItem('test:unsent')).toBe('1')

    vi.resetModules()
    const reloaded = await import('./yjsProvider')
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(2))
    expect(mocks.sockets[1]).not.toContain('since=')
    reloaded.disconnectWs()
  })

  it('does not resume once the document has lost what the cursor says it holds', async () => {
    const room = new Y.Doc()
    room.getArray<string>('records').push(['held once'])
    localStorage.setItem('test:room-cursor', JSON.stringify({
      epoch: 'ep',
      seq: 5,
      vector: btoa(String.fromCharCode(...Y.encodeStateVector(room))),
    }))
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    // IndexedDB was cleared: nothing to restore.
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
    expect(mocks.sockets[0]).not.toContain('since=')
    expect(localStorage.getItem('test:room-cursor')).toBeNull()
    provider.disconnectWs()
  })

  it('uploads to a Rust server once its stored state stops arriving', async () => {
    vi.useFakeTimers()
    try {
      mocks.sync.backend = 'rust-server'
      const provider = await import('./yjsProvider')
      const offline = new Y.Map<string>()
      provider.recordsArray.push([offline])
      const socket = mocks.instances[0] as unknown as FakeWebSocket
      socket.readyState = FakeWebSocket.OPEN
      socket.dispatchEvent(new Event('open'))
      socket.dispatchEvent(new MessageEvent('message', { data: new Uint8Array([0, 0]).buffer }))
      expect(mocks.sent).toEqual([])

      await vi.advanceTimersByTimeAsync(1_000)
      expect(mocks.sent).toHaveLength(1)
      provider.disconnectWs()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for IndexedDB before working out what the room lacks', async () => {
    const local = deferred<void>()
    mocks.localLoaded = local.promise
    mocks.requestSyncTicket.mockResolvedValue({ kind: 'ticket', url: `${roomUrl}&ticket=one` })
    const provider = await import('./yjsProvider')
    await vi.waitFor(() => expect(mocks.instances).toHaveLength(1))
    const socket = mocks.instances[0] as unknown as FakeWebSocket
    socket.join(new Uint8Array([0, 0]))
    expect(mocks.sent).toEqual([])

    // IndexedDB then loads this device's history: many clients' worth, more
    // than the relay keeps in one update.
    const stored = new Y.Doc()
    for (let i = 0; i < 60; i++) {
      const author = new Y.Doc()
      const record = new Y.Map<string>()
      record.set('description', `history ${i} `.padEnd(4_000, 'x'))
      author.getArray<Y.Map<string>>('records').push([record])
      Y.applyUpdate(stored, Y.encodeStateAsUpdate(author))
    }
    Y.applyUpdate(provider.ydoc, Y.encodeStateAsUpdate(stored), provider.openPersistence())
    local.resolve()

    await vi.waitFor(() => expect(mocks.sent.length).toBeGreaterThan(1))
    const { SYNC_MAX_UPDATE_BYTES } = await import('./initialSyncUpload')
    for (const update of mocks.sent) {
      expect((update as Uint8Array).byteLength).toBeLessThanOrEqual(SYNC_MAX_UPDATE_BYTES)
    }
    const room = new Y.Doc()
    for (const update of mocks.sent) Y.applyUpdate(room, update as Uint8Array)
    expect(room.getArray('records').length).toBe(60)
    provider.disconnectWs()
  })

  it('uploads to a busy Rust server room without waiting for it to go quiet', async () => {
    vi.useFakeTimers()
    try {
      mocks.sync.backend = 'rust-server'
      const provider = await import('./yjsProvider')
      provider.recordsArray.push([new Y.Map<string>()])
      await vi.advanceTimersByTimeAsync(0)
      const socket = mocks.instances[0] as unknown as FakeWebSocket
      socket.readyState = FakeWebSocket.OPEN
      socket.dispatchEvent(new Event('open'))
      for (let i = 0; i < 10; i++) {
        const peer = new Y.Doc()
        peer.getArray<string>('records').push([`edit ${i}`])
        socket.dispatchEvent(
          new MessageEvent('message', { data: Y.encodeStateAsUpdate(peer).slice().buffer })
        )
        await vi.advanceTimersByTimeAsync(500)
      }
      expect(mocks.sent.length).toBeGreaterThan(0)
      provider.disconnectWs()
    } finally {
      vi.useRealTimers()
    }
  })
})

