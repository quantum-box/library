import { expect, test } from './test-fixtures'
import { api, id, openSchedule } from './repository-view-helpers'

test('scrolls extra timeline fields independently and resizes the name by touch', async ({ page }, testInfo) => {
  await openSchedule(page)
  const track = page.getByTestId('timeline-scroller')
  const row = page.getByTestId(`timeline-row-${id}`)
  const grip = page.getByRole('separator', { name: 'Resize Name' })
  const name = row.getByRole('button', { name: 'Prepare release notes', exact: true })
  const bar = page.getByTestId(`timeline-bar-${id}`)
  const touch = await page.context().newCDPSession(page)
  const handle = (await grip.boundingBox())!
  const y = handle.y + handle.height / 2
  const x = handle.x + handle.width / 2
  const move = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
    touch.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] })
  await move('touchStart', x)
  await move('touchMove', x - 24)
  await move('touchEnd')
  await expect(grip).toHaveAttribute('aria-valuenow', '120')
  await page.getByTestId('library-table-columns-menu').click()
  await page.getByTestId('library-table-column-toggle-prop-status').click()
  await page.getByTestId('library-table-column-toggle-prop-priority').click()
  await page.keyboard.press('Escape')
  const pinned = (await name.boundingBox())!
  const dateArea = (await page.getByTestId('timeline-add').boundingBox())!
  expect(dateArea.width).toBeLessThanOrEqual(page.viewportSize()!.width * 0.68)
  const scrollLeft = await track.evaluate((el) => el.scrollLeft)
  const previous = page.getByRole('button', { name: 'Properties · Previous' })
  const next = page.getByRole('button', { name: 'Properties · Next' })
  await expect(previous).toBeEnabled()
  await expect(row.getByText('High')).toBeInViewport()
  await expect(page.getByRole('separator', { name: 'Resize Priority' })).toBeInViewport()
  await previous.tap()
  await expect(previous).toBeDisabled()
  await expect(row.getByText('Todo')).toBeInViewport()
  await expect(page.getByRole('separator', { name: 'Resize Status' })).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath('timeline-columns-mobile.jpg'), animations: 'disabled',
    clip: { x: 0, y: 130, width: page.viewportSize()!.width, height: 420 }, scale: 'css' })
  await next.tap()
  await expect(next).toBeDisabled()
  await expect(row.getByText('High')).toBeInViewport()
  expect((await name.boundingBox())!.x).toBe(pinned.x)
  expect(await track.evaluate((el) => el.scrollLeft)).toBe(scrollLeft)
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
  await expect(page.getByTestId('timeline-scale-day')).toHaveAttribute('aria-pressed', 'true')

  // The undated row needs the same left columns and room for the date picker.
  await page.setViewportSize({ width: 320, height: 730 })
  await expect(grip).toHaveAttribute('aria-valuenow', '120')
  await grip.press('ArrowLeft')
  await expect(grip).toHaveAttribute('aria-valuenow', '112')
  await previous.tap()
  await expect(row.getByText('Todo')).toBeInViewport()
  const undated = track.getByText('In Progress', { exact: true })
  await expect(undated).toBeInViewport()
  expect((await undated.boundingBox())!.x).toBeCloseTo((await row.getByText('Todo').boundingBox())!.x, 0)
  const assign = page.getByTestId('timeline-edit-seed-data-202')
  await expect(assign).toBeInViewport({ ratio: 1 })
  await assign.tap()
  await expect(page.getByRole('dialog').getByLabel('Start date')).toBeEditable()
})

test('pinches on a bar and the add row without moving or creating a schedule', async ({ page }) => {
  await openSchedule(page)
  const bar = page.getByTestId(`timeline-bar-${id}`)
  await expect(bar).toBeInViewport()
  const rect = (await bar.boundingBox())!
  const add = (await page.getByTestId('timeline-add-track').boundingBox())!
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.url() === api && /LibraryClient(?:Update|Add)Data\b/.test(request.postDataJSON()?.query)) {
      writes.push(request.url())
    }
  })

  const touch = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number, ...xs: number[]) =>
    touch.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map((x, id) => ({ id, x, y })) })
  const x = rect.x + 144
  const y = rect.y + rect.height / 2
  // The first finger has already moved far enough to preview a one-day edit.
  await send('touchStart', y, x - 96)
  await send('touchMove', y, x - 56)
  await send('touchStart', y, x - 56, x + 56)
  await send('touchMove', y, x - 38, x + 38)
  await expect.poll(async () => (await bar.boundingBox())!.width).toBeCloseTo(rect.width * 38 / 56, 1)
  await expect(page.getByTestId('timeline-scale-day')).toHaveAttribute('aria-pressed', 'true')
  await send('touchMove', y, x - 21, x + 21)
  await expect.poll(async () => (await bar.boundingBox())!.width).toBeCloseTo(rect.width * 21 / 56, 1)
  await send('touchEnd', y)
  await expect(page.getByTestId('timeline-scale-week')).toHaveAttribute('aria-pressed', 'true')
  const week = (await bar.boundingBox())!
  expect(Math.abs(week.x + week.width * (x - rect.x) / rect.width - x)).toBeLessThan(1)
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)

  await send('touchStart', add.y + 20, x - 21, x + 21)
  await send('touchMove', add.y + 20, x - 56, x + 56)
  await send('touchEnd', add.y + 20)
  await expect(page.getByTestId('timeline-scale-day')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('data-editor-title')).toHaveCount(0)
  expect(Math.abs((await bar.boundingBox())!.x - rect.x)).toBeLessThan(2)
  expect(writes).toEqual([])

  // The next one-finger interaction must still be able to move the bar.
  await send('touchStart', y, x - 50)
  await send('touchMove', y, x + 14)
  await send('touchEnd', y)
  await expect(bar).toHaveAccessibleName(/Dec 11, 2026.*Dec 15, 2026/)
  await expect.poll(() => writes.length).toBe(1)
})

test('swipes the time axis with one finger without changing scale', async ({ page }) => {
  await openSchedule(page)
  const track = page.getByTestId('timeline-scroller')
  const left = () => track.evaluate((el) => el.scrollLeft)
  const before = await left()
  const rect = (await track.boundingBox())!
  const x = rect.x + rect.width - 35
  const y = rect.y + 18
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (const delta of [20, 42, 65, 90]) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - delta, y }] })
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect.poll(left).toBeGreaterThan(before + 30)
  await expect(page.getByTestId('timeline-scale-day')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('save-view')).toHaveCount(0)
})

test('follows a continuous timeline pinch across both tick changes and back', async ({ page }) => {
  await openSchedule(page)
  const bar = page.getByTestId(`timeline-bar-${id}`)
  await expect(bar).toBeInViewport()
  const rect = (await bar.boundingBox())!
  const axis = (await page.getByTestId('timeline-scroller').boundingBox())!
  const y = axis.y + 20
  const x = axis.x + axis.width - 115
  const touch = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', span?: number, center = x) =>
    touch.send('Input.dispatchTouchEvent', { type, touchPoints: span
      ? [{ id: 0, x: center - span, y }, { id: 1, x: center + span, y }] : [] })
  await send('touchStart', 100)
  // Only the right finger moves. The left one should stay over the same date.
  await send('touchMove', 75, x - 25)
  await expect.poll(async () => (await bar.boundingBox())!.width).toBeCloseTo(rect.width * 0.75, 1)
  const fixed = x - 100
  expect(Math.abs((await bar.boundingBox())!.x + (fixed - rect.x) * 0.75 - fixed)).toBeLessThan(1.1)
  for (const [span, scale] of [[80, 'day'], [45, 'week'], [20, 'week'], [10, 'month'], [30, 'week'], [100, 'day']] as const) {
    await send('touchMove', span)
    await expect.poll(async () => (await bar.boundingBox())!.width).toBeCloseTo(rect.width * span / 100, 1)
    await expect(page.getByTestId(`timeline-scale-${scale}`)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('save-view')).toHaveCount(0)
    const current = (await bar.boundingBox())!
    expect(Math.abs(current.x + (x - rect.x) * span / 100 - x)).toBeLessThan(1.1)
  }
  await send('touchEnd')
  await expect(page.getByTestId('save-view')).toHaveCount(0)
})
