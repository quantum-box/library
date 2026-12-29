import { expect, test } from './test-fixtures'
import type { APIRequestContext } from '@playwright/test'

const api = 'http://127.0.0.1:50063'
const orgUsername = 'quantum-box'
const repoUsername = 'photon-core'
const dataId = 'seed-data-201'
const route = `/${orgUsername}/${repoUsername}/data/${dataId}`

async function mutate(request: APIRequestContext, operation: string, fields: Record<string, unknown>) {
  const response = await request.post(`${api}/v1/graphql`, { data: {
    query: `mutation LibraryClient${operation}`,
    variables: { input: { orgUsername, repoUsername, ...fields } },
  } })
  expect(response.ok()).toBeTruthy()
  const result = await response.json()
  expect(result.errors).toBeUndefined()
  return result.data
}

test('creates a Relation from the table, follows it, and returns through the backlink', async ({ page, request }) => {
  await page.goto(`/${orgUsername}/${repoUsername}/data`)
  await page.getByTestId('library-table-add-column').click()
  await page.getByTestId('library-table-add-column-name').fill('reviewer')
  await page.getByTestId('library-table-add-column-display-name').fill('Reviewer')
  await page.getByTestId('library-table-add-column-type').click()
  await page.getByRole('option', { name: 'Relation', exact: true }).click()
  const submit = page.getByTestId('library-table-add-column-submit')
  await expect(submit).toBeDisabled()
  await page.getByRole('combobox', { name: 'Related repository' }).selectOption('db_people')
  await submit.click()
  const cell = page.getByTestId(`library-table-row-${dataId}`).getByTestId('library-relation-cell-e2e-property-1')
  await cell.click()
  const editor = page.getByRole('dialog', { name: 'Edit Reviewer' })
  const search = editor.getByRole('combobox')
  await expect(search).toBeFocused()
  await search.fill('person-aoi')
  await expect(editor.getByRole('option')).toHaveCount(1)
  await search.press('Enter')
  await expect(editor.getByRole('option', { name: /Aoi Tanaka/ })).toHaveAttribute('aria-checked', 'true')
  await editor.getByRole('button', { name: /Save 1 link/ }).click()
  await expect.poll(async () => (await (await request.get(`${api}/__e2e/state`)).json()).dataWrites).toEqual([
    expect.objectContaining({
      dataId,
      expectedRecordVersion: '1',
      propertyData: [{ propertyId: 'e2e-property-1', value: { relation: ['person-aoi'] } }],
    }),
  ])
  const link = page.getByTestId(`library-table-row-${dataId}`).getByRole('link', { name: 'Aoi Tanaka' })
  await link.click()
  await expect(page).toHaveURL('/quantum-box/people/data/person-aoi')
  await expect(page.getByRole('heading', { name: 'Aoi Tanaka' })).toBeVisible()
  await page.goto(route)
  const related = page.getByRole('button', { name: 'Related records', exact: true })
  await related.click()
  const dialog = page.getByRole('dialog', { name: 'Related records' })
  await expect(dialog.getByRole('heading', { name: 'References', exact: true })).toBeVisible()
  await dialog.getByRole('link', { name: /Aoi Tanaka.*Reviewer/ }).click()
  await expect(page.getByRole('heading', { name: 'Aoi Tanaka' })).toBeVisible()
  await related.click()
  await expect(dialog.getByRole('heading', { name: 'Referenced by' })).toBeVisible()
  await dialog.getByRole('link', { name: /Prepare release notes.*Reviewer/ }).click()
  await expect(page).toHaveURL(new RegExp(`${route}$`))
  await expect(page.getByRole('heading', { name: 'Prepare release notes' })).toBeVisible()
  await page.getByRole('button', { name: 'Version history', exact: true }).click()
  const history = page.getByRole('dialog', { name: 'Version history' })
  await history.getByRole('button', { name: /v1.*Prepare release notes/ }).click()
  await expect(history.getByRole('heading', { name: 'Reviewer' })).toBeVisible()
  const target = history.getByRole('listitem').filter({ hasText: 'Aoi Tanaka' })
  await expect(target).toBeVisible()
  await expect(target.getByText('person-aoi', { exact: true })).toBeVisible()
})

test('clears a relation and restores both directions from the same saved link', async ({ page, request }) => {
  const { addProperty } = await mutate(request, 'AddRepositoryProperty', {
    propertyName: 'reviewer', displayName: 'Reviewer', propertyType: 'RELATION', meta: { relation: 'db_people' },
  })
  await mutate(request, 'UpdateData', {
    dataId, dataName: 'Prepare release notes', expectedRecordVersion: '1',
    propertyData: [{ propertyId: addProperty.id, value: { relation: ['person-aoi'] } }],
  })
  await page.goto(route)
  await page.getByTestId('data-page-toggle-properties').click()
  const cell = page.getByTestId(`library-relation-cell-${addProperty.id}`)
  await expect(cell).toBeVisible()
  const reviewer = page.getByTestId('data-editor-page').getByRole('link', { name: 'Aoi Tanaka' })
  await expect(reviewer).toHaveAttribute('href', '/quantum-box/people/data/person-aoi')
  await cell.click()
  const editor = page.getByRole('dialog', { name: 'Edit Reviewer' })
  await editor.getByRole('button', { name: 'Clear links' }).click()
  await editor.getByRole('button', { name: 'Save 0 links' }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(cell).toHaveText('No related records')
  const related = page.getByRole('button', { name: 'Related records', exact: true })
  await related.click()
  await expect(page.getByText('No related records are visible.')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Version history', exact: true }).click()
  const history = page.getByRole('dialog', { name: 'Version history' })
  await history.getByRole('button', { name: /v2.*Prepare release notes/ }).click()
  await expect(history.getByText('Aoi Tanaka')).toBeVisible()
  await history.getByRole('button', { name: 'Restore as new version' }).click()
  await history.getByRole('button', { name: 'Confirm' }).click()
  await reviewer.click()
  await expect(page).toHaveURL('/quantum-box/people/data/person-aoi')
  await expect(page.getByRole('heading', { name: 'Aoi Tanaka' })).toBeVisible()
  await related.click()
  const backlink = page.getByRole('link', { name: /Prepare release notes.*Reviewer/ })
  await expect(backlink).toContainText('v4')
})

test('a concurrent change requires a fresh comparison before restoring a prior title and body', async ({ page, request }) => {
  await mutate(request, 'UpdateData', {
    dataId, dataName: 'Edited title', expectedRecordVersion: '1',
    propertyData: [{ propertyId: 'prop-description', value: { markdown: 'A revised body' } }],
  })
  await page.goto(route)
  const editor = page.locator('.record-body-blocknote')
  await expect(editor).toContainText('A revised body')
  const history = page.getByRole('button', { name: 'Version history', exact: true })
  await history.click()
  const dialog = page.getByRole('dialog', { name: 'Version history' })
  await dialog.getByRole('button', { name: /v1.*Prepare release notes/ }).click()
  await expect(dialog.getByText('Seed data for deterministic E2E coverage.')).toBeVisible()
  await expect(dialog.getByText('A revised body')).toBeVisible()
  const restore = dialog.getByRole('button', { name: 'Restore as new version' })
  const confirm = dialog.getByRole('button', { name: 'Confirm' })
  await restore.click()
  await mutate(request, 'UpdateData', { dataId, dataName: 'Concurrent edit', expectedRecordVersion: '2' })
  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText('The record changed')
  await dialog.getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog.getByText('Concurrent edit')).toBeVisible()
  await restore.click()
  await confirm.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Prepare release notes' })).toBeVisible()
  await expect(editor).toContainText('Seed data for deterministic E2E coverage.')
  await page.reload()
  await expect(editor).toContainText('Seed data for deterministic E2E coverage.')
  await history.click()
  await expect(dialog.getByText('v4', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /v3.*Concurrent edit/ })).toBeVisible()
})
