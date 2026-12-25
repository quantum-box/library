import { test, expect } from './test-fixtures'

const route = '/quantum-box/photon-core/data/seed-data-201'

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the ${name} header calls a record saved only once its body is`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const release = Promise.withResolvers<void>()
    let reject = false
    await page.route('**/v1/graphql', async (request) => {
      if (!request.request().postDataJSON()?.query?.includes('LibraryClientUpdateData')) return request.fallback()
      if (reject) return request.fulfill({ json: { errors: [{ message: 'Rejected by the test' }] } })
      await release.promise
      return request.fallback()
    })
    await page.goto(route)
    const status = page.getByTestId('data-editor-save-status')
    await expect(status).toHaveAccessibleName('Saved')
    await expect(status.locator('svg')).toBeVisible()
    const labelWidth = await status.locator('span').evaluate((label) => label.getBoundingClientRect().width)
    if (name === 'phone') expect(labelWidth).toBeLessThanOrEqual(1)
    else expect(labelWidth).toBeGreaterThan(10)

    const editor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.insertText(' Typed just now.')
    await expect(status).toHaveAccessibleName('Saving')
    await page.screenshot({ path: `test-results/save-status-${name}-saving.png` })
    release.resolve()
    await expect(status).toHaveAccessibleName('Saved')
    await page.screenshot({ path: `test-results/save-status-${name}-saved.png` })

    reject = true
    await page.keyboard.insertText(' Refused.')
    await expect(status).toHaveAccessibleName('Save failed')
    await expect(page.getByTestId('data-editor-retry-save')).toBeVisible()
    await page.screenshot({ path: `test-results/save-status-${name}-failed.png` })
    reject = false
    await page.getByTestId('data-editor-retry-save').click()
    await expect(status).toHaveAccessibleName('Saved')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}
