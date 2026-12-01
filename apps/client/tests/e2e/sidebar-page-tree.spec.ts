import { expect, test } from './test-fixtures'

test('loads repository pages and their children as each branch opens', async ({ page, request }) => {
  const graphql = 'http://127.0.0.1:50063/v1/graphql'
  const repository = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  const added = await request.post(graphql, {
    data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { ...repository, propertyName: 'parent', propertyType: 'PARENT' } },
    },
  })
  const { data: { addProperty: { id: propertyId } } } = await added.json()
  const rootId = 'seed-data-201'
  const childId = 'seed-data-202'
  const moved = await request.post(graphql, {
    data: {
      query: 'mutation LibraryClientUpdateData { updateData { id } }',
      variables: { input: { ...repository, dataId: childId, propertyData: [{ propertyId, value: { relation: [rootId] } }] } },
    },
  })
  expect(moved.ok()).toBe(true)

  const requestedParents: Array<string | null> = []
  await page.route('**/data-tree?*', async (route) => {
    const parent = new URL(route.request().url()).searchParams.get('parent_id')
    requestedParents.push(parent)
    if (requestedParents.length === 1) {
      await route.fulfill({ status: 500 })
      return
    }
    await route.continue()
  })

  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  const repositoryToggle = sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' })
  const root = sidebar.locator(`a[href$="/data/${rootId}"]`)
  const child = sidebar.locator(`a[href$="/data/${childId}"]`)
  await expect(repositoryToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(root).toHaveCount(0)
  expect(requestedParents).toEqual([])

  await repositoryToggle.click()
  await expect(sidebar.getByRole('alert')).toContainText('Failed to load data')
  await sidebar.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(root).toBeVisible()
  await expect(child).toHaveCount(0)
  expect(requestedParents).toEqual([null, null])

  const rootToggle = sidebar.getByRole('button', { name: `Pages in ${await root.innerText()}` })
  await rootToggle.focus()
  await rootToggle.press('Enter')
  await expect(child).toBeVisible()
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'true')
  expect(requestedParents).toEqual([null, null, rootId])

  await repositoryToggle.click()
  await expect(child).toBeHidden()
  await repositoryToggle.click()
  await expect(child).toBeVisible()
  expect(requestedParents).toEqual([null, null, rootId])

  await child.click()
  await expect(page).toHaveURL(`/quantum-box/photon-core/data/${childId}`)
  await expect(child).toHaveAttribute('aria-current', 'page')
  const title = page.getByTestId('data-editor-title')
  await title.click()
  const input = page.getByTestId('data-editor-title-input')
  await input.fill('Updated child title')
  await input.press('Enter')
  await expect(child).toHaveText('Updated child title')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByTestId('open-mobile-nav').click()
  const drawer = page.getByTestId('mobile-nav')
  await drawer.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  const mobileRoot = drawer.locator(`a[href$="/data/${rootId}"]`)
  await expect(mobileRoot).toBeVisible()
  await mobileRoot.click()
  await expect(page).toHaveURL(`/quantum-box/photon-core/data/${rootId}`)
  await expect(drawer).toHaveCount(0)
})
