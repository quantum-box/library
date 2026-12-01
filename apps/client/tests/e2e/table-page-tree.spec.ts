import { expect, test } from './test-fixtures'

test('expands a page tree in the table and the mobile card list', async ({ page, request }) => {
  const graphql = 'http://127.0.0.1:50063/v1/graphql'
  const repository = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  const rootId = 'seed-data-201'
  const childId = 'seed-data-202'
  const added = await request.post(graphql, {
    data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { ...repository, propertyName: 'parent', propertyType: 'PARENT' } },
    },
  })
  const { data: { addProperty: { id: propertyId } } } = await added.json()
  const moved = await request.post(graphql, {
    data: {
      query: 'mutation LibraryClientUpdateData { updateData { id } }',
      variables: { input: { ...repository, dataId: childId, propertyData: [{ propertyId, value: { relation: [rootId] } }] } },
    },
  })
  expect(moved.ok()).toBe(true)

  const requestedParents: Array<string | null> = []
  await page.route('**/v1/graphql', async (route) => {
    const payload = route.request().postDataJSON()
    if (payload?.query?.includes('LibraryClientRepoTree')) {
      requestedParents.push(payload.variables.parentId)
    }
    await route.continue()
  })

  const url = '/quantum-box/photon-core/data'
  await page.goto(url)
  const table = page.getByTestId('library-table-view')
  const child = table.getByTestId(`library-table-row-${childId}`)
  const hierarchy = table.getByRole('button', { name: 'Hierarchy' })
  await expect(child).toBeVisible()
  expect(requestedParents).toEqual([])

  await hierarchy.click()
  await expect(hierarchy).toHaveAttribute('aria-pressed', 'true')
  const rootToggle = table.getByTestId(`library-table-row-${rootId}`).getByRole('button', { name: /^Pages in / })
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toHaveCount(0)
  expect(requestedParents).toContain(null)
  expect(requestedParents.every((parent) => parent === null)).toBe(true)

  await rootToggle.click()
  await expect(child).toContainText('Review content schema')
  expect(requestedParents).toContain(rootId)
  await rootToggle.click()
  await expect(child).toHaveCount(0)
  await rootToggle.click()
  await expect(child).toBeVisible()

  const search = table.getByTestId('library-table-global-filter')
  await search.fill('Review content schema')
  await expect(hierarchy).toBeDisabled()
  await expect(child).toBeVisible()
  await search.clear()
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'true')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(table.getByRole('table')).toHaveCount(0)
  const cards = table.getByTestId('library-table-card')
  const mobileToggle = table.getByRole('button', { name: 'Pages in Prepare release notes', exact: true })
  await expect(cards.filter({ hasText: 'Review content schema' })).toBeVisible()
  await mobileToggle.click()
  await expect(cards.filter({ hasText: 'Review content schema' })).toHaveCount(0)
  await mobileToggle.click()
  await cards.filter({ hasText: 'Review content schema' }).click()
  await expect(page).toHaveURL(`${url}/${childId}`)
})
