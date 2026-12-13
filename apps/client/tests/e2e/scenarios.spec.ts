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

test.describe('public hiring example', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('the example does not make repository scenarios public', async ({ page }) => {
    await page.goto('/scenarios/')
    await expect(page.getByRole('region', { name: /予算.*12人を採用/ })).toBeVisible()
    await page.goto('/quantum-box/photon-core/scenarios')
    await expect(page.getByLabel('メールアドレスまたはユーザー名')).toBeVisible()
    await expect(page.getByRole('region', { name: /予算.*12人を採用/ })).toHaveCount(0)
  })

  for (const width of [390, 1440]) {
    test(`compares monthly staffing without sign-in or a repository at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 })
      const calls: string[] = []
      await page.route(/\/(v1beta|v1\/graphql)\b/, async (route) => {
        calls.push(route.request().url())
        await route.abort()
      })
      await page.goto('/scenarios')
      const example = page.getByRole('region', { name: /予算.*12人を採用/ })
      const months = example.getByRole('listitem')
      await expect(months).toHaveCount(12)
      await expect(example.getByRole('button', { name: 'この案をもとに設定する' })).toHaveCount(0)
      await example.getByRole('button', { name: /6月に12人/ }).click()
      await expect(months.nth(0)).toHaveText('4月0')
      await expect(months.nth(1)).toHaveText('5月0')
      await expect(months.nth(2)).toHaveText('6月12')
      await example.getByRole('checkbox', { name: '4月に最低8人' }).check()
      await expect(example.getByRole('status')).toContainText('4月に人が足りません')
      await page.screenshot({ path: info.outputPath('june.png'), animations: 'disabled' })
      await example.getByRole('button', { name: /4月に8人、10月に4人/ }).click()
      await expect(example.getByRole('status')).toContainText('すべての条件を満たす')
      await expect(months.nth(0)).toHaveText('4月8')
      await expect(months.nth(5)).toHaveText('9月8')
      await expect(months.nth(6)).toHaveText('10月12')
      await expect(months.last()).toHaveText('3月12')
      await page.screenshot({ path: info.outputPath('split.png'), animations: 'disabled' })
      await page.getByRole('button', { name: 'リセット' }).click()
      await expect(example.getByRole('checkbox')).not.toBeChecked()
      await expect(example.getByRole('status')).toContainText('予算を1,200万円超えます')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      expect(calls).toEqual([])
    })
  }
})
