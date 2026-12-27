import type { Page } from '@playwright/test'
import { expect, test } from './test-fixtures'
import { data, id } from './repository-view-helpers'

async function choose(page: Page, label: string, name: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name, exact: true }).click()
}

test('edits only the selected field with a separate record version per row', async ({ page }, testInfo) => {
  const writes: { dataId: string, expectedRecordVersion: string, propertyData: unknown[] }[] = []
  await page.route('**/v1/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON()
    if (query.includes('LibraryClientUpdateData')) writes.push(variables.input)
    return route.continue()
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(data)
  await page.getByRole('button', { name: 'Edit selected rows' }).click()
  await page.getByRole('checkbox', { name: 'Select Prepare release notes' }).check()
  await page.getByRole('checkbox', { name: 'Select Review content schema' }).check()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await choose(page, 'Property', 'Status')
  await choose(page, 'Select values', 'In Review')
  expect(writes).toHaveLength(0)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Review content schema')
  await page.screenshot({ path: testInfo.outputPath('bulk.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: 'Replace existing values' }).click()
  await expect(page.getByText('Saved 2', { exact: true })).toBeVisible()
  expect(writes.map((w) => w.dataId).sort()).toEqual([id, 'seed-data-202'])
  for (const write of writes) {
    expect(write.expectedRecordVersion).toMatch(/^\d+$/)
    expect(write.propertyData).toEqual([{ propertyId: 'prop-status', value: { select: 'status-in_review' } }])
  }
  await page.reload()
  await expect(page.getByTestId(`library-table-row-${id}`)).toContainText('In Review')
  await expect(page.getByTestId('library-table-row-seed-data-202')).toContainText('In Review')
})

test('combines relative conditions and inherits the resolved reader and period', async ({ page }, testInfo) => {
  const seen: { conditions?: { propertyId: string, op: string }[], matchAny?: boolean, search?: string }[] = []
  const creates: { propertyData: unknown[] }[] = []
  await page.route('**/v1/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON()
    if (query.includes('LibraryClientOrganizationMembers')) {
      return route.fulfill({ json: { data: { organization: { users: [
        { id: 'us_reader', name: 'Morgan', role: 'GENERAL', email: 'reader@example.test', image: null },
      ] } } } })
    }
    if (query.includes('LibraryClientAddData')) creates.push(variables.input)
    if (query.includes('LibraryClientRepoProperties') || query.includes('LibraryClientProperties')) {
      return route.fulfill({ json: { data: { properties: [
        { id: 'from', name: 'Start', typ: 'Date', meta: null },
        { id: 'to', name: 'End', typ: 'Date', meta: null },
      ] } } })
    }
    if (!query.includes('LibraryClientRepoData') || variables.repo !== 'photon-core') return route.continue()
    const payload = await (await route.fetch()).json()
    const { repo } = payload.data
    repo.properties.push(
      { id: 'owner', name: 'Owner', typ: 'Member', meta: null },
      { id: 'period', name: 'Period', typ: 'Relation', meta: { databaseId: 'db_people' } },
    )
    if (variables.view) {
      seen.push(variables.view)
      repo.dataList.resolved = (variables.view.conditions ?? []).map(({ op }: { op: string }) =>
        op === 'me' ? ['us_reader'] : op === 'currentPeriod' ? ['data_current'] : ['status-done'])
      if (variables.view.search) {
        repo.dataList.items = [{ ...repo.dataList.items[0], id: 'data_far', name: 'Found beyond page one' }]
        repo.dataList.paginator.totalItems = 1
      }
    }
    return route.fulfill({ json: payload })
  })
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto(data)
  const button = page.getByTestId('repository-filter')
  await button.click()
  const add = page.getByRole('button', { name: 'Add condition' })
  const apply = page.getByRole('button', { name: 'Apply', exact: true })
  await add.click()
  await choose(page, 'Property', 'Owner')
  await apply.click()
  await expect.poll(() => seen.at(-1)?.conditions).toEqual([{ propertyId: 'owner', op: 'me' }])
  await add.click()
  await choose(page, 'Property', 'Period')
  await choose(page, 'Condition', 'Current period')
  await apply.click()
  await expect.poll(() => seen.at(-1)?.conditions?.[1]).toEqual({
    propertyId: 'period', op: 'currentPeriod', startId: 'from', endId: 'to',
  })
  await add.click()
  await choose(page, 'Property', 'Status')
  await choose(page, 'Condition', 'Is not one of')
  await page.getByRole('checkbox', { name: 'Done', exact: true }).check()
  await apply.click()
  await page.getByRole('button', { name: 'Match any' }).click()
  await expect.poll(() => seen.at(-1)?.matchAny).toBe(true)
  await page.getByRole('button', { name: 'Match all' }).click()
  await expect.poll(() => seen.at(-1)?.matchAny).not.toBe(true)
  await page.screenshot({ path: testInfo.outputPath('conditions.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await page.getByTestId('quick-add-row').click()
  await page.getByTestId('quick-row-name').fill('Carry over example')
  await page.getByTestId('quick-row-name').press('Enter')
  await expect.poll(() => creates[0]?.propertyData).toEqual(expect.arrayContaining([
    { propertyId: 'owner', value: { member: 'us_reader' } },
    { propertyId: 'period', value: { relation: ['data_current'] } },
  ]))
  expect(creates[0].propertyData).not.toContainEqual(expect.objectContaining({ propertyId: 'prop-status' }))
  await page.getByTestId('library-table-global-filter').fill('EXAMPLE-8000')
  await expect(page.getByTestId('library-table-row-data_far')).toContainText('Found beyond page one')
  expect(seen.at(-1)?.search).toBe('EXAMPLE-8000')
})

test('drills down from live incoming counts and reloads the summary with the listing', async ({ page }, testInfo) => {
  let queries = 0
  let include: unknown
  await page.route('**/v1/graphql', async (route) => {
    const { query, variables } = route.request().postDataJSON()
    if (query.includes('LibraryClientIncomingRelations')) {
      if (variables.selection) queries++
      return route.fulfill({ json: { data: { repo: { incomingRelations: [{
        databaseId: 'db_people', relationId: 'ref', repo: 'people', name: 'Examples', label: 'Project',
        groups: [{ id: 'state', name: 'Stage', typ: 'Select', meta: {
          options: [{ id: 'complete', name: 'Complete' }, { id: 'open', name: 'Open' }],
        } }],
        records: (variables.selection?.recordIds ?? []).map((recordId: string) => ({
          recordId, total: 12, counts: [{ optionId: 'complete', count: 9 }, { optionId: 'open', count: 3 }],
        })),
      }] } } } })
    }
    if (query.includes('LibraryClientRepoData') && variables.repo === 'people') {
      include = variables.view?.conditions
      const response = await (await route.fetch()).json()
      response.data.repo.dataList.resolved = [['record']]
      return route.fulfill({ json: response })
    }
    return route.continue()
  })
  await page.setViewportSize({ width: 1480, height: 800 })
  await page.goto(data)
  await page.getByTestId('repository-filter').click()
  await page.getByRole('button', { name: 'Summarize related records' }).click()
  await choose(page, 'Incoming relation', 'Examples / Project')
  await choose(page, 'Group by', 'Stage')
  await choose(page, 'Completion value', 'Complete')
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await page.keyboard.press('Escape')
  const first = page.getByTestId(`library-table-row-${id}`)
  await first.getByRole('button', { name: 'View related records 9 of 12' }).click()
  await expect.poll(() => include).toEqual([{ propertyId: 'ref', op: 'is', values: [id] }])
  await page.getByRole('button', { name: /Open\s*3/ }).click()
  await expect.poll(() => include).toEqual([
    { propertyId: 'ref', op: 'is', values: [id] }, { propertyId: 'state', op: 'is', values: ['open'] },
  ])
  await page.screenshot({ path: testInfo.outputPath('progress.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  const before = queries
  await page.getByTestId('data-options').click()
  await page.getByRole('menuitem', { name: 'Refresh data', exact: true }).click()
  await expect.poll(() => queries).toBeGreaterThan(before)
})
