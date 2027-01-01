import type { Page } from '@playwright/test'
import { e2eAuthState } from './auth-state'
import { expect, test } from './test-fixtures'

const e2eRepositoryId = 'quantum-box/photon-core'
const e2eApiUrl = 'http://127.0.0.1:50063'

async function openChat(page: Page) {
  // Demo chat has no entry point in the shell; its address still opens it.
  await page.goto('/chat')
}

interface E2eFixtureData {
  id: string
  name: string
  propertyData: Array<{
    propertyId: string
    value: Record<string, unknown>
  }>
}

async function e2eFixtureData(page: Page): Promise<E2eFixtureData[]> {
  const response = await page.request.get(`${e2eApiUrl}/__e2e/state`)
  expect(response.ok()).toBe(true)
  return (await response.json() as { data: E2eFixtureData[] }).data
}

function fixtureDataByIdentifier(data: E2eFixtureData[], identifier: string) {
  return data.find((item) => item.propertyData.some((property) => (
    property.propertyId === 'prop-identifier' && property.value.id === identifier
  )))
}

function fixtureProperty(data: E2eFixtureData, propertyId: string) {
  return data.propertyData.find((property) => property.propertyId === propertyId)?.value
}

async function seedCreatedFixtureProperties(
  page: Page,
  data: E2eFixtureData,
  priority: string,
  body: string,
) {
  const response = await page.request.post(`${e2eApiUrl}/v1/graphql`, {
    data: {
      query: 'mutation LibraryClientUpdateData { updateData { id } }',
      variables: {
        input: {
          orgUsername: 'quantum-box',
          repoUsername: 'photon-core',
          dataId: data.id,
          dataName: data.name,
          propertyData: [
            { propertyId: 'prop-priority', value: { select: priority } },
            { propertyId: 'prop-description', value: { markdown: body } },
          ],
        },
      },
    },
  })
  expect(response.ok()).toBe(true)
}

/**
 * Board, workflow and timeline views are opt-in, so a test that wants one adds
 * it the way a user would — from the new view menu.
 */
async function addDatabaseView(page: Page, type: 'board' | 'workflow' | 'timeline') {
  await page.getByTestId('add-view').click()
  await page.getByTestId(`new-${type}-view`).click()
}

async function selectCreateRepository(page: Page) {
  const repository = page.getByTestId('create-record-repository')
  await repository.selectOption(e2eRepositoryId)
  await expect(repository).toHaveValue(e2eRepositoryId)
}

test.describe('Library shell', () => {
  test('keeps a wrapped data name visible while editing and resizing', async ({ page }) => {
    const name = 'A long data name that wraps across several lines when the editor is narrow'
    const response = await page.request.post(`${e2eApiUrl}/v1/graphql`, {
      data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: { input: { orgUsername: 'quantum-box', repoUsername: 'photon-core', dataId: 'seed-data-201', dataName: name } },
      },
    })
    expect(response.ok()).toBe(true)

    await page.setViewportSize({ width: 500, height: 800 })
    await page.goto('/quantum-box/photon-core/data/seed-data-201')
    const title = page.getByTestId('data-editor-title')
    await expect(title).toHaveText(name)
    const titleHeight = (await title.boundingBox())!.height
    expect(titleHeight).toBeGreaterThan(40)
    const input = page.getByTestId('data-editor-title-input')
    for (const offset of [3, 50]) {
      const point = await title.evaluate((element, index) => {
        const range = document.createRange()
        range.setStart(element.firstChild!, index)
        range.setEnd(element.firstChild!, index + 1)
        const rect = range.getBoundingClientRect()
        return { x: rect.left + rect.width * 0.2, y: rect.top + rect.height / 2 }
      }, offset)
      await page.mouse.click(point.x, point.y)
      await expect(input).toHaveJSProperty('selectionStart', offset)
      await expect(input).toHaveJSProperty('selectionEnd', offset)
      await input.press('Escape')
    }
    await title.click()
    await expect(input).toHaveValue(name)
    await expect(input).toHaveJSProperty('selectionStart', await input.evaluate((element: HTMLTextAreaElement) => element.selectionEnd))
    expect((await input.boundingBox())!.height).toBeGreaterThanOrEqual(titleHeight - 1)
    await input.fill('Short name')
    const shortHeight = (await input.boundingBox())!.height
    expect(shortHeight).toBeLessThan(titleHeight)
    await input.fill(name)
    await page.setViewportSize({ width: 390, height: 800 })
    expect((await input.boundingBox())!.height).toBeGreaterThan(shortHeight)
    await input.press('Enter')
    await expect(title).toHaveText(name)
  })

  test('creates data from Home and opens it in its editor', async ({ page }) => {
    const title = `E2E smoke data ${Date.now()}`

    await page.goto('/')

    await expect(page).toHaveURL(/\/home/)
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'New data', exact: true }).click()

    // Only the repository is asked for; the name is written in the editor.
    await expect(page.getByTestId('create-record-modal')).toBeVisible()
    await selectCreateRepository(page)
    await page.getByTestId('create-record-submit').click()

    await expect(page.getByTestId('create-record-modal')).toBeHidden()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data\/[^/?]+/)
    const titleInput = page.getByTestId('data-editor-title-input')
    await expect(titleInput).toBeFocused()
    await expect(titleInput).toHaveValue('Untitled')
    await page.keyboard.type(title)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('data-editor-title')).toHaveText(title)
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    await page.getByTestId('data-editor-title').click()
    await expect(titleInput).toHaveJSProperty('selectionStart', await titleInput.evaluate((element: HTMLTextAreaElement) => element.selectionEnd))
    await titleInput.press('Escape')

    // Back in the repository table, nothing else gets created and opened.
    const created = (await e2eFixtureData(page)).length
    await page.getByRole('button', { name: 'Back to data' }).click()
    await expect(page.getByTestId('library-table-view')).toBeVisible()
    await expect(page.locator('tbody tr', { hasText: title })).toBeVisible()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data(\?|$)/)
    expect((await e2eFixtureData(page)).length).toBe(created)

    await page.getByTestId('library-table-global-filter').fill(title)
    await expect(page.locator('tbody tr', { hasText: title })).toBeVisible()
  })

  test('redirects the removed all-repositories data page to Home', async ({ page }) => {
    await page.goto('/databases')

    await expect(page).toHaveURL(/\/home$/)
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible()
    await expect(page.getByTestId('library-table-view')).toHaveCount(0)
  })

  test('opens an old record address in the repository that holds the record', async ({ page }) => {
    await page.goto('/databases/seed-data-201')
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data\/seed-data-201$/)
    await expect(page.getByTestId('data-editor-title')).toBeVisible()

    await page.goto('/databases/no-such-record')
    const state = page.getByTestId('record-route-state')
    await expect(state.getByRole('alert')).toContainText('no-such-record')
    await expect(state.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  })

  test('offers a retry when the repositories cannot be read', async ({ page }) => {
    let down = true
    // The listing also asks a fallback host, so the outage covers every API host.
    await page.route(/\/v1(beta)?\/(graphql|repos)/, (route) => down
      ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      : route.fallback())
    await page.goto('/quantum-box/photon-core/data?view=board')
    const retry = page.getByRole('main').getByRole('button', { name: 'Try again' })
    await expect(retry).toBeVisible()
    down = false
    await retry.click()
    await expect(page.getByTestId('database-view-tabs').or(page.getByTestId('add-view'))).toBeVisible()
    await expect(retry).toHaveCount(0)
  })

  test('opens the new-data form from Home and names it there', async ({ page }) => {
    const title = `E2E named data ${Date.now()}`

    await page.goto('/home')
    await page.getByRole('button', { name: 'New data', exact: true }).first().click()
    await expect(page.getByTestId('create-record-modal')).toBeVisible()
    await selectCreateRepository(page)
    await page.getByLabel(/Data name/i).fill(title)
    await page.getByLabel(/Data name/i).press('Enter')

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data\/[^/?]+/)
    await expect(page.getByTestId('data-editor-title')).toHaveText(title)
    await expect(page.getByTestId('data-editor-title-input')).toHaveCount(0)
  })

  test('does not create data when leaving Home with the new-data form open', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data')
    await expect(page.getByTestId('library-table-view')).toBeVisible()

    await page.getByTestId('view-home').click()
    await expect(page).toHaveURL(/\/home$/)
    await page.getByRole('button', { name: 'New data', exact: true }).first().click()
    await expect(page.getByTestId('create-record-modal')).toBeVisible()

    const createDataRequest = page.waitForRequest(
      (request) => request.method() === 'POST' && request.postData()?.includes('LibraryClientAddData') === true,
      { timeout: 1_000 },
    ).then(() => true, () => false)

    await page.goBack()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data(\?|$)/)
    await expect(page.getByTestId('library-table-view')).toBeVisible()
    expect(await createDataRequest).toBe(false)
  })

  test('switches between table, board, workflow, timeline, and chat views', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data')
    await addDatabaseView(page, 'board')
    await addDatabaseView(page, 'workflow')
    await addDatabaseView(page, 'timeline')

    await page.getByTestId('view-kanban').click()

    await expect(page).toHaveURL(/view=/)
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible()
    await expect(page.getByTestId('repository-board')).toBeVisible()

    await page.getByTestId('view-workflow').click()

    await expect(page).toHaveURL(/view=/)
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible()
    await expect(page.getByTestId('workflow-canvas')).toBeVisible()
    await expect(page.getByTestId('workflow-elements-panel')).toBeVisible()
    await expect(page.getByTestId('workflow-template-business-flow')).toBeVisible()
    await expect(page.getByTestId('workflow-template-tree')).toBeVisible()
    await expect(page.getByText('Node view', { exact: true }).last()).toBeVisible()
    await expect(page.locator('.react-flow__controls')).toBeVisible()

    await page.getByTestId('view-timeline').click()

    await expect(page).toHaveURL(/view=/)
    await expect(page.getByTestId('timeline-view')).toBeVisible()
    await expect(page.getByTestId('timeline-scale-day')).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('timeline-scale-month').click()
    await expect(page.getByTestId('timeline-scale-month')).toHaveAttribute('aria-pressed', 'true')

    await openChat(page)

    await expect(page).toHaveURL(/\/chat$/)
    await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()
    await expect(page.getByText('Library Chat')).toBeVisible()
  })

  test('supports global keyboard shortcuts for fast navigation and creation', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data')
    await page.keyboard.press('?')
    await expect(page.getByTestId('keyboard-shortcuts-panel')).toContainText('Toggle table or board')
    await page.keyboard.press('Escape')

    // The board toggle switches to a board the user has added; without one
    // there is nothing to toggle to.
    await addDatabaseView(page, 'board')
    await page.getByTestId('view-table').click()

    await expect(page.getByTestId('library-table-add-row').locator('kbd').filter({ hasText: 'C' })).toBeVisible()
    await expect(page.locator('kbd').filter({ hasText: '/' }).first()).toBeVisible()

    await page.keyboard.press('ControlOrMeta+F')
    await expect(page.getByTestId('library-table-global-filter')).toBeFocused()

    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+B')
    await expect(page).toHaveURL(/view=/)
    await expect(page.getByTestId('repository-board')).toBeVisible()

    // Demo chat is not offered, and its old sequence must not start a new record.
    await page.keyboard.press('g')
    await page.keyboard.press('c')
    await expect(page.getByTestId('create-record-modal')).toHaveCount(0)
    await expect(page).toHaveURL(/\/data\?view=/)

    await page.keyboard.press('g')
    await page.keyboard.press('h')
    await expect(page).toHaveURL(/\/home$/)
    await expect(page.getByTestId('view-home').locator('kbd')).toHaveText('G H')

    await page.keyboard.press('g')
    await page.keyboard.press('s')
    await expect(page).toHaveURL(/\/sync$/)

    await page.keyboard.press('?')
    const shortcuts = page.getByTestId('keyboard-shortcuts-panel')
    await expect(shortcuts).toContainText('Home')
    await expect(shortcuts).not.toContainText('Chat')
    await expect(shortcuts).not.toContainText('Toggle table or board')
    await page.keyboard.press('Escape')
    await page.keyboard.press('g')
    await page.keyboard.press('b')
    await expect(page).toHaveURL(/\/sync$/)

    await page.keyboard.press('c')
    await expect(page).toHaveURL(/\/home$/)
    await expect(page.getByTestId('create-record-modal')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('create-record-modal')).toHaveCount(0)

    await page.keyboard.press('Meta+K')
    await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Search Library' })).toBeVisible()
    await expect(page.getByTestId('keyboard-shortcuts-panel')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Search Library' })).toHaveCount(0)

    await page.keyboard.press('Shift+/')
    await expect(page.getByTestId('keyboard-shortcuts-panel')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('keyboard-shortcuts-panel')).toHaveCount(0)
  })

  test('leaves the Mac text editing keys alone', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
    })
    await page.goto('/quantum-box/photon-core/data')
    const filter = page.getByTestId('library-table-global-filter')
    await expect(filter).toBeVisible()

    // Ctrl moves the caret on a Mac; only ⌘ reaches the app's own shortcuts.
    await page.keyboard.press('Control+f')
    await page.keyboard.press('Control+b')
    await expect(filter).not.toBeFocused()
    await expect(page).toHaveURL(/\/data$/)
    await page.keyboard.press('Meta+f')
    await expect(filter).toBeFocused()

    // Bold and find in a record must not leave it for the data list.
    await page.goto('/quantum-box/photon-core/data/seed-data-201')
    const record = page.url()
    const body = page.locator('.record-body-blocknote [contenteditable="true"]').first()
    await body.click()
    for (const key of ['Meta+b', 'Meta+f', 'Control+f', 'Control+b']) await page.keyboard.press(key)
    await page.waitForTimeout(500)
    expect(page.url()).toBe(record)
    await expect(body).toBeFocused()
  })

  test('keeps workspace search in sight whether or not the sidebar is pinned', async ({ page }) => {
    await page.goto('/home')
    const search = page.getByRole('dialog').getByRole('combobox', { name: 'Search Library' })
    const headerSearch = page.getByRole('main').getByRole('button', { name: /Search Library/ })

    await page.getByTestId('open-command-palette').click()
    await expect(search).toBeVisible()
    await expect(page.getByRole('option', { name: /Ask Library/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(headerSearch).toHaveCount(0)

    await page.getByTestId('toggle-side-nav').click()
    await page.mouse.move(700, 400)
    await expect(page.getByTestId('open-command-palette')).toBeHidden()
    await headerSearch.click()
    await expect(search).toBeVisible()
  })

  test('shows no status or priority for a repository of plain documents', async ({ page }) => {
    await page.request.post(`${e2eApiUrl}/__e2e/adopted-organization`)
    await page.goto('/adopted/handbook')
    const overview = page.getByTestId('repository-page')
    await expect(overview.getByRole('link', { name: /Imported organization guide/ })).toBeVisible()
    await expect(overview.getByRole('complementary')).toHaveCount(0)
    await expect(overview.getByText('Open', { exact: true })).toHaveCount(0)
    await expect(overview.getByText('Backlog', { exact: true })).toHaveCount(0)
    await expect(overview.getByText('None', { exact: true })).toHaveCount(0)
    await expect(overview.getByRole('heading', { name: 'Labels' })).toHaveCount(0)

    await page.goto('/quantum-box/photon-core')
    await expect(overview.getByText('Open', { exact: true })).toBeVisible()
    await expect(overview.getByText('In Progress', { exact: true })).toBeVisible()
  })

  test('adds database items to the workflow canvas', async ({ page }) => {
    test.setTimeout(120_000)

    const canvasDatabase = e2eRepositoryId

    await page.goto(`/databases/workflow?database=${encodeURIComponent(canvasDatabase)}`)
    await addDatabaseView(page, 'workflow')

    await page.getByTestId('workflow-add-record').first().click()
    await page.getByTestId('workflow-template-tree').click()
    await page.getByTestId('workflow-add-record').nth(1).click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data/)
    await expect(page).toHaveURL(/view=/)
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible()
    await expect(page.getByTestId('workflow-node-record')).toHaveCount(2)
    await expect(page.getByTestId('workflow-node-record').getByText('Backlog', { exact: true })).toHaveCount(0)

    const sourceHandle = page.getByTestId('workflow-handle-source').first()
    const targetHandle = page.getByTestId('workflow-handle-target').nth(1)
    const sourceBox = await sourceHandle.boundingBox()
    const targetBox = await targetHandle.boundingBox()
    expect(sourceBox).toBeTruthy()
    expect(targetBox).toBeTruthy()
    if (sourceBox && targetBox) {
      await sourceHandle.click()
      await targetHandle.click()
      await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    }
    await expect(page.getByTestId('workflow-persistence-status')).toHaveAttribute(
      'data-saved-signature',
      'tree:2:1'
    )
    await page.waitForTimeout(500)

    await page.reload()
    await expect(page.getByTestId('workflow-node-record')).toHaveCount(2)
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await expect(page.getByTestId('workflow-node-record').getByText('Backlog', { exact: true })).toHaveCount(0)

    await page.getByTestId('workflow-node-record').first().getByText('Prepare release notes', { exact: true }).dblclick()
    await expect(page.getByTestId('data-editor-page')).toBeVisible()
    await page.getByTestId('data-editor-back').click()
    await expect(page.getByTestId('workflow-node-record')).toHaveCount(2)

    const firstNode = page.locator('.react-flow__node').first()
    const beforeDrag = await firstNode.boundingBox()
    expect(beforeDrag).toBeTruthy()
    if (beforeDrag) {
      await page.mouse.move(beforeDrag.x + beforeDrag.width / 2, beforeDrag.y + beforeDrag.height / 2)
      await page.mouse.down()
      await page.mouse.move(beforeDrag.x + beforeDrag.width / 2 + 220, beforeDrag.y + beforeDrag.height / 2 + 100, {
        steps: 8,
      })
      await page.mouse.up()
      const afterDrag = await firstNode.boundingBox()
      expect(Math.abs((afterDrag?.x ?? beforeDrag.x) - beforeDrag.x)).toBeGreaterThan(10)
    }

    await page.getByTestId('toggle-workflow-items').click()
    await expect(page.getByTestId('workflow-elements-panel')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Items' })).toBeVisible()
    await page.getByTestId('toggle-workflow-items').click()
    await expect(page.getByTestId('workflow-elements-panel')).toBeVisible()

    await page.getByTestId('toggle-side-nav').click()
    await expect(page.getByTestId('view-home').getByText('Home')).toBeHidden()
    await expect(page.getByTestId('side-nav')).toBeHidden()
    await expect(page.getByTestId('reveal-side-nav')).toBeVisible()
    await page.mouse.move(1, 200)
    await expect(page.getByTestId('side-nav')).toBeVisible()
    await expect(page.getByTestId('side-nav').getByRole('button', { name: 'Pin sidebar' })).toBeVisible()
    await page.mouse.move(500, 200)
    await expect(page.getByTestId('side-nav')).toBeHidden()
    await page.getByTestId('reveal-side-nav').focus()
    await expect(page.getByTestId('side-nav')).toBeVisible()
    await page.getByTestId('toggle-side-nav').click()
    await expect(page.getByTestId('view-home').getByText('Home')).toBeVisible()

    await page.getByTestId('toggle-side-nav').click()
    await page.mouse.move(500, 200)
    await page.getByTestId('reveal-side-nav').click()
    await page.mouse.move(500, 200)
    await expect(page.getByTestId('side-nav')).toBeVisible()
    await expect(page.getByTestId('reveal-side-nav')).toHaveCount(0)
  })

  test('uses repository relations and properties in the node view', async ({ page }, testInfo) => {
    await page.request.post(`${e2eApiUrl}/v1/graphql`, { data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { orgUsername: 'quantum-box', repoUsername: 'photon-core', propertyName: 'children', displayName: 'Children', propertyType: 'RELATION', meta: { relation: 'db_main' } } },
    } })
    await page.goto('/quantum-box/photon-core/data')
    await addDatabaseView(page, 'workflow')
    await page.getByTestId('workflow-template-tree').click()
    await page.getByTestId('workflow-add-record').first().click()
    await page.getByTestId('workflow-add-record').nth(1).click()
    await page.getByTestId('workflow-display-settings').click()
    const cards = page.getByTestId('workflow-node-record')
    await expect(cards.getByText('High', { exact: true })).toHaveCount(0)
    await expect(cards.getByText('Todo', { exact: true })).toHaveCount(0)
    await page.getByRole('checkbox', { name: 'Priority', exact: true }).check()
    await expect(cards.getByText('High', { exact: true })).toBeVisible()
    await page.getByRole('checkbox', { name: 'Priority', exact: true }).uncheck()
    await expect(cards.getByText('High', { exact: true })).toHaveCount(0)
    await page.getByRole('checkbox', { name: 'Status', exact: true }).check()
    await expect(cards.getByText('Todo', { exact: true })).toBeVisible()
    await page.getByRole('checkbox', { name: 'Status', exact: true }).uncheck()
    await expect(cards.getByText('Todo', { exact: true })).toHaveCount(0)
    await page.getByRole('checkbox', { name: 'Priority', exact: true }).check()
    await page.getByLabel('Connections', { exact: true }).selectOption('e2e-property-1')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Auto arrange', exact: true }).click()
    await page.getByTestId('workflow-handle-source').first().click()
    await page.getByTestId('workflow-handle-target').nth(1).click()
    await expect.poll(async () => {
      const data = await e2eFixtureData(page)
      return fixtureProperty(data[0], 'e2e-property-1')?.dataIds
    }).toEqual(['seed-data-202'])
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await page.getByRole('button', { name: 'Auto arrange', exact: true }).click()
    await page.getByRole('button', { name: 'Collapse branch', exact: true }).click()
    await expect(page.getByTestId('workflow-node-record')).toHaveCount(1)
    await expect(page.getByTestId('workflow-persistence-status')).toHaveText('Saved')
    await page.reload()
    await page.getByTestId('workflow-display-settings').click()
    await expect(page.getByLabel('Connections', { exact: true })).toHaveValue('e2e-property-1')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Expand branch', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Expand all', exact: true }).click()
    await expect(page.getByTestId('workflow-node-record')).toHaveCount(2)
    const firstNodeId = await page.locator('.react-flow__node').first().getAttribute('data-id')
    await page.getByTestId('workflow-new-data').click()
    await page.getByLabel('New data title', { exact: true }).fill('Revenue per customer')
    await page.getByLabel('Parent node', { exact: true }).selectOption(firstNodeId!)
    await page.locator('form').getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByTestId('workflow-node-record')).toHaveCount(3)
    await expect(page.locator('.react-flow__edge')).toHaveCount(2)
    await expect(page.getByLabel('New data title', { exact: true })).toHaveCount(0)
    // Every control above the canvas fits on one row.
    expect((await page.getByTestId('workflow-toolbar').boundingBox())!.height).toBeLessThanOrEqual(41)
    await page.getByRole('button', { name: 'Auto arrange', exact: true }).click()
    await expect(page.getByTestId('workflow-persistence-status')).toHaveText('Saved')
    await page.screenshot({ path: testInfo.outputPath('node-view.png'), fullPage: true })
  })

  test('syncs workflow canvas changes between browser tabs', async ({ page, browser }) => {
    test.setTimeout(90_000)
    const canvasDatabase = e2eRepositoryId

    await page.goto(`/databases/workflow?database=${encodeURIComponent(canvasDatabase)}`)
    await page.getByTestId('add-view').click()
    await page.getByTestId('new-workflow-view').click()
    const defaultWorkflowView = `${canvasDatabase}:workflow`
    await expect.poll(() => new URL(page.url()).searchParams.get('view')).not.toBe(defaultWorkflowView)
    const sharedViewUrl = page.url()
    const secondContext = await browser.newContext({ storageState: e2eAuthState })
    const secondPage = await secondContext.newPage()
    await secondPage.goto(sharedViewUrl)
    // Both tabs are in the room before either edits.
    await expect(page.getByTestId('sync-presence-status')).toHaveText('Synced', { timeout: 15_000 })
    await expect(secondPage.getByTestId('sync-presence-status')).toHaveText('Synced', { timeout: 15_000 })

    await page.getByTestId('workflow-add-record').first().click()
    await expect(page.getByTestId('workflow-persistence-status')).toHaveAttribute(
      'data-saved-signature',
      'business-flow:1:0',
      { timeout: 15_000 }
    )

    await expect(secondPage.locator('.react-flow__node')).toHaveCount(1, {
      timeout: 15_000,
    })

    const secondNode = secondPage.locator('.react-flow__node').first()
    const beforeTransform = await secondNode.getAttribute('style')
    const firstNode = page.locator('.react-flow__node').first()
    const beforeDrag = await firstNode.boundingBox()
    expect(beforeDrag).toBeTruthy()

    if (beforeDrag) {
      await page.mouse.move(beforeDrag.x + beforeDrag.width / 2, beforeDrag.y + beforeDrag.height / 2)
      await page.mouse.down()
      await page.mouse.move(beforeDrag.x + beforeDrag.width / 2 + 180, beforeDrag.y + beforeDrag.height / 2 + 80, {
        steps: 8,
      })
      await page.mouse.up()
    }

    await expect
      .poll(async () => secondNode.getAttribute('style'), { timeout: 15_000 })
      .not.toBe(beforeTransform)

    await secondContext.close()
  })

  test('preserves the selected database when switching database views', async ({ page }) => {
    await page.goto('/home')

    await page.getByTestId('database-quantum-box/photon-core').click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data$/)
    await expect(page.getByTestId('selected-database-pill')).toHaveText('Repository data')

    await page.getByTestId('repository-tabs').getByRole('link', { name: 'Overview', exact: true }).click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core$/)
    await expect(page.getByTestId('repository-page')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'photon-core', exact: true })).toBeVisible()
    await expect(page.getByText('Library E2E repository')).toBeVisible()
    await expect(page.getByTestId('database-quantum-box/photon-core')).toHaveAttribute(
      'aria-current',
      'page',
    )

    await page.getByTestId('repository-tabs').getByRole('link', { name: 'Data', exact: true }).click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data$/)
    await expect(page.getByTestId('selected-database-pill')).toHaveText('Repository data')

    await addDatabaseView(page, 'board')
    await addDatabaseView(page, 'workflow')

    await page.getByTestId('view-kanban').click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data/)
    await expect(page).toHaveURL(/view=/)
    await expect(page.getByTestId('repository-board')).toBeVisible()
    await expect(page.getByTestId('selected-database-pill')).toHaveText('Repository data')

    await page.getByTestId('view-table').click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data$/)
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible()

    await page.getByTestId('view-workflow').click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data/)
    await expect(page).toHaveURL(/view=/)
    await expect(page.getByTestId('workflow-canvas')).toBeVisible()
    await expect(page.getByTestId('selected-database-pill')).toHaveText('Repository data')
  })

  test('opens an organization overview and continues into its repository', async ({ page }) => {
    await page.goto('/organizations/quantum-box')

    await expect(page.getByTestId('organization-page')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'quantum-box', exact: true })).toBeVisible()
    await expect(page.getByText('tn_01j702qf86pc2j35s0kv0gv3gy')).toBeVisible()
    await expect(page.getByTestId('organization-repository-quantum-box/photon-core')).toBeVisible()

    await page.getByTestId('organization-repository-quantum-box/photon-core').click()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core$/)
    await expect(page.getByTestId('repository-page')).toBeVisible()
  })

  test('shows the username in personal space and keeps guides in the account menu', async ({ page }) => {
    await page.route('**/v1/graphql', async (route) => {
      if (!route.request().postDataJSON().query.includes('LibraryClientMeOrganizations')) {
        return route.continue()
      }
      const response = await route.fetch()
      const json = await response.json()
      json.data.me.personalSpace = { id: 'org-2', username: 'us_123' }
      json.data.me.organizations.find((org: { id: string }) => org.id === 'org-2').operatorName = 'us_123'
      await route.fulfill({ response, json })
    })
    await page.goto('/home')
    const sidebar = page.getByTestId('side-nav')
    const picker = sidebar.getByTestId('organization-picker')
    await expect(sidebar.getByText(/Ask Library|Sync status|Library User Guide|MCP Setup Guide/)).toHaveCount(0)
    const status = sidebar.getByTestId('sync-presence-status')
    await expect(status).toHaveText('Synced')
    expect((await status.boundingBox())!.width).toBeLessThan(12)

    await sidebar.getByRole('button', { name: /library-e2e@local.test/ }).click()
    for (const name of ['Library User Guide', 'MCP Setup Guide']) {
      const guide = page.getByRole('menuitem', { name })
      await expect(guide).toBeVisible()
      await expect(guide).toHaveAttribute('href', /public\/library\/userguide\//)
      await expect(guide).toHaveAttribute('target', '_blank')
    }
    await page.keyboard.press('Escape')
    // Closing returns focus to its button, which would dismiss a picker opened before that.
    await expect(page.getByRole('menu')).toHaveCount(0)
    await picker.click()
    await expect(page.getByRole('option', { name: 'Create personal space' })).toHaveCount(0)
    await page.getByRole('option', { name: 'Personal space · library-e2e' }).click()
    await expect(page).toHaveURL('/organizations/us_123')
    await expect(picker).toContainText('Personal space · library-e2e')
    const overview = page.getByTestId('organization-page')
    await expect(overview.getByRole('heading', { name: 'Personal space · library-e2e', exact: true })).toBeVisible()
    await expect(overview.getByText('us_123', { exact: true })).toHaveCount(0)
  })

  test('keeps the sidebar and the repositories page on the chosen organization', async ({ page }) => {
    await page.goto('/home')
    const sidebar = page.getByTestId('side-nav')
    const picker = sidebar.getByTestId('organization-picker')
    const allRepositories = sidebar.getByRole('button', { name: 'All repositories' })
    const scope = page.getByTestId('repositories-scope')
    const row = page.getByTestId('repositories-page-quantum-box/photon-core')

    await picker.click()
    await page.getByRole('option', { name: 'aurora' }).click()
    await expect(page).toHaveURL('/organizations/aurora')
    await allRepositories.click()
    await expect(scope).toContainText('aurora')
    await expect(row).toHaveCount(0)
    await expect(sidebar.getByTestId('database-quantum-box/photon-core')).toHaveCount(0)

    await scope.getByRole('button', { name: 'Show all organizations' }).click()
    await expect(scope).toHaveCount(0)
    await expect(row).toBeVisible()
    await expect(picker).toContainText('All organizations')
    await expect(sidebar.getByTestId('database-quantum-box/photon-core')).toBeVisible()

    await picker.click()
    await page.getByRole('option', { name: 'Add organization' }).click()
    await expect(page.getByRole('dialog', { name: 'Add organization' })).toBeVisible()
  })

  test('scopes the sidebar to the organization named by the URL', async ({ page }) => {
    // `aurora` has no repositories, so the sidebar scoped to it is empty.
    await page.goto('/organizations/aurora')

    await expect(page.getByTestId('organization-page')).toBeVisible()
    await expect(page.getByTestId('database-quantum-box/photon-core')).toHaveCount(0)

    // Opening a repository of another organization — by link, or by loading its
    // URL cold — has to switch to that organization, not keep the one the
    // sidebar was left on.
    await page.goto('/quantum-box/photon-core')

    await expect(page.getByTestId('repository-page')).toBeVisible()
    await expect(page.getByTestId('database-quantum-box/photon-core')).toBeVisible()
  })

  test('creates a repository and opens its GitHub-style URL', async ({ page }) => {
    await page.goto('/organizations/quantum-box')
    await page.getByRole('button', { name: 'New repository' }).click()

    await expect(page.getByRole('dialog')).toBeVisible()
    await page.getByLabel('Repository name').fill('Research Library')
    await expect(page.getByLabel('Repository slug')).toHaveValue('research-library')
    await page.getByLabel('Description').fill('Research notes and source material')
    await page.getByRole('button', { name: 'Create repository' }).click()

    await expect(page).toHaveURL(/\/quantum-box\/research-library$/)
    await expect(page.getByTestId('repository-page')).toBeVisible()
    await expect(page.getByTestId('repository-page').getByText('Research notes and source material')).toBeVisible()
  })

  test('saves repository settings and shows the repository name on a public article', async ({ page }) => {
    const name = 'Product Documentation'
    const description = `Updated by Library E2E ${Date.now()}`

    await page.goto('/quantum-box/photon-core/settings')

    await expect(page.getByTestId('repository-settings-page')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Repository settings' })).toBeVisible()
    await expect(page.getByTestId('repository-property-list')).toHaveCount(0)

    const save = page.getByRole('button', { name: 'Save changes' })
    const saved = page.getByText('Repository settings saved.', { exact: true })
    await page.getByLabel('Description').fill(description)
    await page.getByRole('radio', { name: /Public/ }).click()
    await save.click()
    await expect(saved).toBeVisible()

    const nameInput = page.getByLabel('Repository name')
    await expect(nameInput).toHaveValue('Photon Core')
    await nameInput.fill('   ')
    await save.click()
    await expect(page.getByText('Repository name is required.')).toBeVisible()

    await nameInput.fill(` ${name} `)
    await save.click()
    await expect(saved).toBeVisible()

    await page.reload()
    await expect(nameInput).toHaveValue(name)
    await expect(page.getByLabel('Description')).toHaveValue(description)

    await page.goto('/public/quantum-box/photon-core/seed-data-201')
    const brand = page.getByTestId('public-docs').getByRole('banner').getByRole('link', { name, exact: true })
    await expect(brand).toBeVisible()
    await expect(brand).toHaveAttribute('href', '/public/quantum-box/photon-core')
    await expect(page.getByRole('heading', { name: 'Prepare release notes', exact: true })).toBeVisible()
  })

  test('creates a Relation Property, links records, reloads them, and clears them', async ({ page }, testInfo) => {
    await page.goto('/quantum-box/photon-core/properties')
    await expect(page.getByTestId('repository-properties-page')).toBeVisible()

    await page.getByRole('button', { name: 'Add Property' }).click()
    const propertyDialog = page.getByRole('dialog')
    await propertyDialog.getByLabel('Property key').fill('related_people')
    await propertyDialog.getByLabel('Display name').fill('Related people')
    await propertyDialog.getByRole('combobox', { name: 'Type' }).click()
    await page.getByRole('option', { name: 'Relation' }).click()
    await propertyDialog.getByRole('combobox', { name: 'Related repository' }).click()
    await page.getByRole('option', { name: /quantum-box \/ People/ }).click()
    await propertyDialog.getByRole('button', { name: 'Add Property' }).click()

    await expect(page.getByText('Property added.')).toBeVisible()
    await expect(page.getByTestId('repository-property-list')).toContainText('Related people')
    await expect(page.getByTestId('repository-property-list')).toContainText('db_people')

    await page.goto('/quantum-box/photon-core/data/seed-data-201')
    await expect(page.getByTestId('data-editor-page')).toBeVisible()
    await page.getByTestId('data-page-toggle-properties').click()
    const relationCell = page.getByTestId('library-relation-cell-e2e-property-1')
    await expect(relationCell).toHaveText('No related records')
    await relationCell.click()

    const relationDialog = page.getByRole('dialog', { name: 'Edit Related people' })
    await expect(relationDialog).toContainText('quantum-box / People')
    await relationDialog.getByRole('option', { name: /Aoi Tanaka/ }).click()
    await relationDialog.getByRole('combobox').fill('sato')
    await expect(relationDialog.getByRole('option')).toHaveCount(1)
    await expect(relationDialog.getByRole('button', { name: 'Unlink Aoi Tanaka' })).toBeVisible()
    await relationDialog.getByRole('option', { name: /Ren Sato/ }).click()
    await relationDialog.getByRole('button', { name: 'Save 2 links' }).click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()

    const toggle = page.getByTestId('data-page-toggle-properties')
    await toggle.click()
    const summary = page.getByTestId('data-page-summary')
    await expect(summary.getByRole('link', { name: 'Aoi Tanaka' })).toBeVisible()
    await expect(summary.getByRole('button', { name: '1 more' })).toHaveText('+1')
    const edit = summary.getByRole('button', { name: 'Edit Related people' })
    await edit.press('ArrowDown')
    await expect(relationDialog.getByRole('option', { name: /Ren Sato/ })).toHaveAttribute('aria-checked', 'true')
    const clip = { x: 315, y: 68, width: 965, height: 396 }
    await page.screenshot({ path: testInfo.outputPath('relation-picker.png'), animations: 'disabled', clip })
    await relationDialog.getByRole('button', { name: 'Unlink Aoi Tanaka' }).click()
    await page.keyboard.press('Escape')
    await expect(edit).toBeFocused()
    await expect(summary.getByRole('link', { name: 'Aoi Tanaka' })).toBeVisible()
    await summary.getByRole('button', { name: 'Properties when collapsed' }).click()
    const settings = page.getByRole('dialog', { name: 'Properties when collapsed' })
    await expect(settings.getByRole('checkbox', { name: 'Related people' })).toBeChecked()
    await page.screenshot({ path: testInfo.outputPath('relation-summary.png'), animations: 'disabled', clip })
    await settings.getByRole('checkbox', { name: 'Related people' }).uncheck()
    await page.keyboard.press('Escape')
    await page.reload()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(summary.getByRole('link', { name: 'Aoi Tanaka' })).toHaveCount(0)
    await summary.getByRole('button', { name: 'Properties when collapsed' }).click()
    await expect(settings.getByRole('checkbox', { name: 'Related people' })).not.toBeChecked()
    await settings.getByRole('button', { name: 'Reset' }).click()
    await page.keyboard.press('Escape')
    await expect(summary.getByRole('link', { name: 'Aoi Tanaka' })).toBeVisible()
    await toggle.click()
    const details = page.getByTestId('data-editor-page')
    await expect(details.getByRole('link', { name: 'Aoi Tanaka' })).toHaveAttribute('href', '/quantum-box/people/data/person-aoi')
    await details.getByRole('link', { name: 'Ren Sato' }).click()
    await expect(page).toHaveURL('/quantum-box/people/data/person-ren')
    await expect(page.getByRole('heading', { name: 'Ren Sato' })).toBeVisible()
    await page.goBack()

    await details.getByRole('button', { name: 'Edit Related people' }).click()
    const clearingDialog = page.getByRole('dialog', { name: 'Edit Related people' })
    await clearingDialog.getByRole('option', { name: /Aoi Tanaka/ }).click()
    await clearingDialog.getByRole('option', { name: /Ren Sato/ }).click()
    await clearingDialog.getByRole('button', { name: 'Save 0 links' }).click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()

    await page.reload()
    await expect(page.getByTestId('library-relation-cell-e2e-property-1')).toHaveText(
      'No related records',
    )
  })

  test('deletes a repository from its danger zone after path confirmation', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/settings')
    await expect(page.getByTestId('repository-settings-page')).toBeVisible()

    await page.getByRole('button', { name: 'Delete repository' }).click()
    const dialog = page.getByRole('dialog')
    const confirm = dialog.getByRole('button', { name: 'Delete repository' })
    await expect(confirm).toBeDisabled()
    await dialog.getByLabel('Type quantum-box/photon-core to confirm').fill(
      'quantum-box/photon-core',
    )
    await confirm.click()

    await expect(page).toHaveURL(/\/repositories$/)
    await expect(page.getByTestId('database-quantum-box/photon-core')).toHaveCount(0)

    await page.reload()
    await expect(page.getByTestId('database-quantum-box/photon-core')).toHaveCount(0)
  })

  test('edits and clears a data Property value from the data page', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data/seed-data-201')
    await expect(page.getByTestId('data-editor-page')).toBeVisible()

    const cell = page.getByTestId('library-editable-cell-prop-assignee')
    await expect(cell).toHaveText('Empty')

    await cell.click()
    const input = page.getByTestId('library-editable-input-prop-assignee')
    await input.fill('Aoi')
    await input.press('Enter')
    await expect(cell).toHaveText('Aoi')
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()

    await page.reload()
    await expect(page.getByTestId('library-editable-cell-prop-assignee')).toHaveText('Aoi')

    // Clearing has to reach the server too: updateData patches, so an omitted
    // Property would keep the old value while the screen showed it emptied.
    await page.getByTestId('library-editable-cell-prop-assignee').click()
    const clearing = page.getByTestId('library-editable-input-prop-assignee')
    await clearing.fill('')
    await clearing.press('Enter')
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()

    await page.reload()
    await expect(page.getByTestId('library-editable-cell-prop-assignee')).toHaveText('Empty')

    // A Select clears through the same path, and unlike a text Property it has
    // no empty form of its own to fall back on.
    const status = page.getByTestId('library-editable-cell-prop-status')
    await expect(status).toHaveText('Todo')
    await status.click()
    await page.getByRole('button', { name: 'Clear selection' }).click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()

    await page.reload()
    await expect(page.getByTestId('library-editable-cell-prop-status')).toHaveText('Empty')
  })

  test('creates a blank data page and opens it with the title ready to type', async ({ page }) => {
    const title = `E2E new page ${Date.now()}`

    await page.goto('/quantum-box/photon-core/data')
    await page.getByTestId('library-table-add-row').click()

    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data\/[^/?]+/)
    await expect(page.getByTestId('data-editor-page')).toBeVisible()
    const titleInput = page.getByTestId('data-editor-title-input')
    await expect(titleInput).toBeFocused()
    await expect(titleInput).toHaveValue('Untitled')

    // The placeholder name is selected, so typing replaces it.
    await page.keyboard.type(title)
    const titleSaves: string[] = []
    page.on('request', (request) => {
      if (request.postData()?.includes('LibraryClientUpdateData')) titleSaves.push(request.url())
    })
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('data-editor-title')).toHaveText(title)
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    // Enter hands focus to the body; the blur that follows must not save again.
    expect(titleSaves).toHaveLength(1)

    // Opening it again, by reload, is not creating it: the title stays put.
    await page.reload()
    await expect(page.getByTestId('data-editor-title')).toHaveText(title)
    await expect(page.getByTestId('data-editor-title-input')).toHaveCount(0)

    await page.getByRole('button', { name: 'Back to data' }).click()
    await page.getByTestId('library-table-global-filter').fill(title)
    await expect(page.getByText(title)).toBeVisible()

    // The shortcut takes the same path from a repository table.
    await page.getByTestId('library-table-global-filter').blur()
    await page.keyboard.press('c')
    await expect(page.getByTestId('data-editor-title-input')).toBeFocused()
    await expect(page.getByTestId('create-record-modal')).toHaveCount(0)
  })

  test('opens Properties from the repository tabs and navigates back out of settings', async ({ page }) => {
    await page.goto('/quantum-box/photon-core')

    await page.getByTestId('repository-tabs').getByRole('link', { name: 'Properties' }).click()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/properties$/)
    await expect(page.getByTestId('repository-properties-page')).toBeVisible()
    await expect(page.getByTestId('repository-property-list')).toContainText('Status')

    await page.getByTestId('repository-tabs').getByRole('link', { name: 'Settings' }).click()
    await expect(page.getByTestId('repository-settings-page')).toBeVisible()

    // Settings no longer edits Properties; its count leads back to the tab.
    await page.getByTestId('repository-settings-body').getByRole('link', { name: /Propert(y|ies)$/ }).click()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/properties$/)
    await page.getByTestId('repository-tabs').getByRole('link', { name: 'Settings' }).click()
    await expect(page.getByTestId('repository-settings-page')).toBeVisible()

    await page.getByTestId('repository-tabs').getByRole('link', { name: 'Overview' }).click()
    await expect(page.getByTestId('repository-page')).toBeVisible()
  })

  test('keeps the repository tabs in the same place and order on every section', async ({ page }) => {
    const tabs = page.getByTestId('repository-tabs')
    const labels = ['Overview', 'Data', 'Properties', 'API', 'Settings']
    let position: { x: number; y: number } | undefined
    for (const [index, path] of ['', '/data', '/properties', '/api', '/settings'].entries()) {
      await page.goto(`/quantum-box/photon-core${path}`)
      await expect(tabs.locator('[aria-current="page"]')).toHaveText(labels[index])
      await expect(tabs.locator(':scope > a, :scope > span')).toHaveText(labels)
      const box = await tabs.boundingBox()
      position ??= { x: box!.x, y: box!.y }
      expect({ x: box!.x, y: box!.y }).toEqual(position)
    }
  })

  test('keeps the repository tabs on the data screen alongside the view tabs', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data')

    const tabs = page.getByTestId('repository-tabs')
    await expect(tabs).toBeVisible()
    // The data screen is a repository section, not a replacement for the strip:
    // Data reads as the current section while the rest stay reachable.
    await expect(tabs.getByRole('link', { name: 'Data' })).toHaveCount(0)
    await expect(tabs.getByText('Data', { exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(tabs.getByRole('link', { name: 'Overview' })).toBeVisible()
    // Board, Workflow and Timeline are views inside Data, so the section strip
    // never lists them — only the view tabs below it do.
    await expect(tabs.getByText('Board', { exact: true })).toHaveCount(0)
    await expect(tabs.getByText('Workflow', { exact: true })).toHaveCount(0)
    await expect(tabs.getByText('Timeline', { exact: true })).toHaveCount(0)
    await expect(page.getByTestId('view-table')).toBeVisible()
    // A fresh repository starts with the table alone; the rest are added here.
    await expect(page.getByTestId('view-kanban')).toHaveCount(0)
    await addDatabaseView(page, 'board')
    await expect(page.getByTestId('view-kanban')).toBeVisible()
    await expect(tabs.getByText('Board', { exact: true })).toHaveCount(0)

    await tabs.getByRole('link', { name: 'Overview' }).click()
    await expect(page.getByTestId('repository-page')).toBeVisible()
  })

  test('creates, renames, duplicates, and deletes named database views', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data')

    await page.getByTestId('add-view').click()
    await page.getByTestId('new-board-view').click()
    await expect(page).toHaveURL(/view=/)
    await expect(page.getByRole('button', { name: /New Board/ })).toBeVisible()
    const savedBoardViewId = new URL(page.url()).searchParams.get('view')
    expect(savedBoardViewId).toBeTruthy()
    expect(savedBoardViewId).not.toBe('__all__:board')

    await page.getByTestId('view-options').click()
    await page.getByTestId('rename-view').click()
    const renameDialog = page.getByRole('dialog', { name: 'Rename view' })
    await expect(renameDialog).toBeVisible()
    await renameDialog.getByLabel('View name').fill('Saved Board')
    await renameDialog.getByRole('button', { name: 'Rename view' }).click()
    await expect(page.getByRole('button', { name: /Saved Board/ })).toBeVisible()

    await page.getByTestId('view-options').click()
    await page.getByTestId('duplicate-view').click()
    await expect(page.getByRole('button', { name: /Saved Board Copy/ })).toBeVisible()

    await page.getByTestId('view-options').click()
    await page.getByTestId('delete-view').click()
    const deleteDialog = page.getByRole('dialog', { name: 'Delete view?' })
    await expect(deleteDialog).toContainText('Saved Board Copy')
    await deleteDialog.getByRole('button', { name: 'Delete view' }).click()
    await expect(page.getByRole('button', { name: /Saved Board Copy/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Saved Board/ })).toBeVisible()

    await page.getByRole('button', { name: 'Saved Board', exact: true }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBe(savedBoardViewId)
    await page.getByTestId('view-options').click()
    await page.getByTestId('delete-view').click()
    const originalDeleteDialog = page.getByRole('dialog', { name: 'Delete view?' })
    await expect(originalDeleteDialog).toContainText('Saved Board')
    await originalDeleteDialog.getByRole('button', { name: 'Delete view' }).click()
    await expect(page.getByRole('button', { name: /Saved Board/ })).toHaveCount(0)
  })

  test('searches data within the selected repository', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data')

    await expect(page.getByTestId('library-table-view')).toBeVisible()
    await page.getByTestId('library-table-global-filter').fill('Prepare release notes')
    await expect(page.locator('tbody tr')).toHaveCount(1)
    await expect(page.locator('tbody tr').first()).toContainText('Prepare release notes')
  })

  test('opens a database context menu from the sidebar', async ({ page }) => {
    await page.goto('/home')

    await expect(page.getByTestId('nav-databases')).toHaveCount(0)
    await page.getByTestId('database-quantum-box/photon-core').hover()
    await page.getByTestId('database-actions-quantum-box/photon-core').click()

    await expect(page.getByTestId('database-context-menu')).toBeVisible()
    await expect(page.getByTestId('database-context-menu').getByText('quantum-box/photon-core')).toBeVisible()

    await page.getByTestId('database-context-open').click()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data$/)
    await expect(page.getByTestId('selected-database-pill')).toHaveText('Repository data')
    await expect(page.getByTestId('database-context-menu')).toHaveCount(0)
  })

  test('shows a repository not-found state for an unavailable path', async ({ page }) => {
    await page.goto('/repositories/quantum-box/missing-repository')

    await expect(page).toHaveURL(/\/quantum-box\/missing-repository$/)
    await expect(page.getByRole('heading', { name: 'Repository not found' })).toBeVisible()
    await expect(page.getByText('quantum-box/missing-repository is not available')).toBeVisible()
  })

  test('shows the connection state without a head count', async ({ page, context }) => {
    // The records room is per user, so a count would only be this user's
    // own tabs; the sidebar says whether it is synced instead.
    await page.goto('/home')
    await expect(page.getByTestId('sync-presence-status')).toHaveText('Synced', { timeout: 15_000 })

    const secondPage = await context.newPage()
    await secondPage.goto('/home')
    await expect(secondPage.getByTestId('sync-presence-status')).toHaveText('Synced', { timeout: 15_000 })
    await expect(page.getByTestId('sync-presence-status')).toHaveText('Synced')
    await expect(page.getByTestId('sync-presence-status')).not.toContainText('online')

    await secondPage.close()
  })

  test('syncs creation received during the initial repository listing', async ({ page, browser }) => {
    test.setTimeout(90_000)
    const title = `E2E synced data ${Date.now()}`

    await page.goto('/home')
    const secondContext = await browser.newContext({ storageState: e2eAuthState })
    const secondPage = await secondContext.newPage()
    let releaseInitialListing!: () => void
    const initialListingRelease = new Promise<void>((resolve) => {
      releaseInitialListing = resolve
    })
    let signalInitialListingCaptured!: () => void
    const initialListingCaptured = new Promise<void>((resolve) => {
      signalInitialListingCaptured = resolve
    })
    let delayFirstRepositoryListing = true
    await secondPage.route('**/v1/graphql', async (route) => {
      const body = route.request().postDataJSON() as { query?: string }
      if (
        !delayFirstRepositoryListing ||
        !body.query?.includes('query LibraryClientRepoData')
      ) {
        await route.continue()
        return
      }
      delayFirstRepositoryListing = false
      const response = await route.fetch()
      signalInitialListingCaptured()
      await initialListingRelease
      await route.fulfill({ response })
    })

    try {
      await secondPage.goto('/quantum-box/photon-core/data')
      await initialListingCaptured

      await page.getByRole('button', { name: 'New data', exact: true }).first().click()
      await selectCreateRepository(page)
      await page.getByLabel(/Data name/i).fill(title)
      await page.getByTestId('create-record-submit').click()
      await expect(page.getByTestId('create-record-modal')).toBeHidden()
      await expect(page.getByTestId('data-editor-title')).toHaveText(title)

      // The second tab is still holding an API snapshot from before the
      // create. Its Yjs update must trigger a fresh repository listing after
      // that stale initial response is applied.
      releaseInitialListing()
      await expect(secondPage.getByText(title).first()).toBeVisible({ timeout: 60_000 })
    } finally {
      releaseInitialListing()
      await secondContext.close()
    }
  })

  test('marks local chat as demo mode and streams a supported response', async ({ page }) => {
    await page.goto('/chat')

    await expect(page.getByText('Demo mode · local sample responses')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Library Data' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'File context' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Web Search' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'API Calls' })).toHaveCount(0)

    await page.getByTestId('chat-message-input').fill('Summarize this workspace')
    await page.getByTestId('chat-send').click()

    await expect(page.getByText('You', { exact: true })).toBeVisible()
    await expect(page.getByText('Summarize this workspace')).toBeVisible()
    const assistantMessage = page.getByRole('article', { name: 'Assistant message' }).last()
    await expect(assistantMessage.getByText('Assistant', { exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-stop')).toBeVisible()
    await expect(page.getByTestId('chat-stop')).toHaveCount(0, { timeout: 15_000 })
    await expect(assistantMessage).toContainText(
      'Library Chat is running in local demo mode, so no assistant backend is connected. I can search, list, open, create, and move Library data in this workspace without inventing external results.',
    )
    await expect(assistantMessage.getByRole('button', { name: 'Copy message' })).toBeVisible()
  })

  test('syncs chat attachment metadata back into the workspace view', async ({ page }) => {
    const filename = `chat-attachment-${Date.now()}.pdf`

    await page.goto('/chat')
    const chooserPromise = page.waitForEvent('filechooser')
    await page.getByTestId('chat-attach-file').click()
    const chooser = await chooserPromise
    await chooser.setFiles({
      name: filename,
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n% Photon attachment metadata smoke\n'),
    })
    await expect(page.getByText(filename)).toBeVisible()

    await page.getByTestId('chat-send').click()
    const userMessage = page.getByRole('article', { name: 'Your message' }).last()
    await expect(userMessage.getByText(filename)).toBeVisible({ timeout: 15_000 })

    await page.getByTestId('side-nav').getByRole('button', { name: /All repositories/ }).click()
    await expect(page).toHaveURL(/\/repositories/)
    await openChat(page)

    await expect(page.getByTestId('chat-workspace-attachments').getByText(filename)).toBeVisible({
      timeout: 15_000,
    })
  })

  test('creates and searches records from chat tools', async ({ page }) => {
    const title = `Chat command data ${Date.now()}`
    const body = `Chat move preservation ${Date.now()}`

    await page.goto('/chat')
    await page.getByTestId('chat-repository-select').selectOption(e2eRepositoryId)
    await expect(page.getByTestId('chat-repository-select')).toHaveValue(e2eRepositoryId)
    await page.getByTestId('chat-message-input').fill(`create record "${title}"`)
    await page.getByTestId('chat-send').click()

    await expect(page.getByTestId('record-tool-result').getByText('Create Data')).toBeVisible()
    await expect(page.getByTestId('record-tool-result').getByText(title)).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.getByText('Created DATA-')).toBeVisible()
    const createResultText = await page.getByTestId('record-tool-result').innerText()
    const identifier = createResultText.match(/DATA-\d+/)?.[0]
    expect(identifier).toBeTruthy()
    const recordIdentifier = identifier ?? ''
    const createdBeforeMove = fixtureDataByIdentifier(await e2eFixtureData(page), recordIdentifier)
    expect(createdBeforeMove).toBeTruthy()
    await seedCreatedFixtureProperties(page, createdBeforeMove!, 'priority-high', body)

    await page.getByTestId('chat-message-input').fill(`move ${recordIdentifier} to done`)
    await page.getByTestId('chat-send').click()

    await expect(page.getByTestId('record-tool-result').last().getByText('Move Data')).toBeVisible()
    await expect(page.getByTestId('record-tool-result').last().getByText('Done')).toBeVisible({
      timeout: 15_000,
    })
    await expect(page.getByTestId('chat-stop')).toHaveCount(0, { timeout: 15_000 })

    const createdAfterMove = fixtureDataByIdentifier(await e2eFixtureData(page), recordIdentifier)
    expect(createdAfterMove).toBeTruthy()
    expect(fixtureProperty(createdAfterMove!, 'prop-priority')).toEqual({ optionId: 'priority-high' })
    expect(fixtureProperty(createdAfterMove!, 'prop-description')).toEqual({ markdown: body })

    await page.getByTestId('chat-message-input').fill('move DATA-201 to done')
    await page.getByTestId('chat-send').click()
    await expect(page.getByTestId('record-tool-result').last()).toContainText('DATA-201', {
      timeout: 15_000,
    })
    await expect(page.getByTestId('chat-stop')).toHaveCount(0, { timeout: 15_000 })

    const seedAfterMove = fixtureDataByIdentifier(await e2eFixtureData(page), 'DATA-201')
    expect(seedAfterMove).toBeTruthy()
    expect(fixtureProperty(seedAfterMove!, 'prop-priority')).toEqual({ optionId: 'priority-high' })
    expect(fixtureProperty(seedAfterMove!, 'prop-description')).toEqual({
      markdown: 'Seed data for deterministic E2E coverage.',
    })

    await page.goto('/quantum-box/photon-core/data')
    await page.getByTestId('library-table-global-filter').fill(title)
    await expect(page.getByText(title)).toBeVisible()

    await openChat(page)
    await page.getByTestId('chat-message-input').fill(`search record "${title}"`)
    await page.getByTestId('chat-send').click()

    await expect(page.getByTestId('record-tool-result').last().getByText('Library Data Search')).toBeVisible()
    await expect(page.getByTestId('record-tool-result').last().getByText(title)).toBeVisible({
      timeout: 15_000,
    })
  })

  test('shows chat-created records in the database table', async ({ page }) => {
    const title = `Detail command data ${Date.now()}`

    await page.goto('/chat')
    await page.getByTestId('chat-repository-select').selectOption(e2eRepositoryId)
    await expect(page.getByTestId('chat-repository-select')).toHaveValue(e2eRepositoryId)
    await page.getByTestId('chat-message-input').fill(`create record "${title}"`)
    await page.getByTestId('chat-send').click()

    await expect(page.getByTestId('record-tool-result').getByText('Create Data')).toBeVisible()
    await expect(page.getByTestId('record-tool-result').getByText(title)).toBeVisible({
      timeout: 15_000,
    })

    const createResultText = await page.getByTestId('record-tool-result').innerText()
    const identifier = createResultText.match(/DATA-\d+/)?.[0]
    expect(identifier).toBeTruthy()
    const recordIdentifier = identifier ?? ''

    await page.getByTestId('chat-message-input').fill(`move ${recordIdentifier} to done`)
    await page.getByTestId('chat-send').click()

    await expect(page.getByTestId('record-tool-result').last().getByText('Move Data')).toBeVisible()
    await expect(page.getByTestId('record-tool-result').last().getByText('Done')).toBeVisible({
      timeout: 15_000,
    })

    await page.goto('/quantum-box/photon-core/data')
    await page.getByTestId('library-table-global-filter').fill(title)
    await expect(page.getByText(title).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('tbody tr', { hasText: recordIdentifier }).first()).toBeVisible()
  })

})
