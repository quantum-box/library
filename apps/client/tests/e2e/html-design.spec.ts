import { expect, test } from './test-fixtures'
import type { Page } from '@playwright/test'

const api = 'http://127.0.0.1:50063'
const route = '/quantum-box/photon-core/data/seed-data-201'

const artifact = `<!doctype html>
<html>
<head>
  <style>
    body { font-family: sans-serif; margin: 24px; }
    .card { padding: 24px; border-radius: 12px; background: #eef; width: 320px; }
  </style>
</head>
<body>
  <!-- keep me -->
  <div class="card">
    <h1 id="title">Quarterly <b>plan</b> 2026</h1>
    <a id="link" href="https://example.com">Read more</a>
  </div>
  <p id="second">Second &amp; last</p>
  <p id="made"></p>
  <script>
    document.getElementById('made').textContent = 'Made by script'
    window.addEventListener('click', () => { document.body.style.background = 'red' })
  </script>
</body>
</html>`

async function openDesign(page: Page) {
  await page.request.post(`${api}/v1/graphql`, {
    data: {
      query: 'mutation LibraryClientUpdateRepositoryProperty { updateProperty { id } }',
      variables: {
        id: 'prop-description',
        input: { orgUsername: 'quantum-box', repoUsername: 'photon-core', propertyName: 'Body', propertyType: 'Html' },
      },
    },
  })
  await page.request.post(`${api}/v1/graphql`, {
    data: {
      query: 'mutation LibraryClientUpdateData { updateData { id } }',
      variables: {
        input: {
          orgUsername: 'quantum-box', repoUsername: 'photon-core', dataId: 'seed-data-201',
          propertyData: [{ propertyId: 'prop-description', value: { html: artifact } }],
        },
      },
    },
  })
  await page.goto(route)
  await page.getByTestId('html-artifact-tab-design').click()
  await expect(page.frameLocator('[data-testid="html-design-frame"]').locator('#made')).toHaveText('Made by script')
}

const savedHtml = async (page: Page): Promise<string> => {
  const state = await (await page.request.get(`${api}/__e2e/state`)).json()
  return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
    .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value.html
}

const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click()

test('edits an HTML artifact by hand and saves only what changed', async ({ page }) => {
  await openDesign(page)
  const frame = page.frameLocator('[data-testid="html-design-frame"]')
  const selected = page.getByTestId('html-design-selected')

  // Retype one run of a heading that also holds a <b>.
  await frame.locator('#title').dblclick({ position: { x: 20, y: 20 } })
  await page.keyboard.type('Yearly <big> ')
  // Saving takes text that is still being typed.
  await save(page)
  let expected = artifact.replace('Quarterly <b>', 'Yearly &lt;big&gt; <b>')
  await expect.poll(() => savedHtml(page)).toBe(expected)

  // Drag it.
  await expect(selected).toHaveText('<h1>')
  const box = (await frame.locator('#title').boundingBox())!
  await page.mouse.move(box.x + 30, box.y + 20)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 30, { steps: 4 })
  await page.mouse.move(box.x + 70, box.y + 32)
  await page.mouse.up()
  await page.keyboard.press('ControlOrMeta+s')
  expected = expected.replace('<h1 id="title">', '<h1 style="translate: 40px 12px" id="title">')
  await expect.poll(() => savedHtml(page)).toBe(expected)
  await expect(page.getByLabel('X', { exact: true })).toHaveValue('40')

  // Restyle it from the panel.
  await page.getByLabel('Font size').fill('40')
  await page.getByLabel('Font size').press('Enter')
  await expect(frame.locator('#title')).toHaveCSS('font-size', '40px')
  await page.keyboard.press('ControlOrMeta+s')
  expected = expected.replace('40px 12px"', '40px 12px; font-size: 40px"')
  await expect.poll(() => savedHtml(page)).toBe(expected)
  await expect(frame.locator('#title')).toHaveCSS('font-size', '40px')

  // Resize the card by its corner: 368px wide outside, 320px of CSS width.
  // Dragging across the page selects elements, never text.
  const second = (await frame.locator('#second').boundingBox())!
  await page.mouse.move(second.x + 2, second.y + second.height + 2)
  await page.mouse.down()
  await page.mouse.move(second.x + 60, second.y + 5, { steps: 4 })
  await page.mouse.up()
  expect(await frame.locator('body').evaluate(() => String(window.getSelection()))).toBe('')

  await frame.locator('.card').click({ position: { x: 5, y: 5 } })
  await expect(selected).toHaveText('<div>')
  const card = (await frame.locator('.card').boundingBox())!
  await page.mouse.move(card.x + card.width, card.y + card.height / 2)
  await page.mouse.down()
  await page.mouse.move(card.x + card.width + 50, card.y + card.height / 2, { steps: 5 })
  await page.mouse.up()
  await save(page)
  expected = expected.replace('<div class="card">', '<div style="width: 370px" class="card">')
  await expect.poll(() => savedHtml(page)).toBe(expected)

  // The document's own click handler and links stay out of the way.
  await frame.locator('#link').click()
  await expect(selected).toHaveText('<a>')
  await expect(frame.locator('body')).not.toHaveCSS('background-color', 'rgb(255, 0, 0)')

  // Structure, by keyboard and by button.
  await frame.locator('#second').click()
  await expect(selected).toHaveText('<p>')
  await page.keyboard.press('Delete')
  await save(page)
  await expect.poll(() => savedHtml(page)).toBe(expected.replace('<p id="second">Second &amp; last</p>', ''))
  await page.getByRole('button', { name: 'Undo' }).click()
  await save(page)
  await expect.poll(() => savedHtml(page)).toBe(expected)
  await frame.locator('#second').click()
  await page.getByRole('button', { name: 'Move earlier' }).click()
  await save(page)
  await expect.poll(async () => (await savedHtml(page)).indexOf('id="second"'))
    .toBeLessThan(expected.indexOf('class="card"'))
  await expect(selected).toHaveText('<p>')
  await page.keyboard.press('ControlOrMeta+z')
  await save(page)
  await expect.poll(() => savedHtml(page)).toBe(expected)

  await page.reload()
  await expect(page.frameLocator('[data-testid="html-preview-frame"]').locator('#title')).toContainText('Yearly <big>')
})

test('refuses to edit text a script wrote', async ({ page }) => {
  await openDesign(page)
  const frame = page.frameLocator('[data-testid="html-design-frame"]')
  await frame.locator('#made').dblclick({ position: { x: 10, y: 8 } })
  await page.keyboard.type('Changed')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert').filter({ hasText: 'Code tab' })).toBeVisible()
  await expect(frame.locator('#made')).toHaveText('Made by script')
  expect(await savedHtml(page)).toBe(artifact)
})

test('keeps design changes as a draft until they are saved or discarded', async ({ page }) => {
  await openDesign(page)
  const design = page.frameLocator('[data-testid="html-design-frame"]')
  const discard = page.getByRole('button', { name: 'Discard', exact: true })
  const status = page.getByTestId('data-editor-save-status')

  await design.locator('#second').click()
  await page.keyboard.press('Delete')
  await expect(design.locator('#second')).toHaveCount(0)
  await expect(status).toHaveAccessibleName('Unsaved')
  // Longer than the Code tab waits before it saves by itself.
  await page.waitForTimeout(1_000)
  expect(await savedHtml(page)).toBe(artifact)

  // Every tab shows the draft.
  await page.getByTestId('html-artifact-tab-code').click()
  await expect(page.getByTestId('html-artifact-code')).not.toHaveValue(/id="second"/)

  // Leaving asks first.
  await page.getByRole('link', { name: 'photon-core', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Discard unsaved edits?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(new RegExp(route))

  await page.getByTestId('html-artifact-tab-design').click()
  await expect(design.locator('#second')).toHaveCount(0)
  await discard.click()
  await page.getByTestId('html-artifact-discard-confirm').click()
  await expect(design.locator('#second')).toBeVisible()
  await expect(discard).toHaveCount(0)
  await expect(status).not.toHaveAccessibleName('Unsaved')
  expect(await savedHtml(page)).toBe(artifact)
})
