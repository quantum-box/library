import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  advancedVector,
  coveredBy,
  loadRoomCursor,
  loadUnsent,
  roomCursor,
  saveRoomCursor,
  saveUnsent,
  sinceParam,
} from './roomCursor'

afterEach(() => localStorage.clear())

describe('room cursor', () => {
  it('is kept and read back, and anything malformed is ignored', () => {
    const doc = new Y.Doc()
    doc.getArray<string>('records').push(['one'])
    const cursor = roomCursor('epoch1', 12, Y.encodeStateVector(doc))

    saveRoomCursor('k', cursor)
    expect(loadRoomCursor('k')).toEqual(cursor)
    expect(sinceParam(cursor)).toBe('epoch1:12')

    localStorage.setItem('k', '{"epoch":"","seq":1,"vector":""}')
    expect(loadRoomCursor('k')).toBeNull()
    localStorage.setItem('k', 'not json')
    expect(loadRoomCursor('k')).toBeNull()
    saveRoomCursor('k', null)
    expect(localStorage.getItem('k')).toBeNull()
  })

  it('is good only while the document still holds what the room had there', () => {
    const room = new Y.Doc()
    room.getArray<string>('records').push(['in the room'])
    const cursor = roomCursor('e', 1, Y.encodeStateVector(room))

    const restored = new Y.Doc()
    Y.applyUpdate(restored, Y.encodeStateAsUpdate(room))
    restored.getArray<string>('records').push(['local, newer'])
    expect(coveredBy(restored, cursor)).toBe(true)

    // IndexedDB cleared: the document starts empty.
    expect(coveredBy(new Y.Doc(), cursor)).toBe(false)
    expect(coveredBy(restored, { ...cursor, vector: '%%%' })).toBe(false)
  })

  it('moves forward by what a resumed join brought', () => {
    const room = new Y.Doc()
    room.getArray<string>('records').push(['before'])
    const cursor = roomCursor('e', 1, Y.encodeStateVector(room))
    const frames: Uint8Array[] = []
    const other = new Y.Doc()
    other.on('update', (update: Uint8Array) => frames.push(update))
    other.getArray<string>('records').push(['since'])
    Y.applyUpdate(room, frames[0])

    const advanced = Y.decodeStateVector(advancedVector(cursor, frames))

    expect(advanced).toEqual(Y.decodeStateVector(Y.encodeStateVector(room)))
  })

  it('remembers unsent local changes for every tab', () => {
    expect(loadUnsent('u')).toBe(false)
    saveUnsent('u', true)
    expect(loadUnsent('u')).toBe(true)
    saveUnsent('u', false)
    expect(loadUnsent('u')).toBe(false)
  })
})
