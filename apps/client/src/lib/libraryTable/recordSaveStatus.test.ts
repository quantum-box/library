import { describe, expect, it } from 'vitest'
import { recordSaveStatus, type RecordSaveInput } from './recordSaveStatus'

const saved: RecordSaveInput = {
  saveState: 'saved', bodyPending: false, liveBody: 'idle', offline: false, clean: true,
}

describe('recordSaveStatus', () => {
  it.each<[string, Partial<RecordSaveInput>, ReturnType<typeof recordSaveStatus>]>([
    ['everything saved', {}, 'saved'],
    ['a clean record nobody has edited', { saveState: 'idle' }, 'saved'],
    ['a Live body saved to the Library', { saveState: 'idle', liveBody: 'saved', clean: false }, 'saved'],
    ['a Live body nobody has edited', { saveState: 'idle', clean: false }, null],
    ['a title or property on its way', { saveState: 'saving' }, 'saving'],
    ['body input not sent yet', { bodyPending: true }, 'saving'],
    ['a Live body not acknowledged, after a saved title', { liveBody: 'saving' }, 'saving'],
    ['a saved Live body, with a title on its way', { liveBody: 'saved', saveState: 'saving' }, 'saving'],
    ['a conflicting Live draft, after a saved title', { liveBody: 'unsaved' }, 'unsaved'],
    ['a design draft nobody has saved', { bodyUnsaved: true }, 'unsaved'],
    ['a design draft while Live is away', { bodyUnsaved: true, offline: true }, 'unsaved'],
    ['a new edit on a conflicting draft', { liveBody: 'unsaved', bodyPending: true }, 'saving'],
    ['a lost room', { offline: true, liveBody: 'saving' }, 'offline'],
    ['a conflicting draft while the room is lost', { offline: true, liveBody: 'unsaved' }, 'unsaved'],
    ['a failure under everything else', {
      saveState: 'failed', bodyPending: true, liveBody: 'saving', offline: true,
    }, 'failed'],
  ])('%s', (_name, input, expected) => {
    expect(recordSaveStatus({ ...saved, ...input })).toBe(expected)
  })
})
