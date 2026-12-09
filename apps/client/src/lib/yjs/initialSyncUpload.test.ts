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

  it('reports a client holding one entry too long to cut, sending its history up to it', () => {
    const room = new Y.Doc()
    const local = new Y.Doc()
    local.getArray<string>('records').push(['before'])
    local.getMap('blobs').set('big', new Uint8Array(2_000))
    local.getArray<string>('records').push(['after'])

    const { updates, skippedClients } = missingUpdates(local, room, 500)
    applyAll(room, updates)

    expect(skippedClients).toEqual([local.clientID])
    expect(room.getArray('records').toArray()).toEqual(['before'])
    expect(room.store.pendingStructs).toBeNull()
  })

  it('sends deletions too large for one update as several', () => {
    const local = new Y.Doc()
    const records = local.getArray<string>('records')
    // Many separate items, so their deletion is a long, fragmented delete set.
    for (let i = 0; i < 400; i++) records.push([`row ${i}`])
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local))
    for (let i = records.length - 1; i >= 0; i -= 2) records.delete(i, 1)

    const result = missingUpdates(local, room, 64)
    applyAll(room, result.updates)

    expect(result.updates.length).toBeGreaterThan(1)
    expect(result.updates.every((update) => update.byteLength <= 64)).toBe(true)
    expect(result.skippedClients).toEqual([])
    expect(room.getArray('records').toArray()).toEqual(records.toArray())
    expect(Y.equalSnapshots(Y.snapshot(room), Y.snapshot(local))).toBe(true)
  })
})

/** Each of `like`'s top-level types, as `doc` holds it. */
function contents(doc: Y.Doc, like: Y.Doc): Record<string, unknown> {
  return Object.fromEntries(
    [...like.share].map(([key, type]) => [
      key,
      doc.get(key, type.constructor as typeof Y.AbstractType<unknown>).toJSON(),
    ]),
  )
}

/** Whether `room` now has everything `local` has, with nothing left pending. */
function expectWholeHistory(room: Y.Doc, local: Y.Doc) {
  expect(room.store.pendingStructs).toBeNull()
  expect(room.store.pendingDs).toBeNull()
  expect(Y.equalSnapshots(Y.snapshot(room), Y.snapshot(local))).toBe(true)
  expect(contents(room, local)).toEqual(contents(local, local))
  // What a client joining the room later receives.
  const joiner = new Y.Doc()
  Y.applyUpdate(joiner, Y.encodeStateAsUpdate(room))
  expect(joiner.store.pendingStructs).toBeNull()
  expect(joiner.store.pendingDs).toBeNull()
  expect(contents(joiner, local)).toEqual(contents(local, local))
}

describe('missingUpdates with a client holding more than one update', () => {
  it('cuts each client into consecutive ranges the relay keeps, leaving nothing pending', () => {
    const limit = 600
    const local = new Y.Doc()
    const authors = Array.from({ length: 3 }, () => new Y.Doc())
    // Interleaved edits: every author builds on what the others wrote.
    for (let round = 0; round < 40; round++) {
      for (const [i, author] of authors.entries()) {
        Y.applyUpdate(author, Y.encodeStateAsUpdate(local))
        const records = author.getArray<unknown>('records')
        records.insert(Math.floor(records.length / 2), [`author ${i} round ${round}`])
        const text = author.getText('notes')
        text.insert(Math.floor(text.length / 3), `${i}:${round} 日本語 😀 `)
        author.getMap<unknown>('settings').set(`k${round % 5}`, { by: i, round })
        if (round % 3 === 0 && records.length > 2) records.delete(1, 1)
        if (round % 4 === 0) {
          const nested = new Y.Map<string>()
          author.getArray<unknown>('views').push([nested])
          nested.set('name', `view ${i}.${round}`)
        }
        Y.applyUpdate(local, Y.encodeStateAsUpdate(author))
      }
    }
    for (const author of authors) {
      const others = new Map(Y.decodeStateVector(Y.encodeStateVector(local)))
      others.set(author.clientID, 0)
      // Each author's history alone is several times the limit.
      const own = Y.encodeStateAsUpdate(local, Y.encodeStateVector(others))
      expect(own.byteLength).toBeGreaterThan(limit * 3)
    }
    const room = new Y.Doc()

    const { updates, skippedClients } = missingUpdates(local, room, limit)
    applyAll(room, updates)

    expect(skippedClients).toEqual([])
    expect(updates.length).toBeGreaterThan(authors.length * 3)
    expect(updates.every((update) => update.byteLength <= limit)).toBe(true)
    expectWholeHistory(room, local)
  })

  it('sends only the range the room lacks, starting inside a struct', () => {
    const local = new Y.Doc()
    const text = local.getText('notes')
    text.insert(0, 'first part ')
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local))
    // Typed on: Yjs merges the new characters into the same struct.
    text.insert(text.length, 'x'.repeat(3_000))
    text.delete(2, 3)

    const { updates, skippedClients } = missingUpdates(local, room, 400)
    applyAll(room, updates)

    expect(skippedClients).toEqual([])
    expect(updates.every((update) => update.byteLength <= 400)).toBe(true)
    expectWholeHistory(room, local)
  })

  it('cuts one long string without splitting a surrogate pair', () => {
    const local = new Y.Doc()
    local.getText('notes').insert(0, '😀a'.repeat(1_000))
    local.getArray<unknown>('records').push(Array.from({ length: 300 }, (_, i) => ({ row: i })))
    const room = new Y.Doc()

    const { updates, skippedClients } = missingUpdates(local, room, 301)
    applyAll(room, updates)

    expect(skippedClients).toEqual([])
    expect(updates.every((update) => update.byteLength <= 301)).toBe(true)
    expectWholeHistory(room, local)
  })

  it('carries garbage-collected history across', () => {
    const local = new Y.Doc()
    const records = local.getArray<string>('records')
    for (let i = 0; i < 200; i++) records.push([`row ${i}`.padEnd(30, '.')])
    records.delete(0, 150)
    const room = new Y.Doc()

    const { updates } = missingUpdates(local, room, 256)
    applyAll(room, updates)

    expect(updates.length).toBeGreaterThan(1)
    expectWholeHistory(room, local)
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
    big.getMap('blobs').set('big', new Uint8Array(2_000))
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
