import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EmbeddedLiveBody, type EmbeddedLiveReport } from './embedded'
import type { LiveBodySession, LiveBodyView } from './liveBody'
import type { PhotonLiveState } from './types'

const connected: PhotonLiveState = {
  status: 'connected', saveStatus: 'idle', error: null, initialized: true,
  version: 1, recordVersion: '7', hasUnackedChanges: false, canEdit: true,
}

function setup(first: Partial<LiveBodyView> = {}) {
  let view: LiveBodyView = { mode: 'live', provider: connected, holding: false, unsaved: false, joined: true, ...first }
  let listener = () => {}
  const reports: EmbeddedLiveReport[] = []
  const show = (next: Partial<LiveBodyView>) => { view = { ...view, ...next }; listener() }
  const saving = () => show({ provider: { ...connected, saveStatus: 'saving', hasUnackedChanges: true } })
  const saved = () => show({ provider: { ...connected, saveStatus: 'saved', recordVersion: '8' } })
  const session = {
    subscribe: (next: () => void) => { listener = next; next(); return () => {} },
    start: vi.fn(), flush: vi.fn(), destroy: vi.fn(), compositionEnded: vi.fn(),
    commit: vi.fn(() => { if (view.mode === 'live') saving() }),
    getView: () => view,
  }
  let composing = false
  const live = new EmbeddedLiveBody({
    session: session as unknown as LiveBodySession,
    report: (report) => reports.push(report),
    composing: () => composing,
  })
  live.start()
  return { live, session, reports, show, saved, last: () => reports.at(-1)!, compose: (on: boolean) => { composing = on } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('is dirty from the first keystroke until the room acknowledges it', async () => {
  const { live, session, last, saved } = setup()
  live.edited('a', true)
  live.edited('ab', true)
  await vi.advanceTimersByTimeAsync(500)
  expect(session.commit.mock.calls).toEqual([['ab']])
  expect(last()).toMatchObject({ mode: 'live', connected: true, dirty: true })
  saved()
  expect(last()).toMatchObject({ dirty: false, recordVersion: '8' })
})

it('stays dirty when an older body is acknowledged while typing goes on', async () => {
  const { live, last, saved } = setup()
  live.edited('a', true)
  await vi.advanceTimersByTimeAsync(500)
  live.edited('ab', true)
  saved()
  expect(last().dirty).toBe(true)
})

it("commits a peer's change without calling it unsaved here", async () => {
  const { live, session, reports } = setup()
  live.edited('theirs', false)
  await vi.advanceTimersByTimeAsync(500)
  expect(session.commit).toHaveBeenCalledWith('theirs')
  expect(reports.some((report) => report.dirty)).toBe(false)
})

it('waits for a composition to end before committing', async () => {
  const { live, session, compose } = setup()
  compose(true)
  live.edited('か', true)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(session.commit).not.toHaveBeenCalled()
  compose(false)
  live.compositionEnded()
  await vi.advanceTimersByTimeAsync(500)
  expect(session.commit).toHaveBeenCalledWith('か')
})

it('is settled by an ordinary save only when the server took the newest body', async () => {
  const { live, last } = setup({ mode: 'unavailable', provider: null, joined: false })
  live.edited('a', true)
  await vi.advanceTimersByTimeAsync(500)
  await live.track('a', Promise.resolve(false))
  expect(last().dirty).toBe(true)
  await live.track('a', Promise.resolve(true))
  await vi.advanceTimersByTimeAsync(0)
  expect(last().dirty).toBe(false)
})

it('flush sends at once and returns on the answer, or gives up in time', async () => {
  const { live, session, saved } = setup()
  let done = 0
  live.edited('a', true)
  void live.flush('hidden').then(() => { done += 1 })
  expect(session.commit).toHaveBeenCalledWith('a')
  expect(session.flush).toHaveBeenCalledWith({ reason: 'hidden' })
  await vi.advanceTimersByTimeAsync(200)
  expect(done).toBe(0)
  saved()
  await vi.advanceTimersByTimeAsync(50)
  expect(done).toBe(1)
  live.edited('b', true)
  void live.flush('hidden').then(() => { done += 1 })
  await vi.advanceTimersByTimeAsync(3_100)
  expect(done).toBe(2)
})

it('keeps showing someone through a reconnect', async () => {
  const { live, last } = setup()
  live.setPeers(['佐藤'])
  expect(last().peers).toEqual(['佐藤'])
  live.setPeers([])
  await vi.advanceTimersByTimeAsync(1_000)
  live.setPeers(['佐藤'])
  await vi.advanceTimersByTimeAsync(5_000)
  expect(last().peers).toEqual(['佐藤'])
  live.setPeers([])
  await vi.advanceTimersByTimeAsync(4_000)
  expect(last().peers).toEqual([])
})
