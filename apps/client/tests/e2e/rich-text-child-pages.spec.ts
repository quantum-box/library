import { expect, test } from './test-fixtures'

const api = 'http://127.0.0.1:50063'
const repository = '/quantum-box/photon-core'
const parentId = 'seed-data-201'
const parentHref = `${repository}/data/${parentId}`
const rootId = 'seed-data-202'
const rootTitle = 'Review content schema'
const title = 'Nested release checklist'
const existingBody = 'Release instructions to preserve.'

for (const existingParentProperties of [false, true]) {
  test(`adds a child link without leaving RichText ${existingParentProperties ? 'using the default parent property' : 'with an automatic parent property'}`, async ({ page }) => {
    const repositoryInput = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
    let defaultParentPropertyId: string | undefined
    await page.request.post(`${api}/v1/graphql`, {
      data: {
        query: 'mutation LibraryClientUpdateRepositoryProperty { updateProperty { id } }',
        variables: { id: 'prop-description', input: { ...repositoryInput, propertyName: 'Body', propertyType: 'RICH_TEXT' } },
      },
    })
    await page.request.post(`${api}/v1/graphql`, {
      data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: { input: { ...repositoryInput, dataId: parentId, propertyData: [{
          propertyId: 'prop-description',
          value: { richText: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: existingBody, styles: {} }] }]) },
        }] } },
      },
    })
    if (existingParentProperties) {
      for (const [propertyName, displayName] of [['release_parent', 'Release parent'], ['parent', 'General parent']]) {
        const response = await page.request.post(`${api}/v1/graphql`, {
          data: {
            query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
            variables: { input: { ...repositoryInput, propertyName, displayName, propertyType: 'PARENT' } },
          },
        })
        if (propertyName === 'parent') {
          const { data } = await response.json()
          defaultParentPropertyId = data.addProperty.id
          const assigned = await page.request.post(`${api}/v1/graphql`, {
            data: {
              query: 'mutation LibraryClientUpdateData { updateData { id } }',
              variables: { input: { ...repositoryInput, dataId: parentId, propertyData: [{
                propertyId: defaultParentPropertyId,
                value: { relation: [rootId] },
              }] } },
            },
          })
          expect(assigned.ok()).toBe(true)
        }
      }
    }

    await page.goto(parentHref)
    const editor = page.locator('.record-body-blocknote')
    const body = editor.locator('[contenteditable="true"]').first()
    await expect(body).toContainText(existingBody)
    await body.click()
    await body.press('ControlOrMeta+End')
    await body.press('Enter')
    await body.pressSequentially('/child')
    if (existingParentProperties) {
      let failParentSave = true
      await page.route('**/v1/graphql', async (route) => {
        const request = route.request().postDataJSON()
        if (failParentSave && request?.query?.includes('LibraryClientUpdateData') && request.variables?.input?.dataId === parentId) {
          failParentSave = false
          await route.fulfill({ status: 500 })
          return
        }
        await route.continue()
      })
    } else {
      await page.route('**/v1beta/repos/quantum-box/photon-core/data/*/upsert', async (request) => {
        const response = await request.fetch()
        expect(response.status()).toBe(201)
        await request.abort()
      }, { times: 1 })
    }
    await expect(page.getByRole('option', { name: /^Create child page/ })).toBeVisible()
    await page.keyboard.press('Enter')
    const retry = editor.getByRole('button', { name: 'Retry' })
    await expect(retry).toBeVisible()
    await expect(page).toHaveURL(parentHref)
    await retry.click()

    const link = body.getByRole('link', { name: 'Untitled' })
    await expect(link).toBeVisible()
    await expect(link).toHaveCSS('display', 'inline-flex')
    const childHref = await link.getAttribute('href') ?? ''
    const childId = childHref.split('/').at(-1)
    expect(childHref).toMatch(/^\/quantum-box\/photon-core\/data\/data_[0-7][0-9a-hjkmnp-tv-z]{25}$/)

    await expect.poll(async () => {
      const state = await (await page.request.get(`${api}/__e2e/state`)).json()
      const parentProperties = state.properties.filter((property: { typ: string }) => property.typ === 'PARENT')
      expect(parentProperties).toHaveLength(existingParentProperties ? 2 : 1)
      const chosen = parentProperties.find((property: { name: string }) => property.name === 'parent')
      const child = state.data.find((record: { id: string }) => record.id === childId)
      const siblings = state.data.filter((record: { propertyData: Array<{ propertyId: string; value: { dataIds?: string[] } }> }) => record.propertyData.some(
        (entry) => entry.propertyId === chosen.id && entry.value.dataIds?.includes(parentId),
      ))
      expect(siblings).toHaveLength(1)
      expect(child.propertyData).toContainEqual({ propertyId: chosen.id, value: { dataIds: [parentId] } })
      const parent = state.data.find((record: { id: string }) => record.id === parentId)
      const richText = parent.propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value.richText
      return { name: child.name, links: richText.split(childHref).length - 1 }
    }).toEqual({ name: 'Untitled', links: 1 })
    await expect(page).toHaveURL(parentHref)
    await expect(body).toContainText(existingBody)

    await link.click()
    await expect(page).toHaveURL(childHref)
    const childTitle = page.getByTestId('data-editor-title')
    await expect(childTitle).toHaveText('Untitled')
    await childTitle.click()
    const titleInput = page.getByTestId('data-editor-title-input')
    await titleInput.fill(title)

    const titleSave = Promise.withResolvers<void>()
    if (existingParentProperties) {
      // Leave while the title save is in flight and the parent still reads the old name.
      await page.route('**/v1/graphql', async (route) => {
        const request = route.request().postDataJSON()
        if (request?.query?.includes('LibraryClientUpdateData') && request.variables?.input?.dataId === childId) {
          expect(request.variables.input.propertyData).not.toContainEqual(
            expect.objectContaining({ propertyId: defaultParentPropertyId }),
          )
          await titleSave.promise
        }
        await route.fallback()
      })
    }
    try {
      await titleInput.press('Enter')
      await expect(childTitle).toHaveText(title)
      if (!existingParentProperties) {
        await expect(page.getByText('Saved', { exact: true })).toBeVisible()
      }
      await page.goBack()
      if (existingParentProperties) await expect(link).toBeVisible()
    } finally {
      titleSave.resolve()
    }
    await expect(page).toHaveURL(parentHref)
    await expect(body).toContainText(existingBody)
    const renamedLink = body.getByRole('link', { name: title, exact: true })
    await expect(renamedLink).toHaveCSS('display', 'inline-flex')
    await expect(renamedLink).toHaveAttribute('href', childHref)
    await page.reload()
    await expect(renamedLink).toBeVisible()
    const parentTitle = await page.getByTestId('data-editor-title').innerText()
    await renamedLink.hover()
    const preview = page.getByRole('link', { name: title, exact: true }).filter({ hasText: parentTitle })
    await expect(preview).toContainText('quantum-box / ')
    await expect(preview).toContainText(parentTitle)
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await page.mouse.move(0, 0)
    await renamedLink.hover()
    await preview.click()
    await expect(page).toHaveURL(childHref)
    await expect(page.getByTestId('data-editor-title')).toHaveText(title)
    const header = page.getByTestId('data-editor-page').locator('header')
    const breadcrumb = header.getByRole('navigation', { name: 'Page hierarchy' })
    await expect(breadcrumb.getByText(title, { exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(header.getByText(childId ?? '', { exact: true })).toHaveCount(0)
    const parent = breadcrumb.getByRole('link', { name: parentTitle, exact: true })
    await expect(parent).toHaveAttribute('href', parentHref)
    if (existingParentProperties) {
      await expect(breadcrumb.getByRole('link')).toHaveText([rootTitle, parentTitle])
      await breadcrumb.getByRole('link', { name: rootTitle }).click()
      await expect(page).toHaveURL(`${repository}/data/${rootId}`)
    } else {
      await parent.click()
      await expect(page).toHaveURL(parentHref)
    }
    await expect(breadcrumb).toHaveCount(0)
    await expect(header.getByText(existingParentProperties ? rootTitle : parentTitle, { exact: true })).toBeVisible()
  })
}
