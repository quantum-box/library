import { expect, test, type Page } from '@playwright/test'

async function createRepository(page: Page, name: string, backend: string) {
  await page.goto('/organizations/quantum-box')
  await page.getByRole('button', { name: 'New repository' }).click()
  await page.getByLabel('Repository name').fill(name)
  await page.getByRole('combobox', { name: 'Backend' }).click()
  await page.getByRole('option', { name: backend, exact: true }).click()
}

test('creates a Library Git Server repo, saves a Markdown file, and edits it after reload', async ({ page }) => {
  await createRepository(page, 'Git handbook', 'Library Git Server (Beta)')
  await page.getByRole('button', { name: 'Create repository' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  const repositoryHeader = page.locator('main header').filter({
    has: page.getByRole('heading', { name: 'git-handbook', exact: true }),
  })
  await expect(repositoryHeader.getByText('Library Git Server (Beta)', { exact: true })).toBeVisible()
  const tabs = page.getByTestId('repository-tabs').locator(':scope > a, :scope > span')
  await expect(tabs).toHaveText(['Overview', 'API', 'Settings'])
  await page.getByTestId('repository-tabs').getByRole('link', { name: 'API' }).click()
  await expect(page.getByTestId('repository-api-keys-page')).toBeVisible()
  await expect(tabs).toHaveText(['Overview', 'API', 'Settings'])
  await page.getByTestId('repository-tabs').getByRole('link', { name: 'Overview' }).click()
  await page.getByRole('button', { name: 'New Markdown file' }).click()
  await page.getByLabel('File path').fill('docs/guide.md')
  await page.getByLabel('Markdown', { exact: true }).fill('# Original guide')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Original guide' })).toBeVisible()

  await page.reload()
  await page.getByRole('button', { name: 'docs/guide.md' }).click()
  await expect(page.getByRole('heading', { name: 'Original guide' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByLabel('Markdown', { exact: true }).fill('# Updated guide')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Updated guide' })).toBeVisible()
})

test('creates a Data Platform repo with a pinned version and previews rows', async ({ page }) => {
  await createRepository(page, 'Catalog dataset', 'Tachyon Data Platform (Beta)')
  await expect(page.getByRole('button', { name: 'Create repository' })).toBeDisabled()
  await page.getByLabel('Dataset ID', { exact: true }).fill('ds_products')
  await page.getByLabel('Dataset version ID').fill('dsv_20261203')
  await page.getByRole('button', { name: 'Create repository' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  const repositoryHeader = page.locator('main header').filter({
    has: page.getByRole('heading', { name: 'catalog-dataset', exact: true }),
  })
  await expect(repositoryHeader.getByText('Tachyon Data Platform (Beta)', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Product catalogue' })).toBeVisible()
  await expect(page.getByText('dsv_20261203')).toBeVisible()
  await page.getByRole('button', { name: 'Preview rows' }).click()
  await expect(page.getByRole('cell', { name: 'Green tea' })).toBeVisible()
})
