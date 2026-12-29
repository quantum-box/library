import { expect, test } from './test-fixtures'
import { api, id, openSchedule } from './repository-view-helpers'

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
