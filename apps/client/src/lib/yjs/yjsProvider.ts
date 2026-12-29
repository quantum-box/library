import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import {
  appKitConfig,
  buildRecordsRoomId,
  resolveBrowserSyncWebsocketUrl,
} from '../../app/kitConfig.js'
import { authStorageKey, loadStoredAuthIdentity } from '../auth'
import { requestSyncTicket } from './syncTicket'
import { SnapshotChunks } from './snapshotChunks'
import {
  mergeJoinFrames,
  missingUpdates,
  SYNC_MAX_UPDATE_BYTES,
  uploadSignature,
} from './initialSyncUpload'
import {
  advancedVector,
  coveredBy,
  loadRoomCursor,
  loadUnsent,
  roomCursor,
  saveRoomCursor,
  saveUnsent,
  sinceParam,
  type RoomCursor,
} from './roomCursor'
import { isPublicRoutePathname } from '../publicRoutePath'

// ---------------------------------------------------------------------------
// Y.Doc singleton
// ---------------------------------------------------------------------------

export const ydoc = new Y.Doc()
export const recordsArray = ydoc.getArray<Y.Map<string>>(appKitConfig.sync.yjsArrayName)
export const databasesArray = ydoc.getArray<Y.Map<string>>(appKitConfig.sync.databasesArrayName)
export const databaseViewsArray = ydoc.getArray<Y.Map<string>>(
  appKitConfig.sync.databaseViewsArrayName
)
export const workflowCanvasesMap = ydoc.getMap<string>(
  appKitConfig.sync.workflowCanvasesMapName
)
export const attachmentsArray = ydoc.getArray<Y.Map<string>>(appKitConfig.attachments.yjsArrayName)

// ---------------------------------------------------------------------------
// IndexedDB persistence
// ---------------------------------------------------------------------------

export const persistence = new IndexeddbPersistence(appKitConfig.sync.persistenceKey, ydoc)

/** Resolves when the local IndexedDB state has been loaded into the Y.Doc. */
export const idbSynced: Promise<void> = new Promise((resolve) => {
  persistence.once('synced', () => resolve())
})

/** Whether `idbSynced` has resolved, for code that cannot wait on it. */
let localDocLoaded = false
void idbSynced.then(() => {
  localDocLoaded = true
})

// ---------------------------------------------------------------------------
// Connection status
// ---------------------------------------------------------------------------

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected'
export interface SyncPresence {
  onlineCount: number
}

type StatusListener = (status: ConnectionStatus) => void
type PresenceListener = (presence: SyncPresence) => void

let _status: ConnectionStatus = 'disconnected'
let _presence: SyncPresence = { onlineCount: 0 }
const _listeners = new Set<StatusListener>()
const _presenceListeners = new Set<PresenceListener>()

function setStatus(s: ConnectionStatus) {
  if (s === _status) return
  _status = s
  _listeners.forEach((fn) => fn(s))
}

function setPresence(presence: SyncPresence) {
  if (presence.onlineCount === _presence.onlineCount) return
  _presence = presence
  _presenceListeners.forEach((fn) => fn(presence))
}

export const connectionStatus = {
  get value() {
    return _status
  },
  subscribe(fn: StatusListener) {
    _listeners.add(fn)
    return () => {
      _listeners.delete(fn)
    }
  },
}

export const syncPresence = {
  get value() {
    return _presence
  },
  subscribe(fn: PresenceListener) {
    _presenceListeners.add(fn)
    return () => {
      _presenceListeners.delete(fn)
    }
  },
}

// ---------------------------------------------------------------------------
// Photon Live: WebSocket realtime UX sync
//
// This module keeps the shared UI feeling live through Yjs updates, presence,
// IndexedDB hydration, and reconnect behavior. It is deliberately separate
// from Photon Engine, which owns durable mutation logs and push/pull sync.
// ---------------------------------------------------------------------------

const WS_REMOTE = 'ws-remote'

let ws: WebSocket | null = null
let awaitingRoomReplay = false
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let backoff = 1000
const MAX_BACKOFF = 30_000
/** How long a join to the Rust server waits for more stored state before uploading the rest. */
const INITIAL_SYNC_QUIET_MS = 1_000
/**
 * The latest a join to the Rust server uploads, counted from its first frame.
 * Edits relayed from other clients keep arriving after the stored state, so
 * waiting for a lull alone could put the upload off for as long as the room
 * is busy.
 */
const INITIAL_SYNC_MAX_WAIT_MS = 3_000
let disposed = false
/** True while this page is frozen or hidden and has given up its socket. */
let suspended = false
/**
 * Counts connection attempts. A ticket request that resolves after a newer
 * attempt started, or after the page gave up its socket, is dropped.
 */
let attempt = 0
let ticketPending = false
/**
 * A page opened on a public reader route holds off on the records room until
 * the workspace mounts (`startWorkspaceSync`). The reader shows nothing from
 * it, and joining makes the main thread apply the whole room while the reader
 * is still fetching what it does show — seconds on a large workspace.
 */
let awaitingWorkspace = isPublicRoutePathname(window.location.pathname)

function getWsUrl(): string | undefined {
  return resolveBrowserSyncWebsocketUrl(
    appKitConfig.sync.websocketUrl,
    appKitConfig.sync.websocketPath,
  )
}

/**
 * Whether the stored session is the user this page's records room is named
 * after. The room is fixed when the page loads; after a sign-out, or a sign-in
 * as someone else without a reload, it is no longer this session's to use.
 */
function sessionOwnsRoom(): boolean {
  const roomId = appKitConfig.sync.recordsRoomId
  return Boolean(roomId) && buildRecordsRoomId(
    appKitConfig.sync.workspaceScope,
    loadStoredAuthIdentity()?.userId,
  ) === roomId
}

/** Gives up the socket and any attempt in flight, without reconnecting. */
function releaseSocket() {
  attempt += 1
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  ydoc.off('update', onDocUpdate)
  const socket = ws
  ws = null
  socket?.close()
  setStatus('disconnected')
  setPresence({ onlineCount: 0 })
}

function scheduleReconnect() {
  if (
    disposed ||
    suspended ||
    reconnectTimer ||
    ticketPending ||
    !getWsUrl() ||
    ws?.readyState === WebSocket.OPEN ||
    ws?.readyState === WebSocket.CONNECTING
  ) return

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectWs()
  }, backoff)
  backoff = Math.min(backoff * 2, MAX_BACKOFF)
}

/**
 * Send local Y.Doc updates to the server. Skipped: updates from the room, and
 * IndexedDB loading this device's history -- one update as large as the whole
 * history, which the relay would drop; the join upload sends that part in
 * pieces it keeps.
 */
function onDocUpdate(update: Uint8Array, origin: unknown) {
  if (origin === WS_REMOTE || origin === persistence) return
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(update)
  }
}

const roomCursorKey = `${appKitConfig.sync.persistenceKey}:room-cursor`
const unsentKey = `${appKitConfig.sync.persistenceKey}:unsent`

/**
 * The relay accepts the socket before replay. If replay fails, a send on
 * that open socket may never reach storage. Remember edits from this window
 * like offline or oversized ones until a full join compares both documents.
 */
ydoc.on('update', (update: Uint8Array, origin: unknown) => {
  if (origin === WS_REMOTE || origin === persistence) return
  if (!awaitingRoomReplay && ws?.readyState === WebSocket.OPEN && update.byteLength <= SYNC_MAX_UPDATE_BYTES) return
  saveUnsent(unsentKey, true)
})

/**
 * Where to resume the room from, if anywhere: a cursor this document still
 * covers, and no local change the room may lack. Decided once IndexedDB has
 * loaded -- before that the document covers nothing.
 */
function resumableCursor(): RoomCursor | null {
  if (!localDocLoaded || loadUnsent(unsentKey)) return null
  const cursor = loadRoomCursor(roomCursorKey)
  if (cursor && coveredBy(ydoc, cursor)) return cursor
  saveRoomCursor(roomCursorKey, null)
  return null
}

function withSince(wsUrl: string, cursor: RoomCursor | null): string {
  if (!cursor) return wsUrl
  try {
    const url = new URL(wsUrl)
    url.searchParams.set('since', sinceParam(cursor))
    return url.toString()
  } catch {
    return wsUrl
  }
}

/** Set by `initialSyncReady`: the room's join finished, frames or not. */
let noteRoomJoined: () => void = () => {}

/** Joins the records room on behalf of the signed-in workspace. */
export function startWorkspaceSync() {
  awaitingWorkspace = false
  connectWs()
}

/**
 * The last join whose missing part could not be sent at all, by
 * `uploadSignature`. Kept across reloads: a document holding more than the
 * relay accepts would otherwise spend the same second working that out on
 * every page load, and send nothing each time.
 */
const futileUploadKey = `${appKitConfig.sync.persistenceKey}:futile-upload`

function loadFutileUpload(): string | null {
  try {
    return globalThis.localStorage?.getItem(futileUploadKey) ?? null
  } catch {
    return null
  }
}

/** `tooLargeKey`s the last join found too long for the relay. */
const tooLargeUploadsKey = `${appKitConfig.sync.persistenceKey}:too-large-uploads`

function loadTooLargeUploads(): Set<string> {
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage?.getItem(tooLargeUploadsKey) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter((key) => typeof key === 'string') : [])
  } catch {
    return new Set()
  }
}

function saveTooLargeUploads(keys: string[]) {
  try {
    if (keys.length > 0) globalThis.localStorage?.setItem(tooLargeUploadsKey, JSON.stringify(keys))
    else globalThis.localStorage?.removeItem(tooLargeUploadsKey)
  } catch {
    // Only a cache, as above.
  }
}

function saveFutileUpload(signature: string | null) {
  try {
    if (signature) globalThis.localStorage?.setItem(futileUploadKey, signature)
    else globalThis.localStorage?.removeItem(futileUploadKey)
  } catch {
    // Only a cache: the next join works the answer out again.
  }
}

export function connectWs() {
  if (awaitingWorkspace || disposed || suspended || ticketPending) return
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return
  }

  // No room without a signed-in user: the relay admits each user only to
  // the records room named after them.
  const roomUrl = sessionOwnsRoom() ? getWsUrl() : undefined
  if (!roomUrl) {
    setStatus('disconnected')
    setPresence({ onlineCount: 0 })
    return
  }

  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  setStatus('connecting')
  // Only the Cloudflare relay asks for a ticket. A Rust server (local and
  // on-prem) serves `/ws` itself, without `/ws/ticket`.
  if (appKitConfig.sync.backend !== 'cloudflare-durable-object') {
    openSocket(roomUrl)
    return
  }
  const current = ++attempt
  ticketPending = true
  void requestSyncTicket(roomUrl).then((result) => {
    ticketPending = false
    if (disposed || suspended) return
    // The page was hidden and shown again while this was in flight; the
    // `pageshow` reconnect was skipped for it, so start over now.
    if (current !== attempt) {
      connectWs()
      return
    }
    if (result.kind === 'ticket') {
      // Whether to resume depends on what this document holds, so with a
      // cursor to try, the socket waits for IndexedDB; without one there is
      // nothing to wait for.
      if (localDocLoaded || !loadRoomCursor(roomCursorKey) || loadUnsent(unsentKey)) {
        const cursor = resumableCursor()
        openSocket(withSince(result.url, cursor), cursor)
        return
      }
      void idbSynced.then(() => {
        if (disposed || suspended || current !== attempt) return
        const cursor = resumableCursor()
        openSocket(withSince(result.url, cursor), cursor)
      })
      return
    }
    setStatus('disconnected')
    setPresence({ onlineCount: 0 })
    // Signed out: nothing to retry with until the page has a session again
    // (`library-auth-change`, `online` and `pageshow` try again). Refused:
    // the token may refresh, but not soon, so wait the longest interval.
    if (result.kind === 'signed-out') return
    if (result.kind === 'refused') backoff = MAX_BACKOFF
    scheduleReconnect()
  })
}

function openSocket(wsUrl: string, resumeFrom: RoomCursor | null = null) {
  let socket: WebSocket
  try {
    socket = new WebSocket(wsUrl)
  } catch {
    setStatus('disconnected')
    setPresence({ onlineCount: 0 })
    scheduleReconnect()
    return
  }
  socket.binaryType = 'arraybuffer'
  ws = socket

  // The room as this socket received it. The relay sends its stored state as
  // it is on join and then a `synced` frame; once that has arrived, what the
  // room lacks is known and only that is sent, instead of the whole document.
  let roomCopy: Y.Doc | null = new Y.Doc()
  let uploadTimer: ReturnType<typeof setTimeout> | null = null
  let firstFrameAt: number | null = null
  let waitingForLocal = false
  // The Cloudflare relay accepts the socket before it reads storage, so an
  // update relayed from another client or presence from a peer leaving can
  // come first; neither a lull nor presence marks the end there, only its
  // `synced` frame. A relay without it sends nothing more, which is safe. The
  // Rust server sends no `synced` and is taken to be done once frames stop.
  const finishesOnSynced = appKitConfig.sync.backend === 'cloudflare-durable-object'
  awaitingRoomReplay = finishesOnSynced
  // What the room sends before `synced`, applied together when it ends: see
  // `mergeJoinFrames`. Null once applied, and for a relay without `synced`.
  let joinFrames: Uint8Array[] | null = finishesOnSynced ? [] : null
  let chunks: SnapshotChunks | null = null

  const applyRoomFrame = (data: Uint8Array) => {
    try {
      Y.applyUpdate(ydoc, data, WS_REMOTE)
    } catch (error) {
      // The room sends its stored log as it is, and cannot fully check each
      // row against the document without rebuilding it. One this document
      // rejects is skipped; the rest of the room still arrives.
      console.warn('[yjs] skipped an update the document rejected', error)
    }
    if (!roomCopy) return
    try {
      Y.applyUpdate(roomCopy, data)
    } catch {
      // Rejected above as well; the room copy skips it the same way.
    }
  }

  const applyJoin = (frames: Uint8Array[]) => {
    const merged = mergeJoinFrames(frames)
    if (merged.length === 1 && frames.length > 1) {
      try {
        Y.applyUpdate(ydoc, merged[0], WS_REMOTE)
        if (roomCopy) Y.applyUpdate(roomCopy, merged[0])
        return
      } catch {
        // One frame the document rejects spoils the merged update; apply
        // them one at a time, so only that frame is skipped. Yjs ignores
        // what the merged update already applied.
      }
    }
    for (const frame of frames) applyRoomFrame(frame)
  }

  const uploadMissing = () => {
    if (uploadTimer) {
      clearTimeout(uploadTimer)
      uploadTimer = null
    }
    // Compared against a document IndexedDB has not loaded yet, the whole
    // local history would look missing later and go out as one update the
    // relay drops. Keep collecting the room until it has.
    if (!localDocLoaded) {
      if (!waitingForLocal) {
        waitingForLocal = true
        void idbSynced.then(uploadMissing)
      }
      return
    }
    const room = roomCopy
    roomCopy = null
    if (!room || ws !== socket || socket.readyState !== WebSocket.OPEN) return
    const signature = uploadSignature(ydoc, room)
    // The whole document is compared with the room now: whatever it lacks is
    // sent below, or is too large to send at all.
    saveUnsent(unsentKey, false)
    if (signature === loadFutileUpload()) {
      room.destroy()
      return
    }
    const { updates, skippedClients, tooLarge } = missingUpdates(
      ydoc,
      room,
      undefined,
      loadTooLargeUploads(),
    )
    room.destroy()
    for (const update of updates) socket.send(update)
    // Only this join's: a part the room has since received, or that changed,
    // drops out instead of piling up.
    saveTooLargeUploads(tooLarge)
    saveFutileUpload(
      updates.length === 0 && skippedClients.length > 0 ? signature : null
    )
    if (skippedClients.length > 0) {
      console.warn(
        `[yjs] ${skippedClients.length} client(s) hold a single entry larger than the sync relay accepts; their history from there stays local`
      )
    }
  }

  socket.addEventListener('open', () => {
    if (ws !== socket) {
      socket.close()
      return
    }
    // Cloudflare accepts before replay. An upgrade followed by a storage
    // failure must keep backing off until this room has actually synced.
    if (!finishesOnSynced) backoff = 1000
    setStatus('connected')
    ydoc.off('update', onDocUpdate)
    ydoc.on('update', onDocUpdate)
  })

  const handleClose = () => {
    if (uploadTimer) {
      clearTimeout(uploadTimer)
      uploadTimer = null
    }
    joinFrames = null
    chunks = null
    roomCopy?.destroy()
    roomCopy = null
    if (ws !== socket) return

    ydoc.off('update', onDocUpdate)
    ws = null
    setStatus('disconnected')
    setPresence({ onlineCount: 0 })
    scheduleReconnect()
  }
  socket.addEventListener('close', handleClose)

  const rejectReplay = () => {
    // A late close from this socket must not schedule a second retry.
    handleClose()
    socket.close()
  }

  socket.addEventListener('message', (event) => {
    if (ws !== socket) return

    if (typeof event.data === 'string') {
      if (chunks?.expectingBinary) return rejectReplay()
      try {
        const message = JSON.parse(event.data) as {
          type?: string
          onlineCount?: number
          epoch?: unknown
          seq?: unknown
          resumed?: unknown
          offset?: unknown
          length?: unknown
          total?: unknown
        }
        if (message.type === 'sync-error' && joinFrames) return rejectReplay()
        if (message.type === 'snapshot-chunk' && joinFrames) {
          chunks ??= new SnapshotChunks()
          if (!chunks.mark(message.offset, message.length, message.total)) return rejectReplay()
          return
        }
        if (message.type === 'synced') {
          if (chunks?.incomplete) return rejectReplay()
          chunks = null
          const frames = joinFrames ?? []
          joinFrames = null
          applyJoin(frames)
          awaitingRoomReplay = false
          backoff = 1000
          noteRoomJoined()
          const epoch = typeof message.epoch === 'string' ? message.epoch : null
          const seq = typeof message.seq === 'number' ? message.seq : null
          if (message.resumed === true && resumeFrom) {
            // Only the delta arrived, so there is no complete room copy.
            // Preserve the unsent flag for any edits made during replay.
            roomCopy?.destroy()
            roomCopy = null
            saveRoomCursor(
              roomCursorKey,
              epoch && seq !== null
                ? roomCursor(epoch, seq, advancedVector(resumeFrom, frames))
                : null,
            )
            return
          }
          saveRoomCursor(
            roomCursorKey,
            epoch && seq !== null && roomCopy
              ? roomCursor(epoch, seq, Y.encodeStateVector(roomCopy))
              : null,
          )
          if (roomCopy) uploadMissing()
          return
        }
        if (message.type === 'presence' && typeof message.onlineCount === 'number') {
          setPresence({ onlineCount: message.onlineCount })
        }
      } catch {
        // Ignore non-protocol text messages.
      }
      return
    }

    const data = new Uint8Array(event.data as ArrayBuffer)
    if (joinFrames) {
      if (chunks?.expectingBinary) {
        try {
          const snapshot = chunks.append(data)
          if (snapshot) joinFrames.push(snapshot)
        } catch {
          rejectReplay()
        }
      } else {
        joinFrames.push(data)
      }
      return
    }
    applyRoomFrame(data)

    if (roomCopy) {
      if (!finishesOnSynced) {
        const now = Date.now()
        firstFrameAt ??= now
        if (uploadTimer) clearTimeout(uploadTimer)
        uploadTimer = setTimeout(
          uploadMissing,
          Math.max(0, Math.min(INITIAL_SYNC_QUIET_MS, firstFrameAt + INITIAL_SYNC_MAX_WAIT_MS - now))
        )
      }
    }
  })

  socket.addEventListener('error', () => {
    // The 'close' event will fire after 'error', so reconnect is handled there.
  })
}

export function disconnectWs() {
  disposed = true
  attempt += 1
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  ydoc.off('update', onDocUpdate)
  if (ws) {
    ws.close()
    ws = null
  }
  setStatus('disconnected')
  setPresence({ onlineCount: 0 })
  window.removeEventListener('online', connectWs)
  window.removeEventListener('library-auth-change', handleAuthChange)
  window.removeEventListener('storage', handleStorage)
}

// ---------------------------------------------------------------------------
// Initial sync ready
// ---------------------------------------------------------------------------

/**
 * Resolves once:
 *  1. IndexedDB has been loaded, AND
 *  2. Either the first WebSocket message has been received, or 2 s elapsed
 *     (to support the offline-first case where the server is unreachable).
 */
export const initialSyncReady: Promise<void> = new Promise((resolve) => {
  let idbDone = false
  let wsDone = false
  let resolved = false

  function tryResolve() {
    if (resolved) return
    if (idbDone && wsDone) {
      resolved = true
      resolve()
    }
  }

  idbSynced.then(() => {
    idbDone = true
    tryResolve()

    // If WS hasn't delivered anything in 2 s, proceed anyway (offline)
    setTimeout(() => {
      wsDone = true
      tryResolve()
    }, 2000)
  })

  // A resumed join can bring nothing new: its end counts as well.
  noteRoomJoined = () => {
    wsDone = true
    tryResolve()
  }

  // Mark WS done as soon as the first message is applied
  const handler = (_update: Uint8Array, origin: unknown) => {
    if (origin === WS_REMOTE) {
      wsDone = true
      ydoc.off('update', handler)
      tryResolve()
    }
  }
  ydoc.on('update', handler)
})

// ---------------------------------------------------------------------------
// Auto-connect
// ---------------------------------------------------------------------------

/**
 * Hand the socket back when this page stops running.
 *
 * A page that is frozen into the back/forward cache -- on a phone, simply
 * switching away from the tab -- keeps its socket handle on both ends while
 * nothing can travel over it. The room counts this page as present until the
 * runtime eventually notices, which is how a workspace ends up reporting more
 * people online than are actually there. Closing deliberately makes the room
 * see the departure immediately, and `pageshow` reconnects a page that
 * returns.
 */
function handlePageHide(event: PageTransitionEvent) {
  suspended = true
  releaseSocket()
  // A page that is not being cached is not coming back to this module.
  if (!event.persisted) disposed = true
}

function handlePageShow(event: PageTransitionEvent) {
  if (!event.persisted || disposed) return
  suspended = false
  backoff = 1000
  connectWs()
}

/**
 * A session that ends -- signed out, expired, or replaced by another account
 * without a reload -- closes the room at once, so it stops sending and
 * receiving the user's records. A session that comes back (a refresh that
 * succeeds after a transient failure, or signing in again) connects now
 * instead of waiting for an unrelated `online` or `pageshow`.
 */
function handleAuthChange() {
  if (!sessionOwnsRoom()) {
    releaseSocket()
    return
  }
  backoff = 1000
  connectWs()
}

/**
 * Another tab signing out or in changes the shared session too, but only
 * that tab gets `library-auth-change`; this one sees the storage write.
 * `key` is null when storage was cleared outright.
 */
function handleStorage(event: StorageEvent) {
  if (event.key === authStorageKey || event.key === null) handleAuthChange()
}

window.addEventListener('online', connectWs)
window.addEventListener('library-auth-change', handleAuthChange)
window.addEventListener('storage', handleStorage)
window.addEventListener('pagehide', handlePageHide)
window.addEventListener('pageshow', handlePageShow)
connectWs()
