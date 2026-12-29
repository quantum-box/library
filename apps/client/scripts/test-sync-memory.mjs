// Opt-in, local-only load tests. Run after npm run build:worker.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { Miniflare } from 'miniflare'
import * as Y from 'yjs'

// Intercept instantiation only in the test module. The Wasm linear memory
// can grow, but cannot shrink. It excludes JS, storage, and socket buffers.
const meter = `
const nativeWasm = globalThis.WebAssembly
let memory
const WebAssembly = Object.create(nativeWasm, {
  Instance: { value: class extends nativeWasm.Instance {
    constructor(...args) {
      super(...args)
      memory = this.exports.memory
    }
  } }
})
export const allocated = () => memory.buffer.byteLength
`
const fixture = `
import { PhotonSyncRoom as Sync, allocated } from './index.js'
export default { fetch() { return new Response(null, { status: 404 }) } }
export class PhotonSyncRoom extends Sync {
  constructor(state, env) { super(state, env); this.storage = state.storage }
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === '/seed') {
      const bytes = await req.arrayBuffer()
      let nextSeq = Number(url.searchParams.get('first')), offset = 0
      const rows = {}
      for (const size of url.searchParams.get('sizes').split(',').map(Number)) {
        rows['yjs:update:' + String(nextSeq++).padStart(12, '0')] = bytes.slice(offset, offset + size)
        offset += size
      }
      rows['yjs:update:meta'] = { oldestSeq: 1, nextSeq }
      await this.storage.put(rows)
      return new Response(null)
    }
    if (url.pathname === '/fold') {
      await super.alarm()
      const log = await this.storage.get('yjs:update:meta')
      const packed = await this.storage.get('yjs:relay:packedThrough')
      return Response.json({ through: packed ?? log.oldestSeq - 1 })
    }
    if (url.pathname === '/meter') return Response.json(allocated())
    return super.fetch(req)
  }
}
`
async function room(t) {
  const built = new URL('../workers/sync/build/', import.meta.url)
  const mf = new Miniflare({
    compatibilityDate: '2026-05-05',
    modules: [
      { type: 'ESModule', path: 'fixture.mjs', contents: fixture },
      { type: 'ESModule', path: 'index.js', contents: meter + await readFile(new URL('index.js', built), 'utf8') },
      { type: 'CompiledWasm', path: 'index_bg.wasm', contents: await readFile(new URL('index_bg.wasm', built)) },
    ],
    durableObjects: { ROOM: { className: 'PhotonSyncRoom', useSQLite: true } },
  })
  t.after(() => mf.dispose())
  const ns = await mf.getDurableObjectNamespace('ROOM')
  const stub = ns.get(ns.idFromName('synthetic'))
  return (path, options) => stub.fetch('https://fixture/' + path, options)
}
async function seed(fetch, count, dense) {
  const doc = new Y.Doc()
  doc.clientID = 532
  const records = doc.getMap('records')
  let total = 0, first = 1
  const updates = []
  doc.on('update', (u) => { updates.push(u); total += u.byteLength })
  for (let i = 0; i < count; i++) {
    if (dense) {
      doc.transact(() => {
        for (let j = 0; j < 1500; j++) records.set(String(i * 1500 + j), j)
      })
    } else {
      records.set('record-' + i, 'x'.repeat(96 * 1024))
    }
    if (updates.length < 8 && i + 1 !== count) continue
    const sizes = updates.map((u) => u.byteLength).join(',')
    const response = await fetch(`seed?first=${first}&sizes=${sizes}`, { method: 'POST', body: Buffer.concat(updates) })
    assert.equal(response.status, 200)
    first += updates.length
    updates.length = 0
  }
  doc.destroy()
  return total
}
async function checkMemory(t, fetch) {
  const bytes = await (await fetch('meter')).json()
  t.diagnostic(`Wasm linear memory ${bytes / 2 ** 20} MiB`)
  // A regression budget for these fixtures, not the isolate's total limit.
  assert.ok(bytes > 0 && bytes < 32 * 2 ** 20)
}

for (const [name, count, dense] of [['wide', 336, false], ['dense', 240, true]]) {
  test(`bounded alarm compaction for ${name} records`, { timeout: 60_000 }, async (t) => {
    const fetch = await room(t)
    const bytes = await seed(fetch, count, dense)
    let through = 0, passes = 0
    const fold = async () => (await (await fetch('fold')).json()).through
    while (through < count) {
      const next = await fold()
      assert.ok(next > through && next <= count)
      through = next
      passes++
    }
    assert.equal(await fold(), count)
    t.diagnostic(`${bytes} bytes in ${passes} alarms`)
    await checkMemory(t, fetch)
  })
}
test('full join streams more than 128 MiB without accumulating the log in Wasm', { timeout: 60_000 }, async (t) => {
  const fetch = await room(t)
  const count = 1400
  const expected = await seed(fetch, count, false)
  const response = await fetch('ws', { headers: { upgrade: 'websocket' } })
  assert.equal(response.status, 101)
  const ws = response.webSocket
  let bytes = 0, frames = 0
  const synced = await new Promise((resolve, reject) => {
    ws.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') {
        bytes += data.byteLength
        frames++
      } else {
        const msg = JSON.parse(data)
        if (msg.type === 'synced') resolve(msg)
        if (msg.type === 'sync-error') reject(new Error('replay failed'))
      }
    })
    ws.addEventListener('close', () => reject(new Error('closed before sync')))
    ws.accept()
  })
  ws.close()
  assert.equal(synced.seq, count)
  assert.equal(frames, count + 1)
  assert.equal(bytes, expected + 2) // empty snapshot
  await checkMemory(t, fetch)
})
