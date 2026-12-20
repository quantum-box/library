import { expect, test } from './test-fixtures'
import { addView, api, data, id } from './repository-view-helpers'

const repo = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }

test('displays the same values in both views, with independent field order and excerpts', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 820 })
  await page.goto(data)
  await addView(page, 'list')
  const row = page.getByTestId(`repository-list-row-${id}`)
  const menu = page.getByTestId('library-table-columns-menu')
  const excerpt = 'Seed data for deterministic E2E coverage.'
  await expect(row).toContainText(excerpt)
  await expect(row).toContainText('DATA-201')
  await expect(row.locator('time')).toBeVisible()
  await menu.click()
  await page.getByTestId('library-table-toggle-updated').click()
  await page.getByTestId('library-table-column-toggle-prop-description').click()
  await page.getByTestId('library-table-column-toggle-prop-priority').click()
  await page.getByRole('button', { name: 'Move Status up' }).click()
  await page.keyboard.press('Escape')
  await expect(row).not.toContainText(excerpt)
  await expect(row).not.toContainText('High')
  await expect(row.locator('time')).toHaveCount(0)
  await expect(row.locator('dt')).toHaveText(['Status', 'Identifier', 'Assignee'])

  const status = row.getByRole('button', { name: 'Edit Status' })
  await status.press('Enter')
  await page.getByRole('option', { name: 'In Review' }).click()
  await expect(status).toHaveText('In Review')
  await expect(status).toBeFocused()
  await row.getByRole('button', { name: 'Edit Assignee' }).click()
  const input = row.getByRole('textbox', { name: 'Edit Assignee' })
  await input.fill('Alex')
  await input.press('Enter')
  await expect(row).toContainText('Alex')
  await expect(row).not.toHaveAttribute('aria-busy', 'true')

  const open = row.getByTestId(`library-table-side-${id}`)
  await open.click()
  const side = page.getByTestId('repository-side-page')
  await expect(side.getByTestId('data-editor-title')).toHaveText('Prepare release notes')
  await expect(row).toHaveAttribute('aria-current', 'true')
  await side.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(side.getByTestId('data-editor-title')).toHaveText('Review content schema')
  await side.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(open).toBeFocused()

  await page.getByTestId('view-table').click()
  const table = page.getByTestId(`library-table-row-${id}`)
  await expect(table).toContainText('Alex')
  await expect(table).toContainText('In Review')
  await expect(table).toContainText('High')
  await expect(page.getByTestId('library-table-header-updatedAt')).toBeVisible()
  await page.getByTestId('view-list').click()
  await page.reload()
  await expect(row.locator('dt')).toHaveText(['Status', 'Identifier', 'Assignee'])
  await expect(status).toHaveText('In Review')
  await expect(row).toContainText('Alex')
  await expect(row).not.toContainText(excerpt)
  await expect(row.locator('time')).toHaveCount(0)
  await menu.click()
  await page.getByTestId('library-table-reset-layout').click()
  await expect(row).toContainText(excerpt)
  await expect(row.locator('time')).toBeVisible()
  await expect(row.locator('dt')).toHaveText(['Identifier', 'Status', 'Priority', 'Assignee'])
})

test('preserves the next input while the preceding field on the same row finishes saving', async ({ page }) => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/v1/graphql', async (route) => {
    if (route.request().postDataJSON()?.query?.includes('LibraryClientUpdateData')) await wait
    await route.continue()
  })
  await page.goto(data)
  await addView(page, 'list')
  const row = page.getByTestId(`repository-list-row-${id}`)
  await row.getByRole('button', { name: 'Edit Status' }).click()
  await page.getByRole('option', { name: 'Done' }).click()
  await expect(row).toHaveAttribute('aria-busy', 'true')
  await row.getByRole('button', { name: 'Edit Assignee' }).click()
  const editor = row.getByRole('textbox', { name: 'Edit Assignee' })
  await editor.fill('Kai')
  release()
  await expect(row).not.toHaveAttribute('aria-busy', 'true')
  await expect(editor).toBeFocused()
  await editor.press('Enter')
  await expect(row).toContainText('Kai')
  await expect(row).not.toHaveAttribute('aria-busy', 'true')
  await page.reload()
  await expect(row).toContainText('Kai')
  await expect(row).toContainText('Done')
})

test('edits a checkbox on a child page and appends a root without opening the editor', async ({ page }) => {
  async function addProperty(propertyName: string, propertyType: string) {
    const response = await page.request.post(api, { data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { ...repo, propertyName, propertyType } },
    } })
    return (await response.json()).data.addProperty.id as string
  }
  const parent = await addProperty('Parent', 'PARENT')
  const check = await addProperty('Published', 'BOOLEAN')
  const childId = 'seed-data-202'
  await page.request.post(api, { data: {
    query: 'mutation LibraryClientUpdateData { updateData { id } }',
    variables: { input: { ...repo, dataId: childId, propertyData: [
      { propertyId: parent, value: { relation: [id] } },
    ] } },
  } })
  await page.goto(data)
  await addView(page, 'list')
  const list = page.getByTestId('repository-contents')
  const toggle = list.getByRole('button', { name: 'Pages in Prepare release notes' })
  const child = list.getByTestId(`repository-list-row-${childId}`)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toHaveCount(0)
  await toggle.click()
  const checkbox = child.getByTestId(`library-editable-input-${check}`)
  await checkbox.check()
  await expect(checkbox).toBeChecked()
  await expect(child).not.toHaveAttribute('aria-busy', 'true')
  await list.getByTestId('quick-add-row').click()
  const name = list.getByTestId('quick-row-name')
  await name.fill('Prepare a second article')
  await name.press('Enter')
  await expect(name).toHaveCount(0)
  await expect(list.getByTestId(/^repository-list-row-/).last()).toContainText('Prepare a second article')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.getByTestId('view-table').click()
  await expect(page.getByTestId(`library-table-row-${childId}`).getByTestId(`library-editable-input-${check}`)).toBeChecked()
  await page.reload()
  await expect(page.getByTestId('library-table-view')).toContainText('Prepare a second article')
})

test('sorts single-choice fields by the repository option order, leaving unset values last', async ({ page }) => {
  for (const [dataName, status] of [['Article with no stage', ''], ['Finished article', 'status-done']]) {
    await page.request.post(api, { data: {
      query: 'mutation LibraryClientAddData { addData { id } }',
      variables: { input: { ...repo, dataName, propertyData: status ? [
        { propertyId: 'prop-status', value: { select: status } },
      ] : [] } },
    } })
  }
  await page.goto(data)
  const sort = page.getByTestId('library-table-sort-prop-status')
  await sort.click()
  const rows = page.getByTestId(/^library-table-row-/)
  await expect(rows).toContainText(['Todo', 'In Progress', 'Done', 'Article with no stage'])
  await sort.click()
  await expect(rows).toContainText(['Done', 'In Progress', 'Todo', 'Article with no stage'])
  await addView(page, 'list')
  await page.getByTestId('repository-filter').click()
  await page.getByRole('combobox', { name: 'Sort', exact: true }).click()
  await page.getByRole('option', { name: 'Status' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId(/^repository-list-row-/)).toContainText(['Todo', 'In Progress', 'Done', 'Article with no stage'])
})

test('keeps names aligned with the header when scrolling across a wide table', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 720 })
  await page.goto(data)
  const first = page.getByTestId(`library-table-row-${id}`)
  const title = first.getByText('Prepare release notes')
  const name = page.getByTestId('library-table-header-name')
  const header = page.getByTestId('library-table-header-updatedAt')
  await expect(title).toBeVisible()
  const left = (locator: typeof title) => locator.evaluate((element) => element.getBoundingClientRect().left)
  const headerStart = await left(name)
  const titleStart = await left(title)
  const lastStart = await left(header)
  await header.scrollIntoViewIfNeeded()
  await expect.poll(() => left(header)).toBeLessThan(lastStart)
  expect(await left(name)).toBeCloseTo(headerStart, 0)
  expect(await left(title)).toBeCloseTo(titleStart, 0)
  await first.getByRole('button', { name: 'Edit Assignee' }).click()
  await expect(first.getByRole('textbox', { name: 'Edit Assignee' })).toBeFocused()
})

test('unpins Name for horizontal scrolling and restores it from Columns', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1000, height: 720 })
  await page.goto(data)
  const name = page.getByTestId('library-table-header-name')
  const title = page.getByTestId(`library-table-row-${id}`).getByText('Prepare release notes')
  const columns = page.getByTestId('library-table-columns-menu')
  const toggle = page.getByTestId('library-table-columns-panel').getByRole('button', { name: 'Pin Name column' })
  const left = (locator: typeof title) => locator.evaluate((element) => element.getBoundingClientRect().left)

  await name.hover()
  await name.getByRole('button', { name: 'Unpin Name column' }).click()
  await expect(name).not.toHaveAttribute('aria-sort')
  await page.reload()
  await expect(name.getByRole('button', { name: 'Pin Name column', exact: true })).toBeAttached()
  await expect(title).toBeVisible()
  const start = await left(name)
  const titleStart = await left(title)
  await page.getByTestId('library-table-header-updatedAt').scrollIntoViewIfNeeded()
  await expect.poll(() => left(name)).toBeLessThan(start - 50)
  expect(await left(title) - titleStart).toBeCloseTo(await left(name) - start, 0)

  await columns.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: testInfo.outputPath('name-column-pin.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect.poll(() => left(name)).toBeCloseTo(start, 0)
  expect(await left(title)).toBeCloseTo(titleStart, 0)

  await columns.click()
  await toggle.click()
  await page.getByTestId('library-table-reset-layout').click()
  await expect(name.getByRole('button', { name: 'Unpin Name column' })).toBeAttached()
})
