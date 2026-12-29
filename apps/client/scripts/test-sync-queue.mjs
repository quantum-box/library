// Local simulation of a slow socket. Run after npm run build:worker.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import * as Y from 'yjs'

// Load the real worker-build glue and Wasm. Node does not provide the
// Cloudflare entrypoint or the compiled Wasm module import.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'cloudflare:workers') return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' }
    return next(name, context)
  },
  load(url, context, next) {
    if (!url.endsWith('/index_bg.wasm')) return next(url, context)
    return {
      shortCircuit: true, format: 'module',
      source: `import { readFileSync } from 'node:fs'
        export default new WebAssembly.Module(readFileSync(new URL(import.meta.url)))`,
    }
  },
})
const originalListener = globalThis.addEventListener
globalThis.addEventListener = () => {}
const { PhotonSyncRoom } = await import('../workers/sync/build/index.js')
hooks.deregister()
globalThis.addEventListener = originalListener

const MiB = 1024 * 1024
const chunk = 96 * 1024
const doc = new Y.Doc()
const records = doc.getMap('records')
records.set('snapshot', 's'.repeat(4 * MiB))
const snapshot = Y.encodeStateAsUpdate(doc)
const updates = []
doc.on('update', data => updates.push(data))
for (let i = 0; i < 32; i++) records.set(String(i), 'x'.repeat(chunk - 64))
doc.destroy()

async function replay(t, count, {
  disconnect = false,
  metered = false,
  repetitions = 1,
  speed = 10,
  stalled = false,
  closeWhileWaiting = false,
  resume = false,
  otherTraffic = false,
  chunks = false,
  wholeMessages = false,
} = {}) {
  // Repeat valid, idempotent Yjs rows without retaining a large test fixture.
  const log = Array.from({ length: repetitions }, () => updates).flat()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const sockets = [], work = [], alarms = []
  let reads = 0, pending = 0, peak = 0
  const storage = {
    async getAlarm() { return alarms.at(-1) ?? null },
    async setAlarm(at) { alarms.push(Number(at)) },
    async get(key) {
      if (Array.isArray(key)) {
        const rows = new Map()
        for (const k of key) {
          const value = await this.get(k)
          if (value !== undefined) rows.set(k, value)
        }
        return rows
      }
      if (key === 'yjs:room:epoch') return 'epoch'
      if (key === 'yjs:snapshot:meta') return { seq: 1, byteLength: snapshot.length, chunks: Math.ceil(snapshot.length / chunk), updatedAt: 'now' }
      if (key === 'yjs:update:meta') return { oldestSeq: 2, nextSeq: log.length + 2 }
      if (key.startsWith('yjs:snapshot:chunk:')) {
        reads++
        if (disconnect) sockets[0].readyState = 3
        const offset = Number(key.split(':').at(-1)) * chunk
        return snapshot.slice(offset, offset + chunk).buffer
      }
    },
    async list({ start, limit }) {
      const first = Number(start.split(':').at(-1))
      return new Map(log.slice(first - 2, first - 2 + limit).map((update, i) =>
        ['yjs:update:' + String(first + i).padStart(12, '0'), update.slice().buffer]))
    },
  }
  const state = {
    storage,
    waitUntil(promise) { work.push(promise) },
    acceptWebSocket(socket) { sockets.push(socket) },
    getWebSockets() { return sockets },
  }
  class Socket {
    readyState = 1
    queued = 0
    index = sockets.length
    polls = 0
    get bufferedAmount() {
      if (!metered) return undefined
      // Live edits can arrive while this socket is still joining.
      const extra = otherTraffic && this.index === 0 && this.polls++ % 2 ? chunk : 0
      return this.queued + extra + this.written
    }
    received = []
    remaining = []
    written = 0
    send(data) {
      if (typeof data === 'string') {
        const message = JSON.parse(data)
        if (message.type !== 'presence') this.received.push(message)
      } else {
        if (wholeMessages) this.remaining.push(data.byteLength)
        this.queued += data.byteLength
        pending += data.byteLength
        peak = Math.max(peak, pending)
        this.received.push(repetitions === 1 ? new Uint8Array(data) : data.byteLength)
      }
    }
    close() {
      this.readyState = 3
      pending -= this.queued
      this.queued = 0
    }
  }
  const { WebSocketPair, Response } = globalThis
  t.after(() => {
    globalThis.WebSocketPair = WebSocketPair
    globalThis.Response = Response
  })
  globalThis.WebSocketPair = class {
    0 = {}
    1 = new Socket()
  }
  globalThis.Response = class { constructor(_, init) { Object.assign(this, init) } }
  const room = new PhotonSyncRoom(state, {})
  const url = new URL('https://fixture/ws')
  if (resume) url.searchParams.set('since', 'epoch:' + log.length)
  if (chunks) url.searchParams.set('snapshotChunks', '1')
  const join = () => room.fetch(new Request(url, { headers: { upgrade: 'websocket' } }))
  const results = await Promise.all(Array.from({ length: count }, join))
  for (const response of results) assert.equal(response.status, 101)
  assert.equal(work.length, count)
  if (!disconnect) {
    await setImmediate()
    assert.ok(pending >= (resume ? updates.at(-1).length : chunks ? chunk : snapshot.length))
    const before = reads
    await room.alarm()
    assert.equal(reads, before)
    assert.equal(alarms.length, 1)
    assert.ok(alarms[0] > Date.now())
  }
  let complete = false
  const finished = Promise.all(work).finally(() => { complete = true })
  // Drain a shared link. Native Promise continuations run between ticks.
  // A fast or busy host must give the same result.
  const deadline = repetitions > 1 || wholeMessages ? 18000 : stalled ? 6000 : 1000
  let ticks = 0
  for (; ticks < deadline && !complete; ticks++) {
    await setImmediate()
    if (closeWhileWaiting && ticks === 100) sockets[0].close()
    let budget = Math.floor(speed * MiB / 100)
    for (const socket of sockets) {
      if (stalled && socket.index === 0) continue
      const written = Math.min(budget, socket.queued)
      // The counter decreases only after an entire message is written.
      if (wholeMessages) {
        socket.written += written
        while (socket.written >= socket.remaining[0]) socket.written -= socket.remaining.shift()
      }
      socket.queued -= written
      pending -= written
      budget -= written
    }
    t.mock.timers.tick(10)
  }
  assert.ok(complete, 'replay did not finish before its simulated deadline')
  await finished
  return { sockets, peak, reads, ticks, pending }
}

test('a peer close is answered once when the runtime leaves the socket closing', async () => {
  const room = new PhotonSyncRoom({ getWebSockets: () => [] }, {})
  for (const [code, expected] of [[1000, [1000]], [4001, [4001]], [1005, []], [1006, []]]) {
    const replies = []
    const peer = {
      readyState: 2,
      close(...args) { replies.push(args); this.readyState = 3 },
    }
    await room.webSocketClose(peer, code, '', code !== 1006)
    assert.deepEqual(replies, [expected])
    // Newer runtimes may have replied before invoking the callback.
    await room.webSocketClose(peer, code, '', true)
    assert.deepEqual(replies, [expected])
  }
})

test('a single frame that takes over 30 seconds stalls despite steady network progress', async t => {
  const { sockets: [peer] } = await replay(t, 1, { metered: true, speed: 0.1, wholeMessages: true })
  assert.deepEqual(peer.received.at(-1), { type: 'sync-error' })
  assert.equal(peer.readyState, 3)
  assert.equal(peer.received.some(m => m.type === 'synced'), false)
})

test('chunk pairs allow the same slow join to finish with the original snapshot and tail', async t => {
  const { sockets: [peer], peak, ticks } = await replay(t, 1, {
    metered: true, speed: 0.1, wholeMessages: true, chunks: true,
  })
  assert.ok(ticks > 3000)
  assert.ok(peak < 2 * MiB)
  const messages = [...peer.received]
  const parts = []
  for (let offset = 0; offset < snapshot.length; offset += chunk) {
    const length = Math.min(chunk, snapshot.length - offset)
    assert.deepEqual(messages.shift(), { type: 'snapshot-chunk', length, offset, total: snapshot.length })
    const bytes = messages.shift()
    assert.equal(bytes.length, length)
    parts.push(bytes)
  }
  assert.deepEqual(Buffer.concat(parts), Buffer.from(snapshot))
  assert.deepEqual(messages.pop(), { type: 'synced', epoch: 'epoch', seq: updates.length + 1, resumed: false })
  assert.deepEqual(messages, updates)
})

test('four joins pace a large legacy snapshot and all following updates', async t => {
  const { sockets, peak } = await replay(t, 4)
  assert.equal(sockets.length, 4)
  for (const socket of sockets) {
    const frames = [snapshot, ...updates]
    assert.equal(socket.received.length, frames.length + 1)
    for (const [i, frame] of frames.entries()) {
      assert.ok(socket.received[i] instanceof Uint8Array)
      assert.equal(Buffer.compare(socket.received[i], frame), 0, `wrong bytes in frame ${i}`)
    }
    assert.deepEqual(socket.received.at(-1), { type: 'synced', resumed: false, epoch: 'epoch', seq: updates.length + 1 })
  }
  t.diagnostic(`simulated send queue peaked at ${(peak / MiB).toFixed(2)} MiB`)
  assert.ok(peak <= snapshot.length + MiB, 'another replay queued behind the legacy snapshot')
})

test('a closed socket stops the snapshot read without acknowledging a cursor', async t => {
  const { sockets, reads } = await replay(t, 1, { disconnect: true })
  assert.equal(reads, 1)
  assert.equal(sockets[0].received.length, 0)
})

test('a 2 MiB/s socket bounds a replay larger than the isolate budget', async t => {
  const repetitions = 70
  const { sockets: [peer], peak, pending } = await replay(t, 1, { metered: true, speed: 2, repetitions })
  const rows = updates.length * repetitions
  assert.deepEqual(peer.received.at(-1), { type: 'synced', resumed: false, epoch: 'epoch', seq: rows + 1 })
  assert.equal(peer.received.length, rows + 2)
  const bytes = peer.received.slice(0, -1).reduce((sum, n) => sum + n, 0)
  assert.equal(bytes, snapshot.length + updates.reduce((sum, row) => sum + row.byteLength, 0) * repetitions)
  t.diagnostic(`streamed ${(bytes / MiB).toFixed(2)} MiB, queued at most ${(peak / MiB).toFixed(2)} MiB`)
  assert.ok(peak <= snapshot.length, 'the legacy frame must drain before other large writes')
  assert.ok(pending <= 64 * 1024)
})

test('a stalled peer times out without a cursor and releases the next join', async t => {
  const { sockets: [slow, next], peak } = await replay(t, 2, { metered: true, stalled: true })
  assert.equal(slow.readyState, 3)
  assert.deepEqual(slow.received.at(-1), { type: 'sync-error' })
  assert.equal(slow.received.some(m => m.type === 'synced'), false)
  assert.equal(next.received.at(-1).type, 'synced')
  assert.ok(peak <= snapshot.length)
})

test('a disconnect during a drain stops reads and promptly releases the next join', async t => {
  const { sockets: [slow, next], ticks } = await replay(t, 2, {
    metered: true, stalled: true, closeWhileWaiting: true,
  })
  assert.equal(slow.received.length, 1)
  assert.equal(next.received.at(-1).type, 'synced')
  assert.ok(ticks < 300)
})

test('a short resumed delta drains before acknowledging the cursor', async t => {
  const { sockets: [peer], reads, pending } = await replay(t, 1, { metered: true, speed: 0.25, resume: true })
  assert.equal(reads, 0)
  assert.equal(peer.received.length, 2)
  assert.deepEqual(peer.received[0], updates.at(-1))
  assert.deepEqual(peer.received[1], { type: 'synced', epoch: 'epoch', seq: updates.length + 1, resumed: true })
  assert.ok(pending <= 64 * 1024)
})

test('other traffic cannot keep a stuck replay alive by making the counter fluctuate', async t => {
  const { sockets: [slow, next] } = await replay(t, 2, { metered: true, stalled: true, otherTraffic: true })
  assert.equal(slow.readyState, 3)
  assert.deepEqual(slow.received.at(-1), { type: 'sync-error' })
  assert.equal(next.received.at(-1).type, 'synced')
})
