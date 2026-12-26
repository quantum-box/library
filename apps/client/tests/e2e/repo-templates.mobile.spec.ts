import { expect, test } from './test-fixtures'

test('uses a template on a phone without sideways scrolling', async ({ page }) => {
  await page.goto('/home')
  await page.getByRole('button', { name: 'Open navigation' }).tap()
  await page.getByTestId('view-templates-mobile').tap()
  await page.getByTestId('repo-template-issue-management-en').tap()
  const main = page.getByTestId('repo-template-page')
  await expect(main).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  await page.getByRole('button', { name: 'Use this template' }).tap()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeInViewport({ ratio: 0.99 })
  await expect.poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0)
  await dialog.getByRole('button', { name: 'Create from template' }).tap()
  await expect(page).toHaveURL(/\/quantum-box\/issues$/)
})
