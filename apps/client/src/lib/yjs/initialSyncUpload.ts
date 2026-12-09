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
  /**
   * Clients whose history holds a single struct longer than `maxBytes` that
   * cannot be cut (one binary, embed or nested type): sent up to that struct,
   * and no further.
   */
  skippedClients: number[]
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
 * the room already has everything, deletions included. A diff that fits is
 * sent as one update. One that does not is cut into consecutive clock ranges
 * of each client, each its own update, followed by the deletions the room
 * lacks, also cut to fit. Applied in order, they leave the room with the whole
 * document and nothing pending.
 *
 * A struct that cannot be cut and is longer than `maxBytes` on its own stops
 * its client there: reported in `skippedClients`. `knownTooLarge` lists the
 * parts an earlier join found so (see `tooLarge`); they are skipped unencoded.
 */
export function missingUpdates(
  local: Y.Doc,
  room: Y.Doc,
  maxBytes = SYNC_MAX_UPDATE_BYTES,
  knownTooLarge: ReadonlySet<string> = new Set(),
): InitialSyncUpload {
  if (Y.equalSnapshots(Y.snapshot(local), Y.snapshot(room))) {
    return { updates: [], skippedClients: [], tooLarge: [] }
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
      return { updates: [whole], skippedClients: [], tooLarge: [] }
    }
  }

  const updates: Uint8Array[] = []
  const skippedClients: number[] = []
  const tooLarge: string[] = []
  // Higher client ids first, as Yjs writes them: fewer conflicts to resolve.
  const clients = [...localClocks].sort(([a], [b]) => b - a)
  for (const [client, clock] of clients) {
    const known = roomClocks.get(client) ?? 0
    if (clock <= known) continue
    const key = tooLargeKey(client, known, clock)
    if (knownTooLarge.has(key)) {
      skippedClients.push(client)
      tooLarge.push(key)
      continue
    }
    const structs = local.store.clients.get(client) ?? []
    const complete = clientRanges(client, structs, known, clock, maxBytes, updates)
    if (!complete) {
      skippedClients.push(client)
      tooLarge.push(key)
    }
  }
  updates.push(
    ...deleteSetUpdates(
      subtractDeleteSet(
        Y.createDeleteSetFromStructStore(local.store),
        Y.createDeleteSetFromStructStore(room.store),
      ),
      maxBytes,
    ),
  )
  return { updates, skippedClients, tooLarge }
}

type Struct = Y.Item | Y.GC
interface DeleteItem {
  clock: number
  len: number
}
type DeleteSet = { clients: Map<number, DeleteItem[]> }

function writeVarUint(out: number[], value: number) {
  let n = value
  while (n > 0x7f) {
    out.push(0x80 | (n & 0x7f))
    n = Math.floor(n / 128)
  }
  out.push(n)
}

function varUintLength(value: number): number {
  const out: number[] = []
  writeVarUint(out, value)
  return out.length
}

/** A struct's clocks `[from, to)` in Yjs v1, as `UpdateEncoderV1` writes it. */
function encodeStruct(struct: Struct, from: number, to: number): Uint8Array {
  const start = struct.id.clock
  const end = start + struct.length
  const encoder = new Y.UpdateEncoderV1()
  if (to === end) {
    struct.write(encoder, from - start)
  } else if (struct instanceof Y.GC) {
    new Y.GC(Y.createID(struct.id.client, from), to - from).write(encoder, 0)
  } else {
    let content = struct.content.copy()
    if (from > start) content = content.splice(from - start)
    content.splice(to - from)
    const origin = from > start ? Y.createID(struct.id.client, from - 1) : struct.origin
    new Y.Item(
      Y.createID(struct.id.client, from),
      null,
      origin,
      null,
      struct.rightOrigin,
      struct.parent,
      struct.parentSub,
      content,
    ).write(encoder, 0)
  }
  return encoder.toUint8Array()
}

/**
 * Whether a struct can end at `cut`: Yjs cuts strings, deleted runs and
 * JSON/any arrays; a string never between the halves of a surrogate pair,
 * which Yjs would replace and so change.
 */
function canCut(struct: Struct, cut: number): boolean {
  if (struct instanceof Y.GC) return true
  const { content } = struct
  if (content instanceof Y.ContentString) {
    const code = content.str.charCodeAt(cut - struct.id.clock - 1)
    return !(code >= 0xd800 && code <= 0xdbff)
  }
  return (
    content instanceof Y.ContentDeleted ||
    content instanceof Y.ContentAny ||
    content instanceof Y.ContentJSON
  )
}

function rangeUpdate(client: number, from: number, pieces: Uint8Array[]): Uint8Array {
  const head: number[] = []
  writeVarUint(head, 1)
  writeVarUint(head, pieces.length)
  writeVarUint(head, client)
  writeVarUint(head, from)
  const length = head.length + pieces.reduce((sum, p) => sum + p.byteLength, 0) + 1
  const update = new Uint8Array(length)
  update.set(head, 0)
  let at = head.length
  for (const piece of pieces) {
    update.set(piece, at)
    at += piece.byteLength
  }
  update[at] = 0 // an empty delete set
  return update
}

/**
 * Cut `client`'s clocks `[from, to)` into consecutive updates no longer than
 * `maxBytes`, pushed onto `out`. False when a struct that cannot be cut is too
 * long alone: the ranges before it are pushed, nothing after.
 */
function clientRanges(
  client: number,
  structs: readonly Struct[],
  from: number,
  to: number,
  maxBytes: number,
  out: Uint8Array[],
): boolean {
  // Header (1 client, struct count, client, clock) and the empty delete set.
  const budget = maxBytes - (1 + 5 + varUintLength(client) + varUintLength(to) + 1)
  let pieces: Uint8Array[] = []
  let used = 0
  let rangeStart = from
  let clock = from
  const flush = () => {
    if (pieces.length > 0) out.push(rangeUpdate(client, rangeStart, pieces))
    pieces = []
    used = 0
    rangeStart = clock
  }
  let index = Y.findIndexSS(structs as Struct[], from)
  while (clock < to) {
    const struct = structs[index]
    const end = Math.min(struct.id.clock + struct.length, to)
    let piece = encodeStruct(struct, clock, end)
    let cut = end
    if (used + piece.byteLength > budget && pieces.length > 0) {
      flush()
    }
    // Too long even alone: cut it, shrinking until the head fits.
    while (piece.byteLength > budget) {
      let next = clock + Math.floor(((cut - clock) * budget) / piece.byteLength)
      if (next >= cut) next = cut - 1
      while (next > clock && !canCut(struct, next)) next -= 1
      if (next <= clock || !canCut(struct, next)) {
        flush()
        return false
      }
      cut = next
      piece = encodeStruct(struct, clock, cut)
    }
    pieces.push(piece)
    used += piece.byteLength
    clock = cut
    if (cut === end) index += 1
  }
  flush()
  return true
}

/** What `local` has deleted that `room` has not. Both sorted and merged. */
function subtractDeleteSet(local: DeleteSet, room: DeleteSet): DeleteSet {
  const clients = new Map<number, DeleteItem[]>()
  for (const [client, items] of local.clients) {
    const known = room.clients.get(client) ?? []
    const left: DeleteItem[] = []
    let k = 0
    for (const item of items) {
      let clock = item.clock
      const end = item.clock + item.len
      while (clock < end) {
        while (k < known.length && known[k].clock + known[k].len <= clock) k += 1
        const cover = known[k]
        if (!cover || cover.clock >= end) {
          left.push({ clock, len: end - clock })
          break
        }
        if (cover.clock > clock) left.push({ clock, len: cover.clock - clock })
        clock = Math.min(end, cover.clock + cover.len)
      }
    }
    if (left.length > 0) clients.set(client, left)
  }
  return { clients }
}

/** Deletions as updates holding no structs, each no longer than `maxBytes`. */
function deleteSetUpdates(ds: DeleteSet, maxBytes: number): Uint8Array[] {
  const updates: Uint8Array[] = []
  let groups: { client: number; items: number[][] }[] = []
  let used = 3 // no structs, client count (generous)
  const flush = () => {
    if (groups.length === 0) return
    const out: number[] = [0]
    writeVarUint(out, groups.length)
    for (const { client, items } of groups) {
      writeVarUint(out, client)
      writeVarUint(out, items.length)
      for (const bytes of items) out.push(...bytes)
    }
    updates.push(Uint8Array.from(out))
    groups = []
    used = 3
  }
  const clients = [...ds.clients].sort(([a], [b]) => b - a)
  for (const [client, items] of clients) {
    let group: { client: number; items: number[][] } | null = null
    for (const item of items) {
      const bytes: number[] = []
      writeVarUint(bytes, item.clock)
      writeVarUint(bytes, item.len)
      // A new group costs its client and a count of up to 5 bytes.
      const cost = bytes.length + (group ? 0 : varUintLength(client) + 5)
      if (used + cost > maxBytes) {
        flush()
        group = null
      }
      if (!group) {
        group = { client, items: [] }
        groups.push(group)
        used += varUintLength(client) + 5
      }
      group.items.push(bytes)
      used += bytes.length
    }
  }
  flush()
  return updates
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
