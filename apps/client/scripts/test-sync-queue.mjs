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

async function replay(t, count, disconnect = false) {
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
      if (key === 'yjs:update:meta') return { oldestSeq: 2, nextSeq: updates.length + 2 }
      if (key.startsWith('yjs:snapshot:chunk:')) {
        reads++
        if (disconnect) sockets[0].readyState = 3
        const offset = Number(key.split(':').at(-1)) * chunk
        return snapshot.slice(offset, offset + chunk).buffer
      }
    },
    async list({ start, limit }) {
      const first = Number(start.split(':').at(-1))
      return new Map(updates.slice(first - 2, first - 2 + limit).map((update, i) =>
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
    received = []
    send(data) {
      if (typeof data === 'string') {
        const message = JSON.parse(data)
        if (message.type !== 'presence') this.received.push(message)
      } else {
        pending += data.byteLength
        peak = Math.max(peak, pending)
        this.received.push(new Uint8Array(data))
      }
    }
    close() { this.readyState = 3 }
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
  const join = () => room.fetch(new Request('https://fixture/ws', { headers: { upgrade: 'websocket' } }))
  const results = await Promise.all(Array.from({ length: count }, join))
  for (const response of results) assert.equal(response.status, 101)
  assert.equal(work.length, count)
  if (!disconnect) {
    await setImmediate()
    assert.ok(pending >= snapshot.length)
    const before = reads
    await room.alarm()
    assert.equal(reads, before)
    assert.equal(alarms.length, 1)
    assert.ok(alarms[0] > Date.now())
  }
  let complete = false
  const finished = Promise.all(work).finally(() => { complete = true })
  // Drain 10 MiB/s across the room. Native Promise continuations run
  // between ticks. A fast or busy host must give the same result.
  for (let i = 0; i < 1000 && !complete; i++) {
    await setImmediate()
    pending = Math.max(0, pending - MiB / 10)
    t.mock.timers.tick(10)
  }
  assert.ok(complete, 'replay did not finish within ten simulated seconds')
  await finished
  return { sockets, peak, reads }
}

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
  const { sockets, reads } = await replay(t, 1, true)
  assert.equal(reads, 1)
  assert.equal(sockets[0].received.length, 0)
})
