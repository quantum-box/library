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

test('finds a member beyond the first page and combines a status filter', async ({ page }) => {
  const person = 'us_jamie'
  const seen: Array<Record<string, string>> = []
  await page.route('**/v1/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON()
    if (query.includes('LibraryClientOrganizationMembers')) {
      return route.fulfill({ json: { data: { organization: { users: [
        { id: person, name: 'Jamie Chen', email: 'jamie@example.test', image: null, role: 'GENERAL' },
      ] } } } })
    }
    if (!query.includes('LibraryClientRepoData')) return route.continue()
    const filters: Record<string, string> = Object.fromEntries(
      (variables.filters ?? []).map((v: { propertyId: string; value: string }) => [v.propertyId, v.value]),
    )
    seen.push(filters)
    const response = await route.fetch()
    const payload = await response.json()
    const repo = payload.data.repo
    repo.properties.push({ id: 'owner', name: 'Reviewer', typ: 'Member', meta: null })
    const [first, second] = repo.dataList.items
    const other = Array.from({ length: 100 }, (_, n) => ({ ...first, id: `unassigned-${n}`, name: `Unassigned item ${n}` }))
    const assigned = [first, second].map((item) => ({
      ...item, propertyData: [...item.propertyData, { propertyId: 'owner', value: { member: person } }],
    }))
    const rows = filters.owner === person ? filters['prop-status'] === 'status-todo' ? assigned.slice(0, 1) : assigned : other
    repo.dataList.items = rows
    repo.dataList.paginator.totalItems = filters.owner ? rows.length : 102
    repo.dataList.paginator.totalPages = filters.owner ? 1 : 2
    await route.fulfill({ json: payload })
  })
  await page.goto(data)
  await expect(page.getByTestId('library-table-row-unassigned-0')).toBeVisible()
  const row = page.getByTestId(`library-table-row-${id}`)
  const second = page.getByTestId('library-table-row-seed-data-202')
  await expect(row).toHaveCount(0)
  await page.getByTestId('repository-filter').click()
  await page.getByRole('combobox', { name: 'Reviewer' }).click()
  await page.getByRole('option', { name: 'Jamie Chen' }).click()
  await expect(row).toBeVisible()
  await expect(second).toBeVisible()
  await page.getByRole('combobox', { name: 'Status', exact: true }).click()
  await page.getByRole('option', { name: 'Todo', exact: true }).click()
  await expect.poll(() => seen.at(-1)).toEqual({ owner: person, 'prop-status': 'status-todo' })
  await expect(row).toBeVisible()
  await expect(second).toHaveCount(0)
  await expect(page.getByTestId('library-table-load-more')).toHaveCount(0)
})
