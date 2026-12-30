import type { Page } from '@playwright/test'
import * as Y from 'yjs'
import { expect, test } from './test-fixtures'

const name = 'tenant:library:workspace:library-default:user:library-e2e-user:records'

async function appendHistory(tab: Page, frames: Uint8Array[]) {
  await tab.evaluate(({ name, entries }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onupgradeneeded = () => {
      open.result.createObjectStore('updates', { autoIncrement: true })
      open.result.createObjectStore('custom')
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('updates', 'readwrite')
      for (const entry of entries) tx.objectStore('updates').add(Uint8Array.from(entry))
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      open.result.close()
    }
  }), { name, entries: frames.map((frame) => [...frame]) })
}

test('loads a history with missing dependencies once and keeps edits appended during the merge', async ({ page, context }) => {
  const author = new Y.Doc()
  const records = author.getArray<Y.Map<string>>('records')
  const frames: Uint8Array[] = []
  author.on('update', (frame: Uint8Array) => frames.push(frame))
  const record = new Y.Map<string>(Object.entries({
    id: 'offline-record', title: 'Original title', priority: 'none', status: 'todo',
    orgUsername: 'quantum-box', repoUsername: 'photon-core', updatedAt: '2026-01-01T00:00:00Z',
  }))
  records.push([record])
  for (let i = 0; i < 20; i++) record.set('title', 'Offline edit ' + i)
  const missing = frames.shift()!
  const writer = await context.newPage()
  await writer.route('**/writer', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await writer.goto('/writer')
  await appendHistory(writer, frames)

  // Pause after the real worker has read the prefix, before the provider
  // starts. Make a second tab supply the update those edits depend on.
  await page.addInitScript((key) => {
    const getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'updates' && this.transaction.db.name === key) {
        const range = args[0]
        console.log('history cursor', range instanceof IDBKeyRange ? range.lower : 0)
      }
      return getAll.apply(this, args)
    }
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (!String(url).includes('history.worker.')) return
        this.addEventListener('message', (event) => {
          event.stopImmediatePropagation()
          window.addEventListener('release-history', () => {
            this.dispatchEvent(new MessageEvent('message', { data: event.data }))
          }, { once: true })
          console.log('history ready', event.data?.last)
        }, { once: true })
      }
    }
  }, name)
  const cursors: string[] = []
  page.on('console', (log) => {
    if (log.text().startsWith('history cursor')) cursors.push(log.text())
  })
  const history = page.waitForEvent('console', (log) => log.text().startsWith('history ready'))
  const listing = Promise.withResolvers<void>()
  await page.route('**/v1/graphql', async (route) => {
    if (route.request().postDataJSON().query.includes('LibraryClientRepoData')) await listing.promise
    await route.continue()
  })
  try {
    await page.goto('/home', { waitUntil: 'domcontentloaded' })
    expect((await history).text()).toBe('history ready 20')
    await appendHistory(writer, [missing])
    await page.evaluate(() => window.dispatchEvent(new Event('release-history')))
    await expect(page.getByText('Offline edit 19', { exact: true })).toBeVisible()
    expect(cursors).toEqual(['history cursor 21'])
  } finally {
    listing.resolve()
  }
  await expect(page.getByText('Prepare release notes', { exact: true })).toBeVisible()
})
