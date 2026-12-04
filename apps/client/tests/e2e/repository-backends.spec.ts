import { expect, test, type Page } from '@playwright/test'

async function createRepository(page: Page, name: string, backend: string) {
  await page.goto('/organizations/quantum-box')
  await page.getByRole('button', { name: 'New repository' }).click()
  await page.getByLabel('Repository name').fill(name)
  await page.getByRole('combobox', { name: 'Backend' }).click()
  await page.getByRole('option', { name: backend, exact: true }).click()
}

test('creates and searches files, autosaves serially, shows commits, and guides Git API calls', async ({ page }) => {
  await createRepository(page, 'Git handbook', 'Library Git Server (Beta)')
  await page.getByRole('button', { name: 'Create repository' }).click()
  await expect(page.getByText('Library Git Server (Beta)', { exact: true }).filter({ visible: true })).toBeVisible()
  await page.getByRole('button', { name: 'New Markdown file' }).click()
  await page.getByLabel('File path').fill('docs/guide.md')
  await page.getByRole('button', { name: 'Create', exact: true }).click()

  const documentPage = page.getByTestId('data-editor-page')
  await expect(documentPage.getByTestId('data-editor-title')).toHaveText('guide')
  const editor = documentPage.locator('.bn-editor[contenteditable="true"]')
  const filesButton = page.getByRole('button', { name: 'Markdown files' })
  const filesDialog = page.getByRole('dialog', { name: 'Markdown files' })
  await expect(documentPage.getByRole('searchbox', { name: 'Search files' })).toHaveCount(0)
  let releaseFirst = () => {}
  const delayFirst = new Promise<void>((resolve) => { releaseFirst = resolve })
  const writes: Array<{ markdown: string; expected_head: string }> = []
  let firstSavedHead: string | undefined
  await page.route('**/markdown/file', async (route) => {
    const input = route.request().postDataJSON()
    if (route.request().method() !== 'PUT' || input.create) return route.continue()
    writes.push(input)
    if (writes.length === 1) {
      await delayFirst
      const response = await route.fetch()
      firstSavedHead = (await response.json()).head
      await route.fulfill({ response })
      return
    }
    await route.continue()
  })
  try {
    await editor.fill('Original guide')
    await expect.poll(() => writes.length).toBe(1)
    await editor.fill('Updated guide')
    await filesButton.click()
    await expect(filesDialog.getByRole('button', { name: 'docs/guide.md' })).toBeDisabled()
    await page.keyboard.press('Escape')
  } finally {
    releaseFirst()
  }
  await expect(page.getByText('Saved as a Git commit.')).toBeVisible()
  expect(writes).toHaveLength(2)
  expect(writes[1].expected_head).toBe(firstSavedHead)
  expect(writes[1].markdown).toContain('Updated guide')

  await filesButton.click()
  const fileSearch = filesDialog.getByRole('searchbox', { name: 'Search files' })
  await fileSearch.fill('missing')
  await expect(filesDialog.getByText('No matching files.')).toBeVisible()
  await fileSearch.fill('GUIDE')
  await expect(filesDialog.getByRole('button', { name: 'docs/guide.md' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(filesButton).toBeFocused()
  await page.getByRole('button', { name: 'Commit history' }).click()
  const historyDialog = page.getByRole('dialog', { name: 'Commit history' })
  await expect(historyDialog.getByText('Save docs/guide.md', { exact: true })).toHaveCount(3)
  await page.keyboard.press('Escape')
  await expect(editor).toHaveText('Updated guide')

  await page.reload()
  await page.getByRole('button', { name: 'docs/guide.md' }).click()
  await expect(editor).toHaveText('Updated guide')
  await page.getByRole('link', { name: 'API access' }).click()
  await expect(page.getByText('/markdown/commits', { exact: true })).toBeVisible()
  await expect(page.getByText('/data-list', { exact: true })).toHaveCount(0)
})

test('keeps the local Git draft and stops autosaving after a stale head', async ({ page }) => {
  await createRepository(page, 'Conflicting handbook', 'Library Git Server (Beta)')
  await page.getByRole('button', { name: 'Create repository' }).click()
  await page.getByRole('button', { name: 'New Markdown file' }).click()
  await page.getByLabel('File path').fill('README.md')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  const editor = page.locator('.bn-editor[contenteditable="true"]')
  await expect(editor).toBeVisible()
  let writeCount = 0
  await page.route('**/markdown/file', (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    writeCount++
    return route.fulfill({ status: 409, json: { message: 'Git branch changed' } })
  })
  await editor.fill('Local draft')
  await expect(page.getByRole('alert')).toContainText('The Git branch changed')
  await editor.fill('Preserved local draft')
  await expect(editor).toHaveText('Preserved local draft')
  await expect(page.getByRole('button', { name: 'Copy draft' })).toBeVisible()
  await page.getByRole('button', { name: 'Commit history' }).click()
  await expect(page.getByRole('dialog', { name: 'Commit history' }).getByText('Save README.md')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor).toHaveText('Preserved local draft')
  expect(writeCount).toBe(1)
})

test('creates a Data Platform repo with a pinned version and previews rows', async ({ page }) => {
  await createRepository(page, 'Catalog dataset', 'Tachyon Data Platform (Beta)')
  await expect(page.getByRole('button', { name: 'Create repository' })).toBeDisabled()
  await page.getByLabel('Dataset ID', { exact: true }).fill('ds_products')
  await page.getByLabel('Dataset version ID').fill('dsv_20261203')
  await page.getByRole('button', { name: 'Create repository' }).click()
  await expect(page.getByText('Tachyon Data Platform (Beta)', { exact: true }).filter({ visible: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Product catalogue' })).toBeVisible()
  await expect(page.getByText('dsv_20261203')).toBeVisible()
  await page.getByRole('button', { name: 'Preview rows' }).click()
  await expect(page.getByRole('cell', { name: 'Green tea' })).toBeVisible()
})
