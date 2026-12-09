import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { mergeJoinFrames, missingUpdates, tooLargeKey, uploadSignature } from './initialSyncUpload'

function syncedPair(): { local: Y.Doc; room: Y.Doc } {
  const local = new Y.Doc()
  local.getArray<string>('records').push(['shared'])
  const room = new Y.Doc()
  Y.applyUpdate(room, Y.encodeStateAsUpdate(local))
  return { local, room }
}

function applyAll(doc: Y.Doc, updates: Uint8Array[]) {
  for (const update of updates) Y.applyUpdate(doc, update)
}

describe('missingUpdates', () => {
  it('sends nothing when the room already has the whole document', () => {
    const { local, room } = syncedPair()

    expect(missingUpdates(local, room)).toEqual({
      updates: [],
      skippedClients: [],
      deletionsSkipped: false,
      tooLarge: [],
    })
  })

  it('sends only what the room lacks, in one update when it fits', () => {
    const { local, room } = syncedPair()
    local.getArray<string>('records').push(['offline edit'])

    const { updates } = missingUpdates(local, room)
    applyAll(room, updates)

    expect(updates).toHaveLength(1)
    expect(updates[0].byteLength).toBeLessThan(Y.encodeStateAsUpdate(local).byteLength)
    expect(room.getArray('records').toArray()).toEqual(['shared', 'offline edit'])
  })

  it('sends a deletion made offline even though no client moved forward', () => {
    const { local, room } = syncedPair()
    local.getArray<string>('records').delete(0, 1)

    applyAll(room, missingUpdates(local, room).updates)

    expect(room.getArray('records').toArray()).toEqual([])
  })

  it('splits a diff too long for one update per client, each within the limit', () => {
    const room = new Y.Doc()
    const local = new Y.Doc()
    for (let i = 0; i < 4; i++) {
      const author = new Y.Doc()
      author.getArray<string>('records').push([`client ${i} `.padEnd(400, 'x')])
      Y.applyUpdate(local, Y.encodeStateAsUpdate(author))
    }

    const limit = 700
    const { updates, skippedClients } = missingUpdates(local, room, limit)
    applyAll(room, updates)

    expect(updates.length).toBeGreaterThan(1)
    expect(updates.every((update) => update.byteLength <= limit)).toBe(true)
    expect(skippedClients).toEqual([])
    expect(Y.equalSnapshots(Y.snapshot(room), Y.snapshot(local))).toBe(true)
  })

  it('reports a client whose part alone is too long instead of sending it', () => {
    const room = new Y.Doc()
    const local = new Y.Doc()
    local.getArray<string>('records').push(['x'.repeat(2_000)])

    const { updates, skippedClients } = missingUpdates(local, room, 500)

    expect(updates).toEqual([])
    expect(skippedClients).toEqual([local.clientID])
  })

  it('reports deletions too large for one update instead of dropping them silently', () => {
    const local = new Y.Doc()
    const records = local.getArray<string>('records')
    // Many separate items, so their deletion is a long, fragmented delete set.
    for (let i = 0; i < 400; i++) records.push([`row ${i}`])
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local))
    for (let i = records.length - 1; i >= 0; i -= 2) records.delete(i, 1)

    const result = missingUpdates(local, room, 64)

    expect(result.updates).toEqual([])
    expect(result.skippedClients).toEqual([])
    expect(result.deletionsSkipped).toBe(true)
  })
})

describe('mergeJoinFrames', () => {
  it('turns a join into one update that leaves the document the same', () => {
    const source = new Y.Doc()
    const frames: Uint8Array[] = []
    source.on('update', (update: Uint8Array) => frames.push(update))
    source.getArray<string>('records').push(['one'])
    source.getArray<string>('records').push(['two'])
    source.getArray<string>('records').delete(0, 1)

    const merged = mergeJoinFrames(frames)

    expect(merged).toHaveLength(1)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, merged[0])
    expect(doc.getArray<string>('records').toArray()).toEqual(['two'])
  })

  it('pays a room\'s pending items once instead of once a frame', () => {
    const source = new Y.Doc()
    const frames: Uint8Array[] = []
    source.on('update', (update: Uint8Array) => frames.push(update))
    for (let i = 0; i < 5; i++) source.getArray<string>('records').push([`row ${i}`])
    // The room never received the first update: everything after it pends.
    const join = frames.slice(1)

    const doc = new Y.Doc()
    let transactions = 0
    doc.on('afterTransaction', () => { transactions += 1 })
    for (const frame of mergeJoinFrames(join)) Y.applyUpdate(doc, frame)

    expect(transactions).toBe(1)
    expect(doc.store.pendingStructs).not.toBeNull()
  })

  it('hands the frames back as they came when one cannot be read', () => {
    const good = Y.encodeStateAsUpdate(new Y.Doc())
    const broken = new Uint8Array([255, 255, 255])

    expect(mergeJoinFrames([good, broken])).toEqual([good, broken])
  })
})

describe('uploadSignature', () => {
  it('stays the same while neither side changes, and moves when either does', () => {
    const { local, room } = syncedPair()
    const before = uploadSignature(local, room)
    expect(uploadSignature(local, room)).toBe(before)

    local.getArray<string>('records').push(['offline'])
    const afterInsert = uploadSignature(local, room)
    expect(afterInsert).not.toBe(before)

    local.getArray<string>('records').delete(0, 1)
    expect(uploadSignature(local, room)).not.toBe(afterInsert)
  })
})

describe('missingUpdates with parts known to be too long', () => {
  it('skips a part an earlier join found too long without encoding it, and still sends the rest', () => {
    const room = new Y.Doc()
    const big = new Y.Doc()
    big.getArray<string>('records').push(['x'.repeat(2_000)])
    const local = new Y.Doc()
    Y.applyUpdate(local, Y.encodeStateAsUpdate(big))
    local.getArray<string>('records').push(['small'])

    const first = missingUpdates(local, room, 1_000)
    expect(first.skippedClients).toEqual([big.clientID])
    expect(first.tooLarge).toHaveLength(1)

    const second = missingUpdates(local, room, 1_000, new Set(first.tooLarge))
    expect(second.skippedClients).toEqual([big.clientID])
    expect(second.tooLarge).toEqual(first.tooLarge)
    expect(second.updates).toHaveLength(1)
  })

  it('takes a remembered part at its word rather than encoding it again', () => {
    const { local, room } = syncedPair()
    local.getArray<string>('records').push(['small enough'])
    const roomClock = Y.decodeStateVector(Y.encodeStateVector(room)).get(local.clientID) ?? 0
    const localClock = Y.decodeStateVector(Y.encodeStateVector(local)).get(local.clientID)!

    const result = missingUpdates(
      local,
      room,
      undefined,
      new Set([tooLargeKey(local.clientID, roomClock, localClock)]),
    )

    expect(result.updates).toEqual([])
    expect(result.skippedClients).toEqual([local.clientID])
  })
})
