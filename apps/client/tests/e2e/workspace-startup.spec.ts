import { expect, test } from './test-fixtures'
import type { Page } from '@playwright/test'

const detailPath = '/quantum-box/photon-core/data/seed-data-201'
// The dev server also serves a JS module at pglite.wasm?import&url.
// Only delay or fail the binary, after the application has started.
const pgliteAsset = /\/pglite[^/?]*\.wasm(?:\?v=[^&]+)?$/
const storeWorker = /\/store\.worker\.(?:ts|js)(?:\?.*)?$/

for (const [queryName, path, message] of [
  ['LibraryClientMeOrganizations', detailPath, 'Failed to load repositories'],
  ['LibraryClientDataDetail', detailPath, 'Library could not open this page'],
  ['LibraryClientRepoData', '/home', 'Library data could not load'],
]) {
  test(`can retry a stalled ${queryName} request in place`, async ({ page }) => {
    const held = Promise.withResolvers<void>()
    let stalled = true
    await page.route('**/v1/graphql', async (route) => {
      if (stalled && route.request().postDataJSON().query.includes(queryName)) {
        await held.promise
        await route.abort()
        return
      }
      await route.continue()
    })
    try {
      await page.goto(path, { waitUntil: 'domcontentloaded' })
      const error = path === '/home'
        ? page.getByRole('alert').getByText(message, { exact: true })
        : page.getByRole('heading', { name: message })
      await expect(error).toBeVisible({ timeout: 30_000 })
    } finally {
      stalled = false
      held.resolve()
    }
    await page.getByRole('button', { name: 'Try again' }).click()
    if (path === '/home') {
      await expect(page.getByRole('alert')).toHaveCount(0)
      await expect(page.getByText('Prepare release notes', { exact: true })).toBeVisible()
      return
    }
    await expect(page.getByRole('heading', { name: 'Prepare release notes' })).toBeVisible()
    await expect(page.getByTestId('data-editor-share')).toBeEnabled()
  })
}

test('opens a data link while another organization is still loading', async ({ page }) => {
  const held = Promise.withResolvers<void>()
  let waiting = false
  await page.route('**/v1/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON()
    if (query.includes('LibraryClientOrganizationRepos') && variables.org === 'aurora') {
      waiting = true
      await held.promise
    }
    await route.continue()
  })
  const title = page.getByTestId('data-editor-title-input')
  try {
    await page.goto(detailPath, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Prepare release notes' })).toBeVisible()
    await expect.poll(() => waiting).toBe(true)
    await expect(page.getByText('Loading Library data', { exact: true })).toBeHidden()
    await expect(page.getByTestId('data-editor-share')).toBeEnabled()
    await page.getByTestId('data-editor-title').click()
    await title.fill('Editing while the sidebar loads')
  } finally {
    held.resolve()
  }
  await expect(page.getByTestId('organization-picker')).toBeEnabled()
  await expect(title).toHaveValue('Editing while the sidebar loads')
  await title.press('Enter')
  await expect(page.getByTestId('data-editor-save-status')).toHaveAccessibleName('Saved')
  await page.reload()
  await expect(page.getByTestId('data-editor-title')).toHaveText('Editing while the sidebar loads')
})

test('shows the server record before the local database opens', async ({ page }) => {
  const held = Promise.withResolvers<void>()
  let waiting = false
  await page.route(pgliteAsset, async (route) => {
    waiting = true
    await held.promise
    await route.continue()
  })
  try {
    await page.goto(detailPath, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('heading', { name: 'Prepare release notes' })).toBeVisible()
    await expect.poll(() => waiting).toBe(true)
    await expect(page.getByTestId('data-editor-share')).toBeEnabled()
  } finally {
    held.resolve()
  }
})

test('can edit and finish a server save while the local database is stuck opening', async ({ page }) => {
  // The worker accepts the open but never finishes Postgres recovery.
  // Neither the server reply nor the editor should get stuck behind it.
  await page.route(storeWorker, (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `self.onmessage = () => {}
      self.postMessage('ready')`,
  }))
  const started = page.waitForEvent('worker', (worker) => storeWorker.test(worker.url()))
  await page.goto(detailPath, { waitUntil: 'domcontentloaded' })
  await started
  await page.getByTestId('data-editor-title').click()
  const title = page.getByTestId('data-editor-title-input')
  await title.fill('Saved while local recovery is busy')
  await title.press('Enter')
  await expect(page.getByTestId('data-editor-save-status')).toHaveAccessibleName('Saved')
  await page.reload()
  await expect(page.getByTestId('data-editor-title')).toHaveText('Saved while local recovery is busy')
})

test('reopens the latest saved edit read-only if the API goes offline during startup', async ({ page }) => {
  await page.goto(detailPath)
  await expect(page.getByTestId('data-editor-share')).toBeEnabled()
  await page.getByTestId('data-editor-title').click()
  const title = page.getByTestId('data-editor-title-input')
  await title.fill('Available after a reload')
  await title.press('Enter')
  await expect(page.getByTestId('data-editor-save-status')).toHaveAccessibleName('Saved')

  // Leave the app assets available but block both the GraphQL and REST reads.
  const api = /\/v1(?:beta)?\//
  await page.route(api, (route) => route.abort('internetdisconnected'))
  await page.reload()
  const notice = page.getByTestId('data-editor-stale-notice')
  await expect(notice).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Available after a reload' })).toBeVisible()
  await expect(page.getByTestId('data-editor-share')).toBeDisabled()

  await page.unroute(api)
  await notice.getByRole('button', { name: 'Try again' }).click()
  await expect(notice).toBeHidden()
  await expect(page.getByTestId('data-editor-share')).toBeEnabled()
})

test('a failed database download does not block a save or lock out another tab', async ({ page, context }) => {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  await page.route(pgliteAsset, (route) => route.abort('failed'), { times: 1 })
  const failed = page.waitForEvent('requestfailed', (request) => pgliteAsset.test(request.url()))
  await page.goto(detailPath, { waitUntil: 'domcontentloaded' })
  await failed
  await page.getByTestId('data-editor-title').click()
  const input = page.getByTestId('data-editor-title-input')
  await input.fill('Saved without a local cache')
  await input.press('Enter')
  await expect(page.getByTestId('data-editor-save-status')).toHaveAccessibleName('Saved')
  const other = await context.newPage()
  await other.goto('/sync')
  await expect(other.getByText('Pending', { exact: true }).locator('..')).toHaveText('Pending0')
  await page.reload()
  await expect(page.getByTestId('data-editor-title')).toHaveText('Saved without a local cache')
  expect(errors).toEqual([])
})

test('shares pending work between tabs and hands over the local database when the first closes', async ({ page, context }) => {
  const pending = (tab: Page) => tab.getByText('Pending', { exact: true }).locator('..')
  let workers = 0
  const watch = (tab: Page) => tab.on('worker', (worker) => {
    if (storeWorker.test(worker.url())) workers++
  })
  watch(page)
  await page.goto('/sync')
  await expect(pending(page)).toHaveText('Pending0')
  expect(workers).toBe(1)
  const other = await context.newPage()
  watch(other)
  await other.goto('/sync')
  await expect(pending(other)).toHaveText('Pending0')
  expect(workers).toBe(1)

  const create = other.getByRole('button', { name: 'Create test operation' })
  await create.click()
  await expect(pending(other)).toHaveText('Pending1')
  await expect(pending(page)).toHaveText('Pending1')
  await page.close()

  await create.click()
  // The dashboard can poll the optimistic count while the new owner is
  // still opening the store. Reload once the write has been acknowledged.
  await expect(create).toBeEnabled()
  await expect(pending(other)).toHaveText('Pending2')
  expect(workers).toBe(2)
  await other.reload()
  await expect(pending(other)).toHaveText('Pending2')
  expect(workers).toBe(3)
})

test('reopens an existing database without starting Postgres on the UI thread', async ({ page }) => {
  // The first visit creates the database and a real pending operation.
  // The second must still use that same directory, even though opening it
  // on the main thread would block input for the duration of WAL replay.
  const pending = page.getByText('Pending', { exact: true }).locator('..')
  await page.goto('/sync')
  await expect(pending).toHaveText('Pending0')
  const create = page.getByRole('button', { name: 'Create test operation' })
  await create.click()
  await expect(create).toBeEnabled()
  await expect(pending).toHaveText('Pending1')

  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name, version) {
      if (name.includes('/pglite/') && name.includes('library-engine')) {
        throw new Error('Postgres tried to reopen the database on the UI thread')
      }
      return open.call(this, name, version)
    }
  })
  await page.reload()
  await expect(pending).toHaveText('Pending1')
})

test('can still open the store when a WebView blocks workers and database enumeration', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Worker', { value: undefined })
    IDBFactory.prototype.databases = () => new Promise(() => {})
  })
  await page.goto('/sync')
  await expect(page.getByText('Pending', { exact: true }).locator('..')).toHaveText('Pending0')
})

test('recovers from a failed local database start without reloading the tab', async ({ page }) => {
  // A real open failure must release the lock, not start Postgres again on
  // the UI thread. The next attempt in this tab can use the real worker.
  await page.route(storeWorker, (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `self.onmessage = () => self.postMessage('RuntimeError: Aborted()')
      self.postMessage('ready')`,
  }), { times: 1 })
  await page.goto('/sync')
  await expect(page.getByText(/Client: /)).toBeVisible()
  await expect(page.getByText('Pending', { exact: true }).locator('..')).toHaveText('Pending0', { timeout: 25_000 })
})
