import { expect, test } from './test-fixtures'

test('reorders repositories with a long press in the mobile drawer', async ({ page }) => {
  await page.goto('/home')
  await page.getByTestId('open-mobile-nav').click()
  const drawer = page.getByTestId('mobile-nav')
  const rows = drawer.locator('[data-repository-row]')
  await expect(rows).toHaveCount(2)
  const source = await drawer.getByTestId('database-quantum-box/people-mobile').boundingBox()
  const target = await drawer.getByTestId('database-quantum-box/photon-core-mobile').boundingBox()
  if (!source || !target) throw new Error('Expected two visible repositories')

  const touch = await page.context().newCDPSession(page)
  const x = source.x + 40
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: source.y + 20 }] })
  await expect(page.getByText('Picked up quantum-box/people.')).toBeAttached()
  for (const y of [source.y + 10, target.y + 15, target.y + 5]) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
  }
  await expect(drawer.locator('[data-drop-position]')).toHaveAttribute('data-drop-position', 'before')
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(rows.first()).toHaveAttribute('data-repository-row', 'quantum-box/people')
  await expect(drawer).toBeVisible()
  await expect(page).toHaveURL('/home')
})
