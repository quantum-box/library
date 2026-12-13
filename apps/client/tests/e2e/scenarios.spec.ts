import { expect, test } from './test-fixtures'

test.use({ locale: 'ja-JP' })

for (const width of [390, 1440]) {
  test(`try hiring plans without writing to a repository at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const writes: string[] = []
    await page.route('**/v1beta/repos/quantum-box/photon-core/scenarios**', async (route) => {
      const request = route.request()
      if (request.method() !== 'GET') writes.push(request.url())
      await route.fulfill({ json: { items: [], next: null } })
    })
    await page.goto('/quantum-box/photon-core/scenarios')
    const example = page.getByRole('region', { name: /予算.*12人を採用/ })
    await expect(example).toBeVisible()
    const result = example.getByRole('status')
    await expect(result).toContainText('予算を1,200万円超えます')
    await example.getByRole('button', { name: /6月に12人/ }).click()
    await expect(result).toContainText('すべての条件を満たす')
    await example.getByRole('checkbox', { name: '4月に最低8人' }).check()
    await expect(result).toContainText('4月に人が足りません')
    await example.getByRole('button', { name: /4月に8人、10月に4人/ }).click()
    await expect(result).toContainText('すべての条件を満たす')
    await expect(result).toContainText('1,200万円')
    await expect(example.getByRole('button', { name: /4月に8人、10月に4人/ })).toHaveAttribute('aria-pressed', 'true')
    await page.screenshot({ path: info.outputPath('hiring.png'), animations: 'disabled' })
    await example.getByRole('button', { name: 'この案をもとに設定する' }).click()
    await expect(page.getByRole('checkbox', { name: '4月に最低8人' })).toBeChecked()
    await expect(page.getByRole('button', { name: '承認を依頼' })).toBeDisabled()
    await expect(page.getByText(/4月入社 8 人.*10月入社 4 人/)).toBeVisible()
    await page.screenshot({ path: info.outputPath('rules.png'), animations: 'disabled' })
    expect(writes).toEqual([])
  })
}
