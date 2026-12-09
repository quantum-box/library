import * as Y from 'yjs'

/**
 * The largest update the sync relay keeps. Mirrors `MAX_UPDATE` in
 * `workers/sync/src/model.rs`: anything longer is neither logged nor relayed,
 * silently.
 */
export const SYNC_MAX_UPDATE_BYTES = 128 * 1024 - 4096

export interface InitialSyncUpload {
  /** Updates to send, in order. Each is at most `maxBytes` long. */
  updates: Uint8Array[]
  /** Clients whose missing part alone is longer than `maxBytes`; not sent. */
  skippedClients: number[]
  /**
   * Nothing was sent, so deletions this document has that the room lacks (if
   * any) stay local. Every update carries the whole delete set and a delete
   * set cannot be split, so a delete set longer than `maxBytes` ends here.
   */
  deletionsSkipped: boolean
  /**
   * `tooLargeKey` of each skipped client: pass them back as `knownTooLarge`
   * on the next join and those clients are not encoded again.
   */
  tooLarge: string[]
}

/**
 * A client's missing part, by who it is and the range the room lacks. The
 * same range is the same update, so one found too long stays too long.
 */
export function tooLargeKey(client: number, roomClock: number, localClock: number): string {
  return `${client}:${roomClock}:${localClock}`
}

/**
 * What `local` holds that `room` does not, cut into updates the relay keeps.
 *
 * On join the client used to send its whole document, twice. The relay drops
 * anything over `SYNC_MAX_UPDATE_BYTES`, and a document that had lived in the
 * old shared room was ~1 MB, so every join uploaded ~2 MB that was thrown
 * away, and the views and canvases in it never reached the user's room.
 *
 * `room` is the room's state as this client received it. Nothing is sent when
 * the room already has everything, deletions included. A diff too long for one
 * update is split per client; a client whose part alone is too long is
 * reported in `skippedClients` instead of being sent and dropped.
 *
 * Encoding a part costs as much as the document is large, and a document
 * holding history the relay can never take used to spend over a second on
 * every join finding that out again. `knownTooLarge` lists the parts an
 * earlier join found too long (see `tooLarge`); they are skipped unencoded.
 */
export function missingUpdates(
  local: Y.Doc,
  room: Y.Doc,
  maxBytes = SYNC_MAX_UPDATE_BYTES,
  knownTooLarge: ReadonlySet<string> = new Set(),
): InitialSyncUpload {
  if (Y.equalSnapshots(Y.snapshot(local), Y.snapshot(room))) {
    return { updates: [], skippedClients: [], deletionsSkipped: false, tooLarge: [] }
  }

  const roomVector = Y.encodeStateVector(room)
  const localClocks = Y.decodeStateVector(Y.encodeStateVector(local))
  const roomClocks = Y.decodeStateVector(roomVector)
  const foundTooLarge = (client: number, clock: number) =>
    knownTooLarge.has(tooLargeKey(client, roomClocks.get(client) ?? 0, clock))
  // A part known to be too long makes the whole diff too long as well.
  if (![...localClocks].some(([client, clock]) => foundTooLarge(client, clock))) {
    const whole = Y.encodeStateAsUpdate(local, roomVector)
    if (whole.byteLength <= maxBytes) {
      return { updates: [whole], skippedClients: [], deletionsSkipped: false, tooLarge: [] }
    }
  }

  const updates: Uint8Array[] = []
  const skippedClients: number[] = []
  const tooLarge: string[] = []
  for (const [client, clock] of localClocks) {
    const known = roomClocks.get(client) ?? 0
    if (clock <= known) continue
    if (knownTooLarge.has(tooLargeKey(client, known, clock))) {
      skippedClients.push(client)
      tooLarge.push(tooLargeKey(client, known, clock))
      continue
    }
    // Every other client counts as already sent, so the update carries only
    // this client's missing items (and the document's delete set).
    const target = new Map(localClocks)
    target.set(client, known)
    const part = Y.encodeStateAsUpdate(local, Y.encodeStateVector(target))
    if (part.byteLength <= maxBytes) {
      updates.push(part)
    } else {
      skippedClients.push(client)
      tooLarge.push(tooLargeKey(client, known, clock))
    }
  }
  // Each update carries the whole delete set, so deletions reach the room
  // with any update sent. With none sent, they do not -- including when the
  // difference is deletions only, which advance no client's clock.
  return { updates, skippedClients, deletionsSkipped: updates.length === 0, tooLarge }
}

/**
 * The frames a room sent on join, as few updates as Yjs allows.
 *
 * A room whose snapshot references items it never received keeps them
 * pending in every document that applies it, and Yjs retries every pending
 * item on each `applyUpdate`. Applied one by one, a join of N frames paid that
 * retry N times on the main thread -- tens of milliseconds a frame for a large
 * room, seconds for an uncompacted log. Merged, it is paid once. A frame the
 * merge cannot read is not worth losing the rest over: the frames go back as
 * they came, to be applied (and rejected) one at a time as before.
 */
export function mergeJoinFrames(frames: readonly Uint8Array[]): Uint8Array[] {
  if (frames.length < 2) return [...frames]
  try {
    return [Y.mergeUpdates(frames as Uint8Array[])]
  } catch {
    return [...frames]
  }
}

function deletedLength(doc: Y.Doc): number {
  let length = 0
  for (const items of Y.snapshot(doc).ds.clients.values()) {
    for (const item of items) length += item.len
  }
  return length
}

/**
 * What decides `missingUpdates` for this pair: both state vectors and how much
 * each has deleted. Equal signatures give the same answer, so an answer that
 * could send nothing need not be worked out again -- for a document whose
 * missing part is too long for the relay, that is over a second each join.
 * Cheap to take: no update is encoded.
 */
export function uploadSignature(local: Y.Doc, room: Y.Doc): string {
  const parts = [
    Y.encodeStateVector(local),
    Y.encodeStateVector(room),
    Uint8Array.from(String(deletedLength(local)), (c) => c.charCodeAt(0)),
    Uint8Array.from(String(deletedLength(room)), (c) => c.charCodeAt(0)),
  ]
  // Two FNV-1a passes with different offsets: a short key, kept per room.
  let a = 0x811c9dc5
  let b = 0x01000193
  for (const part of parts) {
    for (const byte of [...part, 0xff]) {
      a = Math.imul(a ^ byte, 0x01000193) >>> 0
      b = Math.imul(b ^ byte, 0x811c9dc5) >>> 0
    }
  }
  return `${a.toString(36)}.${b.toString(36)}`
}
