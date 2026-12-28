import { expect, test } from './test-fixtures'
import { addView, api, data, id } from './repository-view-helpers'

test('opens a relation from a card and from its details without editing the source', async ({ page }) => {
  const repo = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  const added = await page.request.post(api, { data: {
    query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
    variables: { input: { ...repo, propertyName: 'Reviewers', propertyType: 'RELATION', meta: { relation: 'db_people' } } },
  } })
  const propertyId = (await added.json()).data.addProperty.id
  await page.request.post(api, { data: {
    query: 'mutation LibraryClientUpdateData { updateData { id } }',
    variables: { input: { ...repo, dataId: id, propertyData: [
      { propertyId, value: { relation: ['person-aoi', 'person-ren'] } },
    ] } },
  } })

  await page.goto(data)
  const card = page.getByTestId('library-table-card').filter({ hasText: 'Prepare release notes' })
  await expect(card.getByRole('link', { name: 'Aoi Tanaka' })).toBeVisible()
  await card.getByRole('button', { name: '1 more' }).tap()
  await page.getByRole('link', { name: 'Ren Sato' }).tap()
  await expect(page).toHaveURL('/quantum-box/people/data/person-ren')
  await expect(page.getByTestId('data-editor-title')).toHaveText('Ren Sato')

  await page.goBack()
  await card.getByRole('button', { name: 'Open Prepare release notes' }).tap()
  const summary = page.getByTestId('data-page-summary')
  await expect(summary.getByRole('link', { name: 'Aoi Tanaka' })).toBeVisible()
  expect(await summary.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expect(summary.getByRole('link', { name: 'Ren Sato' })).toHaveCount(0)
  await summary.getByRole('button', { name: '1 more' }).tap()
  await expect(page.getByRole('link', { name: 'Ren Sato' })).toBeVisible()
  await page.keyboard.press('Escape')
  await summary.getByRole('button', { name: 'Edit Reviewers' }).tap()
  const picker = page.getByRole('dialog', { name: 'Edit Reviewers' })
  await expect(picker.getByRole('combobox')).toBeVisible()
  await expect(picker).toBeInViewport({ ratio: 1 })
  await picker.getByRole('button', { name: 'Unlink Aoi Tanaka' }).tap()
  await picker.getByRole('button', { name: 'Cancel' }).tap()
  await expect(summary.getByRole('link', { name: 'Aoi Tanaka' })).toBeVisible()
  await page.getByTestId('data-page-toggle-properties').tap()
  const detail = page.getByTestId('data-editor-page')
  await expect(detail.getByRole('button', { name: 'Edit Reviewers' })).toBeVisible()
  await detail.getByRole('link', { name: 'Aoi Tanaka' }).tap()
  await expect(page).toHaveURL('/quantum-box/people/data/person-aoi')
  await expect(page.getByTestId('data-editor-title')).toHaveText('Aoi Tanaka')
})

test('lets a reader tap a value or a title independently with no horizontal scrolling', async ({ page }) => {
  const repo = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  const name = 'chapter-' + 'x'.repeat(160)
  await page.request.post(api, { data: {
    query: 'mutation LibraryClientUpdateData { updateData { id } }',
    variables: { input: { ...repo, dataId: id, dataName: name, propertyData: [
      { propertyId: 'prop-assignee', value: { string: 'editor-'.repeat(32) } },
    ] } },
  } })
  await page.goto(data)
  await addView(page, 'list')
  const list = page.getByTestId('repository-contents')
  const row = list.getByTestId(`repository-list-row-${id}`)
  await expect(row).toContainText(name)
  const status = row.getByRole('button', { name: 'Edit Status' })
  await status.tap()
  await page.getByRole('option', { name: 'Done' }).tap()
  await expect(status).toHaveText('Done')
  await expect(row).not.toHaveAttribute('aria-busy', 'true')
  await page.getByTestId('library-table-columns-menu').tap()
  await page.getByTestId('library-table-column-toggle-prop-description').tap()
  await page.getByTestId('library-table-columns-menu').tap()
  await expect(row).not.toContainText('Seed data for deterministic E2E coverage.')
  await expect.poll(() => list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  const listUrl = new URL(page.url())
  await row.getByRole('button', { name, exact: true }).tap()
  await expect(page).toHaveURL(`${data}/${id}${listUrl.search}`)
  await page.getByTestId('data-editor-back').tap()
  await expect(page).toHaveURL(listUrl.href)
  await expect(status).toHaveText('Done')
  await expect(row).not.toContainText('Seed data for deterministic E2E coverage.')
})

test('names a personal list and renames it on a narrow phone', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(data)
  await page.getByTestId('add-view').tap()
  const create = page.getByRole('dialog', { name: 'New view' })
  await expect(create).toBeInViewport({ ratio: 0.99 })
  await expect(create.getByLabel('View name')).not.toBeFocused()
  await create.getByLabel('View name').fill('Reading this week')
  await create.getByTestId('new-list-view').tap()
  await expect(page.getByTestId('view-list')).toHaveText('Reading this week')
  await expect(page.getByTestId('view-options')).toBeInViewport()
  await page.getByTestId('view-options').tap()
  await expect(page.getByRole('menu')).toContainText('Only me')
  await page.getByTestId('rename-view').tap()
  await page.getByLabel('View name').fill('Awaiting my review')
  await page.getByRole('button', { name: 'Rename view' }).tap()
  await expect(page.getByTestId('view-list')).toHaveText('Awaiting my review')
  await page.reload()
  await expect(page.getByTestId('view-list')).toHaveText('Awaiting my review')
  await expect(page.getByTestId('repository-contents')).toContainText('Prepare release notes')
  await page.screenshot({ path: info.outputPath('personal-list-mobile.png'), animations: 'disabled' })
})

test('chooses a shared view on a narrow phone and defaults the next one to personal', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(data)
  await page.getByTestId('add-view').tap()
  const create = page.getByRole('dialog', { name: 'New view' })
  await create.getByRole('textbox').fill('Team list')
  await create.getByRole('button', { name: 'Shared', exact: true }).tap()
  await expect(create.getByTestId('new-list-view')).toBeInViewport()
  await expect.poll(() => create.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.screenshot({ path: info.outputPath('share-list-mobile.png'), animations: 'disabled' })
  await create.getByTestId('new-list-view').tap()
  await expect(page.getByTestId('view-list')).toHaveAccessibleDescription('Shared')
  await page.getByTestId('add-view').tap()
  await expect(create.getByRole('button', { name: 'Only me' })).toHaveAttribute('aria-pressed', 'true')
})

test('keeps a long set of card properties compact and lets the reader expand them', async ({ page }) => {
  const repo = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  const propertyData = [{ propertyId: 'prop-assignee', value: { string: 'Kai' } }]
  for (const propertyName of ['City', 'Venue', 'Contact']) {
    const res = await page.request.post(api, { data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { ...repo, propertyName, propertyType: 'STRING' } },
    } })
    propertyData.push({ propertyId: (await res.json()).data.addProperty.id, value: { string: propertyName + ' value' } })
  }
  await page.request.post(api, { data: {
    query: 'mutation LibraryClientUpdateData { updateData { id } }',
    variables: { input: { ...repo, dataId: id, propertyData } },
  } })
  await page.goto(data)
  const card = page.getByTestId('library-table-card').filter({ hasText: 'Prepare release notes' })
  const toggle = card.getByRole('button', { name: /Properties/ })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(card).not.toContainText('Contact value')
  await toggle.tap()
  await expect(card).toContainText('Contact value')
  await toggle.tap()
  await expect(card).not.toContainText('Contact value')
  await expect(page).toHaveURL(data)
})
