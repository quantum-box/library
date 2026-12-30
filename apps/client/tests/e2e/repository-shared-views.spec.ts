import type { Browser, Page } from '@playwright/test'
import { expect, test } from './test-fixtures'
import { e2eAuthState } from './auth-state'
import { data, id } from './repository-view-helpers'

const endpoint = 'http://127.0.0.1:50063/v1beta/repos/quantum-box/photon-core/views'
const origin = e2eAuthState.origins[0]
const otherEditor = { authorization: 'Bearer dev:editor' }
const otherId = 'seed-data-202'

async function viewer(browser: Browser) {
  const account = { ...JSON.parse(origin.localStorage[0].value),
    accessToken: 'dev:ren', userId: 'library-e2e-ren', username: 'Ren', email: 'ren@local.test' }
  const context = await browser.newContext({ storageState: {
    cookies: [], origins: [{ origin: origin.origin, localStorage: [
      { name: 'library_auth', value: JSON.stringify(account) },
    ] }],
  } })
  return context.newPage()
}

async function create(page: Page, name: string, layout: string, shared = true) {
  await page.getByTestId('add-view').click()
  const dialog = page.getByRole('dialog', { name: 'New view' })
  await expect(dialog.getByRole('button', { name: 'Only me' })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('textbox', { name: 'View name' }).fill(name)
  if (shared) {
    await dialog.getByRole('button', { name: 'Shared', exact: true }).click()
    await expect(dialog).toContainText('Repository members')
  }
  await dialog.getByTestId(`new-${layout}-view`).click()
  const tab = page.getByRole('button', { name, exact: true })
  await expect(tab).toHaveAttribute('aria-current', 'page')
  await expect(tab).toHaveAccessibleDescription(shared ? 'Shared' : 'Only me')
  return tab
}

async function togglePriority(page: Page) {
  await page.getByTestId('library-table-columns-menu').click()
  await page.getByTestId('library-table-column-toggle-prop-priority').click()
  await page.keyboard.press('Escape')
}

async function filterTodo(page: Page) {
  await page.getByTestId('repository-filter').click()
  await page.getByRole('dialog').getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Todo' }).click()
  await page.keyboard.press('Escape')
}

async function save(page: Page) {
  await page.getByTestId('save-view').click()
  await expect(page.getByTestId('save-view')).toHaveCount(0)
}

test('shares only saved timeline columns and widths with another reader', async ({ page, browser }) => {
  await page.goto(data)
  await create(page, 'Project dates', 'timeline')
  await togglePriority(page)
  const name = (client: Page) => client.getByRole('separator', { name: 'Resize Name' })
  const row = (client: Page) => client.getByTestId(`timeline-row-${id}`)
  await name(page).press('Shift+ArrowLeft')
  await expect(name(page)).toHaveAttribute('aria-valuenow', '220')
  await expect(row(page)).toContainText('High')
  const reader = await viewer(browser)
  try {
    await reader.goto(page.url())
    await expect(name(reader)).toHaveAttribute('aria-valuenow', '252')
    await expect(row(reader)).not.toContainText('High')
    await save(page)
    await reader.reload()
    await expect(name(reader)).toHaveAttribute('aria-valuenow', '220')
    await expect(row(reader)).toContainText('High')
    await name(reader).press('ArrowRight')
    await expect(name(reader)).toHaveAttribute('aria-valuenow', '228')
    await expect(reader.getByTestId('save-view')).toHaveCount(0)
    await page.reload()
    await expect(name(page)).toHaveAttribute('aria-valuenow', '220')
  } finally {
    await reader.context().close()
  }
})

test('shares a named list and its saved settings, never personal views or unsaved changes', async ({ page, browser }) => {
  await page.goto(data)
  await create(page, 'Personal inbox', 'list', false)
  const team = await create(page, 'Team inbox', 'list')
  const link = page.url()
  expect(link).toContain('view=shared-')
  expect(link).not.toContain('inbox')
  await togglePriority(page)
  await filterTodo(page)
  const row = `repository-list-row-${id}`
  const other = `repository-list-row-${otherId}`
  await expect(page.getByTestId(row)).not.toContainText('High')
  await expect(page.getByTestId(other)).toHaveCount(0)
  const reader = await viewer(browser)
  try {
    await reader.goto(link)
    await expect(reader.getByRole('button', { name: 'Team inbox', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(reader.getByRole('button', { name: 'Personal inbox', exact: true })).toHaveCount(0)
    await expect(reader.getByTestId(row)).toContainText('High')
    await expect(reader.getByTestId(other)).toBeVisible()
    await save(page)
    await expect(team).toHaveAccessibleDescription('Shared')
    await reader.reload()
    await expect(reader.getByTestId(row)).toBeVisible()
    await expect(reader.getByTestId(row)).not.toContainText('High')
    await expect(reader.getByTestId(other)).toHaveCount(0)
    await reader.getByTestId('add-view').click()
    await expect(reader.getByRole('dialog').getByRole('button', { name: 'Shared', exact: true })).toBeDisabled()
    await reader.keyboard.press('Escape')
    await reader.getByTestId('view-options').click()
    await expect(reader.getByTestId('rename-view')).toHaveAttribute('aria-disabled', 'true')
    await expect(reader.getByTestId('delete-view')).toHaveAttribute('aria-disabled', 'true')
    await reader.keyboard.press('Escape')
    await togglePriority(reader)
    await expect(reader.getByTestId(row)).toContainText('High')
    await expect(reader.getByTestId('save-view')).toHaveCount(0)
    await reader.getByTestId('copy-view-changes').click()
    await expect(reader.getByRole('navigation', { name: /data views/i }).locator('[aria-current="page"]')).toHaveAccessibleDescription('Only me')
    await expect(reader.getByTestId(row)).toContainText('High')
    await page.reload()
    await expect(page.getByTestId(row)).toBeVisible()
    await expect(page.getByTestId(row)).not.toContainText('High')
  } finally {
    await reader.context().close()
  }
})

test('shares a copy and preserves its original, handles rename, discard, deletion and expired links', async ({ page }) => {
  await page.goto(data)
  const source = await create(page, 'My layout', 'table', false)
  const row = page.getByTestId(`library-table-row-${id}`)
  await togglePriority(page)
  await page.getByTestId('view-options').click()
  await page.getByTestId('share-view-copy').click()
  const dialog = page.getByRole('dialog', { name: 'Share a copy' })
  await dialog.getByRole('textbox').fill('Daily review')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  const shared = page.getByRole('button', { name: 'Daily review', exact: true })
  await expect(shared).toHaveAttribute('aria-current', 'page')
  await expect(source).toHaveAccessibleDescription('Only me')
  await expect(row).not.toContainText('High')
  const link = page.url()
  await togglePriority(page)
  await expect(row).toContainText('High')
  await page.getByTestId('discard-view-changes').click()
  await expect(row).not.toContainText('High')
  await togglePriority(page)
  await shared.dblclick()
  const rename = page.getByRole('dialog', { name: 'Rename view' })
  await expect(rename).toContainText('Repository members')
  await rename.getByRole('textbox').fill('Weekly review')
  await rename.getByRole('button', { name: 'Rename view' }).click()
  await expect(rename).toHaveCount(0)
  await save(page)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Weekly review', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(row).toContainText('High')
  await page.getByTestId('view-options').click()
  await page.getByTestId('delete-view').click()
  const remove = page.getByRole('dialog', { name: 'Delete view?' })
  await expect(remove).toContainText('for all members')
  await remove.getByRole('button', { name: 'Delete view' }).click()
  await expect(source).toBeVisible()
  await expect(page.getByRole('button', { name: 'Weekly review', exact: true })).toHaveCount(0)
  await source.click()
  await expect(row).not.toContainText('High')
  await page.goto(link)
  await expect(page.getByText(/shared view is missing/i)).toBeVisible()
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await expect(row).toContainText('High')
})

test('keeps a stale draft local and does not overwrite another editor', async ({ page }) => {
  await page.goto(data)
  await create(page, 'Release plan', 'table')
  await filterTodo(page)
  const { items: [saved] } = await (await page.request.get(endpoint, { headers: otherEditor })).json()
  const response = await page.request.put(`${endpoint}/${saved.id}?revision=${saved.revision}`, {
    headers: otherEditor, data: { ...saved.definition, name: 'Revised plan' },
  })
  expect(response.ok()).toBe(true)
  await page.getByTestId('save-view').click()
  await expect(page.getByRole('alert').filter({ hasText: 'Someone changed this view' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Revised plan', exact: true })).toHaveAttribute('aria-current', 'page')
  await page.reload()
  await expect(page.getByTestId('copy-view-changes')).toBeVisible()
  await expect(page.getByTestId(`library-table-row-${otherId}`)).toHaveCount(0)
  await page.getByTestId('discard-view-changes').click()
  await expect(page.getByTestId(`library-table-row-${otherId}`)).toBeVisible()
  const { items } = await (await page.request.get(endpoint, { headers: otherEditor })).json()
  expect(items).toEqual([{ ...saved, revision: 2, definition: { ...saved.definition, name: 'Revised plan' } }])
})

test('keeps an unsaved personal copy if another editor removes the shared view', async ({ page }) => {
  await page.goto(data)
  await create(page, 'Review queue', 'list')
  await filterTodo(page)
  const { items: [saved] } = await (await page.request.get(endpoint, { headers: otherEditor })).json()
  const response = await page.request.delete(`${endpoint}/${saved.id}?revision=${saved.revision}`, { headers: otherEditor })
  expect(response.ok()).toBe(true)
  await page.getByTestId('save-view').click()
  await page.getByRole('button', { name: 'Make a personal copy', exact: true }).click()
  const copy = page.getByRole('button', { name: 'Review queue', exact: true })
  await expect(copy).toHaveAccessibleDescription('Only me')
  await expect(page.getByTestId(`repository-list-row-${id}`)).toBeVisible()
  await expect(page.getByTestId(`repository-list-row-${otherId}`)).toHaveCount(0)
})

test('shared node views save positions and references without record snapshots', async ({ page, browser }) => {
  await page.goto(data)
  await create(page, 'Dependencies', 'workflow')
  await expect(page.getByTestId('workflow-add-record').first()).toBeEnabled()
  await page.getByTestId('workflow-add-record').first().click()
  await expect(page.getByTestId('workflow-node-record')).toHaveCount(1)
  await save(page)
  const { items: [view] } = await (await page.request.get(endpoint, { headers: otherEditor })).json()
  expect(view.definition.canvas.nodes[0].recordId).toBeTruthy()
  expect(JSON.stringify(view)).not.toMatch(/recordSnapshot|Prepare release notes|databaseId/)
  const reader = await viewer(browser)
  try {
    await reader.goto(page.url())
    await expect(reader.getByTestId('workflow-node-record')).toHaveCount(1)
    await expect(reader.getByTestId('copy-view-changes')).toHaveCount(0)
    await reader.getByTestId('workflow-add-record').nth(1).click()
    await expect(reader.getByTestId('workflow-node-record')).toHaveCount(2)
    await reader.getByTestId('discard-view-changes').click()
    await expect(reader.getByTestId('workflow-node-record')).toHaveCount(1)
  } finally {
    await reader.context().close()
  }
})

test('keeps the new node and connection when creating a record refreshes a shared view', async ({ page }) => {
  await page.goto(data)
  await create(page, 'Project map', 'workflow')
  await page.getByTestId('workflow-add-record').first().click()
  const nodes = page.getByTestId('workflow-node-record')
  await expect(nodes).toHaveCount(1)
  const parent = await page.locator('.react-flow__node').first().getAttribute('data-id')
  await page.getByTestId('workflow-new-data').click()
  await page.getByLabel('New data title', { exact: true }).fill('Map out next steps')
  await page.getByLabel('Parent node', { exact: true }).selectOption(parent!)
  await page.locator('form').getByRole('button', { name: 'Add', exact: true }).click()
  await expect(nodes).toHaveCount(2)
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
  await save(page)
  await page.reload()
  await expect(nodes).toHaveCount(2)
  await expect(nodes.filter({ hasText: 'Map out next steps' })).toHaveCount(1)
  await expect(page.locator('.react-flow__edge')).toHaveCount(1)
})

test('reopens a shared batch of nodes at the positions shown before saving', async ({ page }) => {
  await page.goto(data)
  await create(page, 'Reading map', 'workflow')
  await page.getByTestId('workflow-add-all-records').click()
  const positions = () => page.locator('.react-flow__node').evaluateAll((nodes) =>
    nodes.map((node) => {
      const transform = new DOMMatrix(getComputedStyle(node).transform)
      return [node.getAttribute('data-id'), transform.m41, transform.m42]
    }).sort())
  await expect.poll(async () => new Set((await positions()).map(([, x, y]) => `${x},${y}`)).size).toBeGreaterThan(1)
  const arranged = await positions()
  await save(page)
  await page.reload()
  await expect.poll(positions).toEqual(arranged)
  await expect(page.getByTestId('save-view')).toHaveCount(0)
})

test('keeps the chosen name and visibility on a failed write and allows retry', async ({ page }) => {
  await page.goto(data)
  await page.getByTestId('add-view').click()
  const create = page.getByRole('dialog', { name: 'New view' })
  const name = create.getByRole('textbox', { name: 'View name' })
  const shared = create.getByRole('button', { name: 'Shared', exact: true })
  await name.fill('Team board')
  await shared.click()
  await page.route(endpoint, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    await route.fulfill({ status: 503, json: { message: 'Unavailable' } })
  })
  await create.getByTestId('new-board-view').click()
  await expect(create.getByRole('alert')).toContainText('Could not apply')
  await expect(shared).toHaveAttribute('aria-pressed', 'true')
  await expect(name).toHaveValue('Team board')
  await expect(page.getByTestId('view-kanban')).toHaveCount(0)
  await page.unroute(endpoint)
  await create.getByTestId('new-board-view').click()
  await expect(page.getByTestId('view-kanban')).toHaveAccessibleDescription('Shared')
  await expect(page.getByTestId('view-kanban')).toHaveAttribute('aria-current', 'page')
})

test('a shared link requires membership and an unavailable server leaves personal views usable', async ({ page }) => {
  await page.goto(data)
  await create(page, 'Visible privately', 'list', false)
  await create(page, 'Members only', 'timeline')
  const link = page.url()
  await page.route(endpoint, (route) => route.fulfill({ status: 403, json: { message: 'Denied' } }))
  await page.goto(link)
  await expect(page.getByText(/shared view is missing/i)).toBeVisible()
  await expect(page.getByText('Members only')).toHaveCount(0)
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Visible privately', exact: true })).toHaveAccessibleDescription('Only me')
  await expect(page.getByTestId('view-timeline')).toHaveCount(0)
  await create(page, 'Still private', 'board', false)
})

test('keeps the selected tab in view and groups the overflow menu by visibility', async ({ page }) => {
  await page.goto(data)
  await create(page, 'My recent items', 'table', false)
  await create(page, 'My reading list', 'list', false)
  const selected = await create(page, 'Team review', 'list')
  await page.setViewportSize({ width: 390, height: 810 })
  const inStrip = () => selected.evaluate((button) => {
    const tab = button.getBoundingClientRect()
    const strip = button.parentElement!.getBoundingClientRect()
    return tab.left >= strip.left - 1 && tab.right <= strip.right + 1
  })
  await expect.poll(inStrip).toBe(true)
  const all = page.getByTestId('all-views')
  await all.click()
  const menu = page.getByRole('menu')
  await expect(menu).toContainText('Only me')
  await expect(menu).toContainText('Shared')
  await menu.getByRole('menuitem', { name: 'All', exact: true }).click()
  await expect(page.getByTestId('view-table')).toHaveAttribute('aria-current', 'page')
  // The picker should reopen on the very next click, even during a layout switch.
  await all.click()
  await expect(all).toHaveAttribute('aria-expanded', 'true')
  await menu.getByRole('menuitem', { name: 'Team review', exact: true }).click()
  await expect(selected).toHaveAttribute('aria-current', 'page')
  await expect.poll(inStrip).toBe(true)
  await page.setViewportSize({ width: 1800, height: 850 })
  await expect(all).toHaveCount(0)
})

test('copies a stable member link without private search state and has a clipboard fallback', async ({ page }) => {
  await page.goto(data)
  // A test-only clipboard protects the system clipboard in headed runs.
  await page.evaluate(() => {
    let text = ''
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async writeText(value: string) { text = value },
      async readText() { return text },
    } })
  })
  await page.getByTestId('view-options').click()
  const menu = page.getByRole('menu')
  const copy = menu.getByRole('menuitem', { name: 'Copy link', exact: true })
  await expect(menu).toBeVisible()
  await expect(copy).toHaveCount(0)
  await page.keyboard.press('Escape')
  await create(page, 'Shared reading', 'table')
  const address = page.url()
  await page.getByTestId('library-table-global-filter').fill('private')
  await page.getByTestId('view-options').click()
  await copy.click()
  await expect(menu).toContainText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address)
  await page.keyboard.press('Escape')
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await page.getByTestId('view-options').click()
  await copy.click()
  await expect(menu.getByRole('alert')).toContainText('Could not copy URL')
  await expect(menu.getByRole('textbox', { name: 'Copy link' })).toHaveValue(address)
})
