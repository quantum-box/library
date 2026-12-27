import { expect, test } from './test-fixtures'

test('reorders repositories by dragging or from the menu and remembers the order', async ({ page }, testInfo) => {
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  const rows = sidebar.locator('[data-repository-row]')
  const core = sidebar.getByTestId('database-quantum-box/photon-core')
  const people = sidebar.getByTestId('database-quantum-box/people')
  await expect(rows).toHaveCount(2)
  const names = () => rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-repository-row')))
  const coreFirst = ['quantum-box/photon-core', 'quantum-box/people']
  const peopleFirst = [...coreFirst].reverse()
  expect(await names()).toEqual(coreFirst)

  // An open tree belongs to its repository's row, and its pages keep their own drag.
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  await expect(sidebar.getByRole('link', { name: 'Prepare release notes' })).toBeVisible()

  const source = await people.boundingBox()
  const target = await core.boundingBox()
  if (!source || !target) throw new Error('Expected two visible repositories')
  await page.mouse.move(source.x + 30, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + 30, target.y + 4, { steps: 10 })
  await expect(sidebar.locator('[data-drop-position]')).toHaveAttribute('data-drop-position', 'before')
  await page.screenshot({ path: testInfo.outputPath('dragging.png') })
  await page.mouse.up()
  await expect.poll(names).toEqual(peopleFirst)
  await expect(sidebar.getByText('Reordered quantum-box/people.')).toBeAttached()
  await expect(page).toHaveURL('/home')

  await page.reload()
  await expect(rows).toHaveCount(2)
  expect(await names()).toEqual(peopleFirst)

  await people.hover()
  await sidebar.getByTestId('database-actions-quantum-box/people').click()
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toBeDisabled()
  await page.getByRole('menuitem', { name: 'Move down' }).click()
  await expect.poll(names).toEqual(coreFirst)

  await people.click()
  await expect(page).toHaveURL(/\/quantum-box\/people/)
})
