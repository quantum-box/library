import { expect, test } from './test-fixtures'
import type { Locator } from '@playwright/test'

const api = 'http://127.0.0.1:50063'
const repository = '/quantum-box/photon-core'
const parentId = 'seed-data-201'
const destinationId = 'seed-data-202'
const parentHref = `${repository}/data/${parentId}`
const destinationHref = `${repository}/data/${destinationId}`
const destinationName = 'Review content schema'
const parentName = 'Prepare release notes'
const bodyPropertyId = 'prop-description'

function pastePageUrl(target: Locator, url: string) {
  return target.evaluate((element, pastedUrl) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', pastedUrl)
    return element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, url)
}

test.beforeEach(async ({ request }) => {
  const repositoryInput = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  const property = await request.post(`${api}/v1/graphql`, { data: {
    query: 'mutation LibraryClientUpdateRepositoryProperty { updateProperty { id } }',
    variables: { id: bodyPropertyId, input: { ...repositoryInput, propertyName: 'Body', propertyType: 'RICH_TEXT' } },
  } })
  expect(property.ok()).toBe(true)
  const body = await request.post(`${api}/v1/graphql`, { data: {
    query: 'mutation LibraryClientUpdateData { updateData { id } }',
    variables: { input: { ...repositoryInput, dataId: parentId, propertyData: [{
      propertyId: bodyPropertyId,
      value: { richText: JSON.stringify([
        { type: 'htmlPreview', props: { source: '' } },
        { type: 'paragraph', content: 'See ' },
      ]) },
    }] } },
  } })
  expect(body.ok()).toBe(true)
})

for (const choice of ['Mention', 'Child page'] as const) {
  test(`pastes a same-repository page as ${choice}`, async ({ page, request }) => {
    await page.goto(parentHref)
    const editor = page.locator('.record-body-blocknote')
    const body = editor.locator('[contenteditable="true"]').first()
    await expect(body).toContainText('See')
    await body.press('ControlOrMeta+End')
    await pastePageUrl(body, new URL(`${destinationHref}?view=table`, page.url()).href)

    const dialog = page.getByRole('dialog', { name: 'Paste page link' })
    await expect(dialog.getByText(destinationName)).toBeVisible()
    await dialog.getByRole('button', { name: choice, exact: true }).click()
    await expect(dialog).toBeHidden()
    const link = editor.getByRole('link', { name: destinationName, exact: true })
    await expect(link).toHaveAttribute('href', destinationHref)
    await expect(editor.locator('.library-child-page-link')).toHaveCount(choice === 'Child page' ? 1 : 0)

    await expect.poll(async () => {
      const state = await (await request.get(`${api}/__e2e/state`)).json()
      const parent = state.data.find((record: { id: string }) => record.id === parentId)
      return parent.propertyData.find(({ propertyId }: { propertyId: string }) =>
        propertyId === bodyPropertyId,
      )?.value.richText
    }).toContain(destinationHref)

    await page.reload()
    await expect(link).toHaveCount(1)
    await link.click()
    await expect(page).toHaveURL(destinationHref)
    const hierarchy = page.getByRole('navigation', { name: 'Page hierarchy' })
    if (choice === 'Child page') {
      await expect(hierarchy.getByRole('link', { name: parentName })).toBeVisible()
    } else {
      await expect(page.getByTestId('data-editor-title')).toHaveText(destinationName)
      await expect(hierarchy.getByRole('link', { name: parentName })).toHaveCount(0)
      const state = await (await request.get(`${api}/__e2e/state`)).json()
      expect(state.dataWrites).not.toContainEqual(expect.objectContaining({ dataId: destinationId }))
    }
  })
}

test('leaves URL pastes in the HTML source field to the browser', async ({ page }) => {
  await page.goto(parentHref)
  const source = page.getByTestId('html-preview-block-code')
  await expect(source).toBeEditable()
  await source.focus()
  expect(await pastePageUrl(source, new URL(destinationHref, page.url()).href)).toBe(true)
  await expect(page.getByRole('dialog', { name: 'Paste page link' })).toHaveCount(0)
})
