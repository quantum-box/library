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
    has: page.getByText('git-handbook', { exact: true }),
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
  const folder = page.getByRole('treeitem', { name: 'docs', exact: true })
  const guide = page.getByRole('treeitem', { name: 'docs/guide.md' })
  await folder.click()
  await expect(guide).toBeHidden()
  await folder.press('ArrowRight')
  await folder.press('ArrowRight')
  await expect(guide).toBeFocused()
  await guide.press('Enter')
  await expect(page.getByRole('heading', { name: 'Original guide' })).toBeVisible()
  await expect(guide).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Hide files' }).click()
  await expect(page.getByRole('tree')).toBeHidden()
  await page.getByRole('button', { name: 'Show files' }).click()
  await expect(guide).toBeVisible()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByLabel('Markdown', { exact: true }).fill('# Updated guide')
  await page.goBack()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByLabel('Markdown', { exact: true })).toHaveValue('# Updated guide')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Updated guide' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('tree')).toBeHidden()
  await page.getByRole('button', { name: 'Show files' }).click()
  await expect(guide).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Updated guide' })).toBeHidden()
  await guide.click()
  await expect(page.getByRole('heading', { name: 'Updated guide' })).toBeVisible()
  await expect(page.getByRole('tree')).toBeHidden()
})

test('browses nested notebooks beside the reader and switches to a single pane on small screens', async ({ page }) => {
  const head = '1'.repeat(40)
  const path = 'reports/weekly/2026-01-20-review-times-across-multiple-teams.ipynb'
  await page.route('**/v1beta/repos/quantum-box/team-reports/markdown?*', (route) =>
    route.fulfill({ json: { paths: [], head, notebooks: [path, 'reports/daily.ipynb'] } }))
  await page.route('**/v1beta/repos/quantum-box/team-reports/notebook?*', (route) =>
    route.fulfill({ json: {
      head, can_edit: true,
      notebook: { language: 'python', cells: [{ cell_type: 'markdown', source: '# Weekly report' }] },
    } }))
  await createRepository(page, 'Team reports', 'Library Git Server (Beta)')
  await page.getByRole('button', { name: 'Create repository' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.setViewportSize({ width: 910, height: 932 })
  const file = page.getByRole('treeitem', { name: path })
  const search = page.getByRole('textbox', { name: 'Find by name or path' })
  await expect(page.getByRole('treeitem', { name: 'weekly' })).toHaveAttribute('aria-expanded', 'false')
  await search.fill('review-times')
  await expect(file).toBeVisible()
  await search.press('Enter')
  const reader = page.getByRole('article', { name: 'Jupyter Notebook' })
  await expect(reader.getByRole('heading', { name: 'Weekly report' })).toBeVisible()
  await expect(file).toHaveAttribute('aria-selected', 'true')
  await expect(file).toBeVisible()
  const width = await reader.evaluate((element) => element.clientWidth)
  expect(width).toBeGreaterThan(380)
  await page.getByRole('button', { name: 'Hide files' }).click()
  await expect(reader).toBeVisible()
  expect(await reader.evaluate((element) => element.clientWidth)).toBeGreaterThan(width + 100)
  await page.setViewportSize({ width: 320, height: 655 })
  await page.getByRole('button', { name: 'Show files' }).click()
  await expect(search).toHaveValue('review-times')
  await file.click()
  await expect(page.getByRole('tree')).toBeHidden()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(reader.getByRole('button', { name: 'Commit…' })).toBeInViewport({ ratio: 1 })
  await expect(reader.getByRole('button', { name: 'Code', exact: true })).toBeInViewport({ ratio: 1 })
  await reader.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(reader.getByRole('heading', { name: 'Weekly report' })).toBeVisible()
})

test('follows notebook links in place, restores cells and supports Back on narrow screens', async ({ page }, testInfo) => {
  const head = '2'.repeat(40)
  const index = 'topics/algebra/contents.ipynb'
  const lesson = 'notes/演習 + #1.ipynb'
  const href = '../../notes/演習%20+%20%231.ipynb'
  const markdown = (source: string, id?: string) => ({ cell_type: 'markdown', source, id })
  const notebooks = new Map([
    [index, [markdown([
      '# Contents',
      '## Linear algebra',
      '### 01 · Vectors and coordinates',
      'Read the lesson or jump directly to the worked example.',
      `[Lesson](${href}) · [Example](${href}#cell-id=demo)`,
    ].join('\n\n'))]],
    [lesson, [
      markdown('# Lesson\n\n[Jump to demo](#cell-id=demo)', 'intro'),
      ...Array.from({ length: 40 }, (_, i) => markdown(i === 35
        ? '[See contents](../topics/algebra/contents.ipynb)' : `Exercise ${i + 1}`)),
      markdown('## Example\n\n[Contents](../topics/algebra/contents.ipynb)', 'demo'),
    ]],
  ])
  const reads: string[] = []
  await page.route('**/v1beta/repos/quantum-box/course-notes/markdown?*', route =>
    route.fulfill({ json: { paths: [], head, notebooks: [...notebooks.keys()] } }))
  await page.route('**/v1beta/repos/quantum-box/course-notes/notebook?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path')!
    reads.push(path)
    const cells = notebooks.get(path)
    return cells ? route.fulfill({ json: { head, notebook: { language: 'python', cells } } })
      : route.fulfill({ status: 404 })
  })
  await createRepository(page, 'Course notes', 'Library Git Server (Beta)')
  await page.getByRole('button', { name: 'Create repository' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.getByRole('treeitem', { name: 'algebra', exact: true }).click()
  await page.getByRole('treeitem', { name: index }).click()
  const book = page.getByRole('article')
  const contents = book.getByRole('heading', { name: 'Contents' })
  const first = book.getByRole('heading', { name: 'Lesson' })
  const example = book.getByRole('heading', { name: 'Example' })
  await expect(contents).toBeVisible()
  const workspace = await page.locator('main').filter({ has: book }).boundingBox()
  await page.screenshot({
    path: testInfo.outputPath('notebook-links.jpg'), quality: 90, animations: 'disabled',
    clip: workspace ? { ...workspace, height: Math.min(workspace.height, 430) } : undefined,
  })
  const contentsUrl = page.url()
  await book.getByRole('link', { name: 'Lesson' }).press('Enter')
  await expect(first).toBeInViewport()
  await expect(page.getByRole('treeitem', { name: lesson })).toHaveAttribute('aria-selected', 'true')
  await book.getByRole('link', { name: 'Jump to demo' }).click()
  await expect(example).toBeInViewport()
  await expect(page).toHaveURL(/#file=.*&cell-id=demo$/)
  await book.getByRole('button', { name: 'Previous' }).click()
  await book.getByRole('link', { name: 'Jump to demo' }).click()
  await expect(example).toBeInViewport()
  expect(reads).toEqual([index, lesson])
  await page.goBack()
  await expect(first).toBeInViewport()
  const reference = book.getByRole('link', { name: 'See contents' })
  await reference.scrollIntoViewIfNeeded()
  await expect(first).not.toBeInViewport()
  await reference.click()
  await expect(contents).toBeInViewport()
  await page.goBack()
  await expect(reference).toBeInViewport()
  await book.getByRole('button', { name: 'Load more' }).click()
  await book.getByRole('link', { name: 'Contents', exact: true }).click()
  await expect(contents).toBeInViewport()
  await page.goBack()
  await expect(example).toBeInViewport()
  await page.goBack()
  await expect(page).toHaveURL(contentsUrl)
  await expect(contents).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await book.getByRole('link', { name: 'Example' }).click()
  await expect(example).toBeInViewport()
  await expect(page.getByRole('tree')).toBeHidden()
  await page.reload()
  await expect(example).toBeInViewport()
  await book.getByRole('link', { name: 'Contents' }).click()
  await expect(contents).toBeInViewport()
  await expect(page).toHaveURL(contentsUrl)
  expect(page.context().pages()).toHaveLength(1)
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
