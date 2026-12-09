import * as Y from 'yjs'

/**
 * Where this device got to in its records room, so the next join can ask the
 * relay for only what was logged since (`since=<epoch>:<seq>`) instead of the
 * whole snapshot -- megabytes, on every page load.
 *
 * `vector` is the room's state vector at that point. A cursor is only good
 * while this document still holds all of it: IndexedDB cleared, or a write to
 * it lost when the page closed, and the document no longer has what the room
 * would skip sending. Such a cursor is ignored and the join starts over.
 */
export interface RoomCursor {
  epoch: string
  seq: number
  /** The room's Yjs state vector there, base64. */
  vector: string
}

function encode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decode(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0))
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

function isRoomCursor(value: unknown): value is RoomCursor {
  if (!value || typeof value !== 'object') return false
  const cursor = value as Record<string, unknown>
  return (
    typeof cursor.epoch === 'string' &&
    cursor.epoch.length > 0 &&
    typeof cursor.seq === 'number' &&
    Number.isSafeInteger(cursor.seq) &&
    cursor.seq >= 0 &&
    typeof cursor.vector === 'string'
  )
}

export function loadRoomCursor(key: string): RoomCursor | null {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(key) ?? 'null')
    return isRoomCursor(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function saveRoomCursor(key: string, cursor: RoomCursor | null) {
  try {
    if (cursor) storage()?.setItem(key, JSON.stringify(cursor))
    else storage()?.removeItem(key)
  } catch {
    // Only a shortcut: without it the next join reads the whole room.
  }
}

export function roomCursor(epoch: string, seq: number, vector: Uint8Array): RoomCursor {
  return { epoch, seq, vector: encode(vector) }
}

/** Whether `doc` holds everything the room had at `cursor`. */
export function coveredBy(doc: Y.Doc, cursor: RoomCursor): boolean {
  let room: Map<number, number>
  try {
    room = Y.decodeStateVector(decode(cursor.vector))
  } catch {
    return false
  }
  const local = Y.decodeStateVector(Y.encodeStateVector(doc))
  for (const [client, clock] of room) {
    if ((local.get(client) ?? 0) < clock) return false
  }
  return true
}

/** The room's state vector once `frames` are added to what `cursor` had. */
export function advancedVector(cursor: RoomCursor, frames: readonly Uint8Array[]): Uint8Array {
  const clocks = Y.decodeStateVector(decode(cursor.vector))
  for (const frame of frames) {
    let vector: Map<number, number>
    try {
      vector = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(frame))
    } catch {
      continue
    }
    for (const [client, clock] of vector) {
      clocks.set(client, Math.max(clocks.get(client) ?? 0, clock))
    }
  }
  return Y.encodeStateVector(clocks)
}

export function sinceParam(cursor: RoomCursor): string {
  return `${cursor.epoch}:${cursor.seq}`
}

/**
 * Local changes the room may not have: made while no socket was open, or too
 * large for the relay to take as they were sent. Only a full join compares
 * the whole document with the room and uploads what it lacks, so while this
 * is set the next join does not resume. Shared by every tab, as their
 * IndexedDB is.
 */
export function loadUnsent(key: string): boolean {
  return storage()?.getItem(key) === '1'
}

export function saveUnsent(key: string, unsent: boolean) {
  try {
    if (unsent) storage()?.setItem(key, '1')
    else storage()?.removeItem(key)
  } catch {
    // Unable to remember it: the next join may resume and leave these
    // changes local until a later full join.
  }
}
