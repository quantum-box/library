import { expect, test } from './test-fixtures'
import { addView, data, id } from './repository-view-helpers'

test('adds an organization member column and filters assigned and empty rows', async ({ page, request }, testInfo) => {
  await page.route('**/v1/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON()
    if (!query?.includes('LibraryClientOrganizationMembers')) return route.continue()
    expect(variables.username).toBe('quantum-box')
    await route.fulfill({ json: { data: { organization: { users: [
      { id: 'us_alex', name: 'Alex Morgan', email: 'alex@example.test', image: null, role: 'OWNER' },
      { id: 'us_jamie', name: 'Jamie Chen', email: 'jamie@example.test', image: null, role: 'GENERAL' },
    ] } } } })
  })
  await page.setViewportSize({ width: 1440, height: 720 })
  await page.goto(data)
  await page.getByTestId('library-table-add-column').click()
  await page.getByTestId('library-table-add-column-name').fill('reviewer')
  await page.getByTestId('library-table-add-column-display-name').fill('Reviewer')
  await page.getByTestId('library-table-add-column-type').click()
  await page.getByRole('option', { name: 'Member', exact: true }).click()
  await page.getByTestId('library-table-add-column-submit').click()

  const row = page.getByTestId(`library-table-row-${id}`)
  await row.getByRole('button', { name: 'Edit Reviewer' }).click()
  await expect(page.getByRole('option', { name: 'Alex Morgan' })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('member-picker.png'), animations: 'disabled' })
  await page.getByTestId('library-editable-input-e2e-property-1').fill('jamie@')
  await expect(page.getByRole('option', { name: 'Alex Morgan' })).toHaveCount(0)
  await page.getByRole('option', { name: 'Jamie Chen' }).click()
  await expect.poll(async () => (await (await request.get('http://127.0.0.1:50063/__e2e/state')).json()).dataWrites)
    .toEqual([expect.objectContaining({
      dataId: id,
      propertyData: [{ propertyId: 'e2e-property-1', value: { member: 'us_jamie' } }],
    })])
  await expect(row).not.toHaveAttribute('aria-busy', 'true')
  await page.reload()
  await expect(row).toContainText('Jamie Chen')
  await addView(page, 'list')
  const entry = page.getByTestId(`repository-list-row-${id}`)
  await expect(entry).toContainText('Jamie Chen')
  await page.getByTestId('repository-filter').click()
  const reviewer = page.getByRole('combobox', { name: 'Reviewer' })
  await reviewer.click()
  await page.getByRole('option', { name: 'Jamie Chen' }).click()
  await expect(page.getByTestId(/^repository-list-row-/)).toHaveCount(1)
  await expect(entry).toBeVisible()
  await reviewer.click()
  await page.getByRole('option', { name: 'Unassigned' }).click()
  await expect(entry).toHaveCount(0)
  await expect(page.getByTestId('repository-list-row-seed-data-202')).toBeVisible()
  await page.goto(`${data}/${id}`)
  await page.getByTestId('data-page-toggle-properties').click()
  const properties = page.getByRole('region', { name: 'Properties' })
  await expect(properties.getByText('Jamie Chen', { exact: true })).toBeVisible()
  await properties.getByRole('button', { name: 'Edit Reviewer' }).click()
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await expect.poll(async () => (await (await request.get('http://127.0.0.1:50063/__e2e/state')).json()).dataWrites.at(-1))
    .toMatchObject({ dataId: id, propertyData: [{ propertyId: 'e2e-property-1', value: { member: '' } }] })
  await page.reload()
  await expect(properties.getByRole('button', { name: 'Edit Reviewer' })).toBeVisible()
  await expect(properties.getByText('Jamie Chen')).toHaveCount(0)
})
