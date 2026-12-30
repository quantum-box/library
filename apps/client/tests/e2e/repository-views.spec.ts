import { test, expect } from './test-fixtures'
import { e2eAuthState } from './auth-state'
import { addView, api, data, id, openSchedule } from './repository-view-helpers'

function deferredWrite() {
  let release!: () => void
  const respond = new Promise<void>((resolve) => { release = resolve })
  return { respond, release }
}

test('searches and edits properties in place, then moves straight to the next cell', async ({ page }) => {
  await page.goto(data)
  const row = page.getByTestId(`library-table-row-${id}`)
  const status = row.getByRole('button', { name: 'Edit Status' })
  await status.click()
  const search = page.getByRole('combobox', { name: 'Edit Status' })
  await expect(search).toBeFocused()
  await expect(page.getByRole('option', { name: 'Todo' })).toHaveAttribute('aria-checked', 'true')
  await search.fill('review')
  await search.press('Enter')
  await expect(status).toHaveText('In Review')
  await expect(status).toBeFocused()
  await status.click()
  await status.click()
  await expect(search).toHaveCount(0)
  await status.press('Enter')
  await row.getByRole('button', { name: 'Edit Priority' }).click()
  await expect(page.getByRole('combobox', { name: 'Edit Priority' })).toBeFocused()
  await row.getByRole('button', { name: 'Edit Assignee' }).click()
  const input = row.getByRole('textbox', { name: 'Edit Assignee' })
  await input.fill('In progress')
  await expect(input).toBeFocused()
  await input.press('Escape')
  await expect(row.getByRole('button', { name: 'Edit Assignee' })).toHaveText('Empty')
  await expect(row.getByRole('button', { name: 'Edit Assignee' })).toBeFocused()
  await expect(row).not.toHaveAttribute('aria-busy', 'true')
  await page.reload()
  await expect(status).toHaveText('In Review')
})

test('applies tags on outside click and selects a date without opening the record', async ({ page }) => {
  const add = async (propertyName: string, propertyType: string, meta?: object) => {
    const response = await page.request.post(api, { data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { orgUsername: 'quantum-box', repoUsername: 'photon-core', propertyName, propertyType, meta } },
    } })
    expect((await response.json()).data.addProperty.id).toBeTruthy()
  }
  await add('Labels', 'MULTI_SELECT', { multiSelect: [
    { identifier: 'web', label: 'Web' }, { identifier: 'design', label: 'Design' },
  ] })
  await add('Date', 'DATE')
  await page.goto(data)
  const row = page.getByTestId(`library-table-row-${id}`)
  const labels = row.getByRole('button', { name: 'Edit Labels' })
  const date = row.getByRole('button', { name: 'Edit Date' })
  await labels.click()
  await page.getByRole('option', { name: 'Web' }).click()
  await page.getByRole('option', { name: 'Design' }).click()
  await date.click()
  await expect(labels).toHaveText('Web+1')
  await page.getByRole('textbox', { name: 'Edit Date' }).fill('2027-01-02')
  await page.getByRole('button', { name: /January 6.*2027/ }).click()
  await expect(date).toContainText('Jan 6, 2027')
  await expect(row).not.toHaveAttribute('aria-busy', 'true')
  await page.reload()
  await expect(date).toContainText('Jan 6, 2027')
  await labels.click()
  for (const name of ['Web', 'Design']) {
    await expect(page.getByRole('option', { name })).toHaveAttribute('aria-checked', 'true')
  }
})

test('adds the first tag and renames it without losing staged selections', async ({ page }) => {
  const response = await page.request.post(api, { data: {
    query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
    variables: { input: { orgUsername: 'quantum-box', repoUsername: 'photon-core',
      propertyName: 'Labels', propertyType: 'MULTI_SELECT', meta: { multiSelect: [] } } },
  } })
  expect((await response.json()).data.addProperty.id).toBeTruthy()
  await page.goto(data)
  const row = page.getByTestId(`library-table-row-${id}`)
  const labels = row.getByRole('button', { name: 'Edit Labels' })
  await labels.click()
  await page.getByRole('option', { name: 'Add option' }).click()
  const label = page.getByRole('textbox', { name: 'Add option' })
  await label.fill('Web')
  await label.press('Enter')
  const search = page.getByRole('combobox', { name: 'Edit Labels' })
  await expect(search).toBeFocused()
  await expect(page.getByRole('option', { name: 'Web' })).toHaveAttribute('aria-checked', 'true')
  await search.fill('Design')
  await page.getByRole('option', { name: 'Add “Design”' }).click()
  await page.getByRole('button', { name: 'Edit Web' }).click()
  const rename = page.getByRole('textbox', { name: 'Rename' })
  await rename.fill(' design ')
  await expect(page.getByRole('alert')).toContainText('already exists')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await rename.fill('Platform')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(search).toBeFocused()
  await expect(labels).toHaveText('Empty')
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(labels).toHaveText('Platform+1')
  await expect(row).not.toHaveAttribute('aria-busy', 'true')
  await page.reload()
  await labels.click()
  for (const name of ['Platform', 'Design']) {
    await expect(page.getByRole('option', { name })).toHaveAttribute('aria-checked', 'true')
  }
})

test('keeps value editing available after an option change is denied', async ({ page }) => {
  await page.route('**/v1/graphql', async (route) => {
    if (!route.request().postDataJSON()?.query?.includes('LibraryClientUpdateRepositoryProperty')) return route.continue()
    return route.fulfill({ status: 403, json: { errors: [{ message: 'Forbidden' }] } })
  })
  await page.goto(data)
  const status = page.getByTestId(`library-table-row-${id}`).getByRole('button', { name: 'Edit Status' })
  await status.click()
  await page.getByRole('button', { name: 'Edit Todo' }).click()
  const rename = page.getByRole('textbox', { name: 'Rename' })
  await rename.fill('Queued')
  await rename.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('Permission required')
  await expect(status).toHaveText('Todo')
  await rename.press('Escape')
  await expect(page.getByRole('option', { name: 'Add option' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Edit Todo' })).toHaveCount(0)
  await page.getByRole('option', { name: 'Done' }).click()
  await expect(status).toHaveText('Done')
})

test('keeps the next cell focused when an option is still saving', async ({ page }) => {
  const { respond, release } = deferredWrite()
  await page.route('**/v1/graphql', async (route) => {
    if (route.request().postDataJSON()?.query?.includes('LibraryClientUpdateRepositoryProperty')) await respond
    return route.continue()
  })
  await page.goto(data)
  const row = page.getByTestId(`library-table-row-${id}`)
  const status = row.getByRole('button', { name: 'Edit Status' })
  const input = row.getByRole('textbox', { name: 'Edit Assignee' })
  try {
    await status.click()
    await page.getByRole('button', { name: 'Edit Todo' }).click()
    const rename = page.getByRole('textbox', { name: 'Rename' })
    await rename.fill('Planned')
    await rename.press('Enter')
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await row.getByRole('button', { name: 'Edit Assignee' }).click()
    await input.fill('Ren')
  } finally {
    release()
  }
  await expect(status).toHaveText('Planned')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Ren')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test.describe('Japanese inline editing', () => {
  test.use({ locale: 'ja-JP', viewport: { width: 1330, height: 720 } })

  test('keeps the option picker open during IME confirmation', async ({ page }, testInfo) => {
    await page.goto(data)
    await page.getByRole('button', { name: /library-e2e@local.test/ }).click()
    await page.getByRole('menuitem', { name: '外観' }).click()
    await page.getByRole('menuitemradio', { name: 'ダーク' }).click()
    const row = page.getByTestId(`library-table-row-${id}`)
    const status = row.getByRole('button', { name: 'Status を編集' })
    await status.click()
    const search = page.getByRole('combobox', { name: 'Status を編集' })
    await expect(search).toBeFocused()
    await expect(page.getByRole('option', { name: 'Todo' })).toHaveAttribute('aria-checked', 'true')
    await page.screenshot({ path: testInfo.outputPath('inline-options.png'), animations: 'disabled',
      clip: { x: 250, y: 88, width: 1060, height: 460 } })
    await search.fill('review')
    await search.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })
    await expect(search).toBeFocused()
    await search.press('Escape')
    await expect(status).toHaveText('Todo')
  })

  test('adds and renames a Japanese option across rows without changing the selected IDs', async ({ page }, testInfo) => {
    await page.goto(data)
    await page.getByRole('button', { name: /library-e2e@local.test/ }).click()
    await page.getByRole('menuitem', { name: '外観' }).click()
    await page.getByRole('menuitemradio', { name: 'ダーク' }).click()
    const row = page.getByTestId(`library-table-row-${id}`)
    const status = row.getByRole('button', { name: 'Status を編集' })
    const other = page.getByTestId('library-table-row-seed-data-202').getByRole('button', { name: 'Status を編集' })
    await status.click()
    const search = page.getByRole('combobox', { name: 'Status を編集' })
    await search.fill('確認待ち')
    await search.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })
    await expect(page.getByRole('option', { name: '「確認待ち」を追加' })).toBeVisible()
    await search.press('Enter')
    await expect(status).toHaveText('確認待ち')
    await expect(row).not.toHaveAttribute('aria-busy', 'true')
    await other.click()
    await expect(page.getByRole('option', { name: 'In Progress' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: '確認待ち を編集' }).click()
    const rename = page.getByRole('textbox', { name: '名前を変更' })
    await expect(rename).toBeFocused()
    await rename.fill('承認待ち')
    await rename.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })
    await expect(rename).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('inline-rename.png'), animations: 'disabled',
      clip: { x: 250, y: 88, width: 1060, height: 365 } })
    await rename.press('Enter')
    await expect(status).toHaveText('承認待ち')
    await expect(other).toHaveText('In Progress')
    await expect(search).toBeFocused()
    await search.fill('承認待ち')
    await expect(page.getByRole('option')).toHaveCount(1)
    await search.press('Escape')
    await page.reload()
    await expect(status).toHaveText('承認待ち')
    await expect(other).toHaveText('In Progress')
  })
})

test('creates date columns explicitly and assigns the first schedule without leaving the view', async ({ page }) => {
  await page.goto(data)
  await addView(page, 'timeline')
  await page.getByTestId('timeline-dates').click()
  const create = page.getByRole('button', { name: 'Create', exact: true })
  const key = page.getByTestId('timeline-field-key')
  const add = page.getByTestId('timeline-add-field')
  await add.click()
  await expect(key).toHaveValue('start_date')
  await key.fill('status')
  await expect(create).toBeDisabled()
  await key.fill('1bad')
  await expect(create).toBeDisabled()
  await key.fill('start_date')
  await create.click()
  await expect(page.getByTestId('timeline-start-property')).toHaveValue(/^property:/)
  await add.click()
  await expect(key).toHaveValue('end_date')
  await create.click()
  await expect(add).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('timeline-add-track')).toBeVisible()
  await expect(page.getByTestId('timeline-undated')).toContainText('2')
  await page.getByTestId('save-view').click()
  await page.getByTestId(`timeline-edit-${id}`).click()
  const editor = page.getByRole('dialog')
  await editor.getByLabel('Start date').fill('2027-01-02')
  await editor.getByLabel('End date').fill('2027-01-09')
  await editor.getByRole('button', { name: 'Save' }).click()
  const bar = page.getByTestId(`timeline-bar-${id}`)
  await expect(bar).toHaveAccessibleName(/Jan 2, 2027.*Jan 9, 2027/)
  await expect(page.getByTestId(`timeline-row-${id}`)).not.toHaveAttribute('aria-busy', 'true')
  await page.reload()
  await expect(bar).toHaveAccessibleName(/Jan 2, 2027.*Jan 9, 2027/)
})

test('sets a schedule, moves and resizes it by day, and restores it on reload', async ({ page }) => {
  await openSchedule(page)
  const bar = page.getByTestId(`timeline-bar-${id}`)
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
  const undated = page.getByTestId('timeline-undated')
  await expect(undated).toContainText('1')
  await expect(page.getByTestId('timeline-bar-seed-data-202')).toHaveCount(0)
  const drag = async (edge: 'start' | 'end' | 'center', dx: number) => {
    const rect = (await bar.boundingBox())!
    const x = rect.x + (edge === 'start' ? 4 : edge === 'end' ? rect.width - 4 : rect.width / 2)
    const y = rect.y + rect.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 5 })
    await page.mouse.up()
  }
  await drag('center', 128)
  await expect(bar).toHaveAccessibleName(/Dec 12, 2026.*Dec 16, 2026/)
  await drag('end', 64)
  await expect(bar).toHaveAccessibleName(/Dec 12, 2026.*Dec 17, 2026/)
  await drag('start', -64)
  await expect(bar).toHaveAccessibleName(/Dec 11, 2026.*Dec 17, 2026/)
  await bar.press('Alt+ArrowRight')
  await expect(bar).toHaveAccessibleName(/Dec 12, 2026.*Dec 18, 2026/)
  await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0)
  await page.getByTestId('timeline-scale-week').click()
  await page.getByTestId('timeline-scale-month').click()
  await page.getByTestId('timeline-scale-day').click()
  await expect(page.getByTestId('save-view')).toHaveCount(0)
  await page.reload()
  await expect(bar).toHaveAccessibleName(/Dec 12, 2026.*Dec 18, 2026/)
  await page.getByTestId('timeline-edit-seed-data-202').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Start date').fill('2026-12-14')
  await dialog.getByLabel('End date').fill('2026-12-13')
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await dialog.getByLabel('End date').fill('2026-12-15')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('timeline-bar-seed-data-202')).toHaveAccessibleName(/Dec 14, 2026.*Dec 15, 2026/)
  await expect(undated).toHaveCount(0)

  // Changing the date should also show where the record landed.
  await page.getByTestId('timeline-edit-seed-data-202').click()
  await dialog.getByLabel('Start date').fill('2029-02-12')
  await dialog.getByLabel('End date').fill('2029-02-14')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('timeline-bar-seed-data-202')).toBeInViewport()
  await expect(page.getByTestId('timeline-date-jump')).toContainText('February 2029')
  await page.getByTestId('timeline-edit-seed-data-202').click()
  await expect(dialog.getByLabel('Start date')).toBeEditable()
  await expect(dialog.getByLabel('End date')).toHaveValue('2029-02-14')
  await dialog.getByRole('button', { name: 'Clear dates' }).click()
  await expect(undated).toContainText('1')
  await page.getByTestId('timeline-date-jump').click()
  await dialog.getByLabel('Go to date').fill('2026-12-12')
  await dialog.getByRole('button', { name: 'Go to date' }).click()
  await expect(bar).toBeInViewport()
  await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0)
  await page.reload()
  await expect(undated).toContainText('1')
})

test('resizes timeline columns and saves their visibility and order without editing dates', async ({ page }, testInfo) => {
  const { start } = await openSchedule(page)
  const row = page.getByTestId(`timeline-row-${id}`)
  const bar = page.getByTestId(`timeline-bar-${id}`)
  const menu = page.getByTestId('library-table-columns-menu')
  const grip = (name: string) => page.getByRole('separator', { name: `Resize ${name}`, exact: true })
  const save = page.getByTestId('save-view')
  await expect(grip('Name')).toHaveAttribute('aria-valuenow', '252')
  await expect(grip('Status')).toHaveCount(0)
  await expect(grip('Updated')).toHaveCount(0)
  const drag = async (name: string, distance: number) => {
    const box = (await grip(name).boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + distance, y, { steps: 5 })
  }
  const scroller = page.getByTestId('timeline-scroller')
  const scrollLeft = await scroller.evaluate((el) => el.scrollLeft)
  const original = (await bar.boundingBox())!
  await drag('Name', 180)
  await expect(grip('Name')).toHaveAttribute('aria-valuenow', '432')
  expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(scrollLeft)
  const resized = (await bar.boundingBox())!
  expect(resized.x - original.x).toBeCloseTo(180)
  expect(resized.width).toBeCloseTo(original.width)
  await expect(save).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(grip('Name')).toHaveAttribute('aria-valuenow', '252')
  await expect(save).toHaveCount(0)
  await drag('Name', -48)
  await page.mouse.up()
  await menu.click()
  await page.getByTestId('library-table-column-toggle-prop-status').click()
  await page.getByTestId('library-table-column-toggle-prop-priority').click()
  await page.getByRole('button', { name: 'Move Priority up' }).click()
  await page.getByTestId(`library-table-column-toggle-${start}`).click()
  await page.getByTestId('library-table-toggle-updated').click()
  await page.keyboard.press('Escape')
  await expect(row).toContainText('HighTodo')
  await expect(row.getByText(/Dec 10, 2026/)).toBeVisible()
  await expect(page.getByTestId('timeline-scroller').getByText('Medium')).toBeVisible()
  await expect(grip('Updated')).toBeVisible()
  await drag('Priority', 20)
  await page.mouse.up()
  await expect(grip('Priority')).toHaveAttribute('aria-valuenow', '156')
  await expect(grip('Name')).toHaveAttribute('aria-valuenow', '204')
  await save.click()
  await expect(save).toHaveCount(0)
  await page.reload()
  await expect(grip('Name')).toHaveAttribute('aria-valuenow', '204')
  await expect(grip('Priority')).toHaveAttribute('aria-valuenow', '156')
  await expect(row).toContainText('HighTodo')
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
  await page.screenshot({ path: testInfo.outputPath('timeline-columns.jpg'), animations: 'disabled',
    clip: { x: 240, y: 80, width: 1040, height: 330 } })
  await grip('Priority').dblclick()
  await expect(grip('Priority')).toHaveAttribute('aria-valuenow', '136')
  await menu.click()
  await page.getByTestId('library-table-reset-layout').click()
  await expect(grip('Name')).toHaveAttribute('aria-valuenow', '252')
  await expect(grip('Status')).toHaveCount(0)
  await expect(grip('Updated')).toHaveCount(0)
  await page.getByTestId('discard-view-changes').click()
  await expect(grip('Priority')).toHaveAttribute('aria-valuenow', '156')
  await expect(grip('Name')).toHaveAttribute('aria-valuenow', '204')
})

test('zooms a scrolled timeline around the cursor and saves the chosen scale', async ({ page }) => {
  await openSchedule(page)
  await page.getByTestId('timeline-scale-month').click()
  const scroller = page.getByTestId('timeline-scroller')
  const add = page.getByTestId('timeline-add-track')
  const rect = (await scroller.boundingBox())!
  const x = Math.floor(rect.x + rect.width * 0.82)
  const y = (await add.boundingBox())!.y + 15
  // Pan beyond the extent of a week-scale axis before zooming in.
  const before = await scroller.evaluate((element) => element.scrollLeft)
  await page.mouse.move(x, y)
  await page.mouse.wheel(3000, 0)
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(before + 2500)
  const dateAtCursor = async () => {
    await page.mouse.click(x, y)
    const dialog = page.getByRole('dialog')
    const date = await dialog.getByLabel('Start date').inputValue()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    return date
  }
  const date = await dateAtCursor()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -60)
  await page.keyboard.up('Control')
  await expect(page.getByTestId('timeline-scale-week')).toHaveAttribute('aria-pressed', 'true')
  expect(await dateAtCursor()).toBe(date)
  await page.getByTestId('save-view').click()
  await expect(page.getByTestId('save-view')).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('timeline-scale-week')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId(`timeline-bar-${id}`)).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
})

test('adds a named schedule on the time axis, keeping its dates across reloads', async ({ page }) => {
  await openSchedule(page)
  const bar = page.getByTestId(`timeline-bar-${id}`)
  await expect(bar).toBeInViewport()
  const rect = (await bar.boundingBox())!
  const track = (await page.getByTestId('timeline-add-track').boundingBox())!
  const y = track.y + track.height / 2
  await page.mouse.click(rect.x + 96, y)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Start date')).toHaveValue('2026-12-11')
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.mouse.move(rect.x + 224, y)
  await page.mouse.down()
  await page.mouse.move(rect.x + 96, y, { steps: 5 })
  await page.mouse.up()
  await expect(dialog.getByLabel('Start date')).toHaveValue('2026-12-11')
  await expect(dialog.getByLabel('End date')).toHaveValue('2026-12-13')
  await dialog.getByLabel('Name').fill('Release rehearsal')
  await dialog.getByRole('button', { name: 'Create' }).click()
  const rehearsal = page.getByRole('button', { name: /Release rehearsal.*Dec 11, 2026.*Dec 13, 2026/ })
  await expect(rehearsal).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(rehearsal).toHaveCount(1)
})

test('keeps the next schedule editable when the previous creation finishes', async ({ page }) => {
  await openSchedule(page)
  const { release, respond } = deferredWrite()
  let writes = 0
  await page.route('**/v1/graphql', async (route) => {
    if (route.request().postDataJSON().query?.includes('LibraryClientAddData')) {
      writes++
      await respond
    }
    await route.continue()
  })
  const add = page.getByTestId('timeline-add')
  const dialog = page.getByRole('dialog')
  const name = dialog.getByLabel('Name')
  const create = dialog.getByRole('button', { name: 'Create' })
  try {
    await add.click()
    await name.fill('First schedule')
    await create.click()
    await expect.poll(() => writes).toBe(1)
    await page.keyboard.press('Escape')
    await add.click()
    await expect(name).toHaveValue('')
    await name.fill('Second schedule')
    await expect(create).toBeDisabled()
  } finally {
    release()
  }
  await expect(create).toBeEnabled()
  await expect(name).toHaveValue('Second schedule')
  await expect(name).toBeFocused()
  await create.click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: 'First schedule', exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Second schedule', exact: true })).toHaveCount(1)
  expect(writes).toBe(2)
})

test('retains an optimistic board move across tabs and retries only its changed field', async ({ page }) => {
  const { release, respond } = deferredWrite()
  const writes: unknown[] = []
  await page.route('**/v1/graphql', async (route) => {
    const body = route.request().postDataJSON()
    if (!body.query?.includes('LibraryClientUpdateData')) return route.continue()
    writes.push(body.variables.input.propertyData)
    if (writes.length !== 1) return route.continue()
    await respond
    return route.fulfill({ json: { data: null, errors: [{ message: 'Test write rejected' }] } })
  })
  await page.goto(data)
  await addView(page, 'board')
  const todo = page.getByTestId('board-group-status-todo')
  const progress = page.getByTestId('board-group-status-in_progress')
  const card = page.getByTestId(`board-card-${id}`)
  await expect(todo.getByTestId(`board-card-${id}`)).toBeVisible()
  await card.getByRole('button', { name: 'Edit Prepare release notes' }).click()
  await page.getByRole('menuitem', { name: 'In Progress' }).click()
  await expect(progress.getByTestId(`board-card-${id}`)).toBeVisible()
  await expect(card).toHaveAttribute('aria-busy', 'true')
  await page.getByTestId('view-table').click()
  const cell = page.getByTestId(`library-table-row-${id}`).getByTestId('library-editable-cell-prop-status')
  await expect(cell).toHaveText('In Progress')
  release()
  const error = page.getByTestId(`unsaved-row-${id}`)
  await expect(error).toBeVisible()
  await expect(cell).toHaveText('In Progress')
  await error.getByRole('button', { name: 'Retry' }).click()
  await expect(error).toHaveCount(0)
  await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0)
  const patch = [{ propertyId: 'prop-status', value: { select: 'status-in_progress' } }]
  expect(writes).toEqual([patch, patch])
  await page.reload()
  await expect(cell).toHaveText('In Progress')
})

test('keeps a pending page rename on return to the table, including a rejected save', async ({ page }) => {
  const { release, respond } = deferredWrite()
  const writes: unknown[] = []
  await page.route('**/v1/graphql', async (route) => {
    const body = route.request().postDataJSON()
    if (!body.query?.includes('LibraryClientUpdateData')) return route.continue()
    writes.push([body.variables.input.dataName, body.variables.input.propertyData])
    if (writes.length !== 1) return route.continue()
    await respond
    return route.fulfill({ json: { data: null, errors: [{ message: 'Rejected page rename' }] } })
  })
  await page.goto(data)
  const title = 'Final release notes'
  await page.getByTestId(`library-table-open-${id}`).click()
  await page.getByTestId('data-editor-title').click()
  const input = page.getByTestId('data-editor-title-input')
  await input.fill(title)
  await input.press('Enter')
  await page.getByTestId('data-editor-back').click()
  const row = page.getByTestId(`library-table-row-${id}`)
  await expect(row).toContainText(title)
  release()
  const error = page.getByTestId(`unsaved-row-${id}`)
  await expect(error).toBeVisible()
  await expect(row).toContainText(title)
  await error.getByRole('button', { name: 'Retry' }).click()
  await expect(error).toHaveCount(0)
  await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0)
  expect(writes).toEqual([[title, []], [title, []]])
  await page.reload()
  await expect(row).toContainText(title)
})

test('discards only the rejected rename after closing a page with two edits pending', async ({ page }) => {
  const { release, respond } = deferredWrite()
  const names: string[] = []
  await page.route('**/v1/graphql', async (route) => {
    const body = route.request().postDataJSON()
    if (!body.query?.includes('LibraryClientUpdateData')) return route.continue()
    names.push(body.variables.input.dataName)
    if (names.length === 1) {
      await respond
      return route.continue()
    }
    return route.fulfill({ json: { data: null, errors: [{ message: 'Second rename refused' }] } })
  })
  await page.setViewportSize({ width: 1440, height: 840 })
  await page.goto(data)
  await page.getByTestId(`library-table-side-${id}`).click()
  const side = page.getByTestId('repository-side-page')
  const row = page.getByTestId(`library-table-row-${id}`)
  const title = side.getByTestId('data-editor-title')
  const input = side.getByTestId('data-editor-title-input')
  const first = 'First accepted title'
  const second = 'Second title awaiting review'
  try {
    for (const name of [first, second]) {
      await expect(title).toHaveAttribute('tabindex', '0')
      await title.press('Enter')
      await input.fill(name)
      await input.press('Enter')
      await expect(row).toContainText(name)
    }
    await side.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(side).toHaveCount(0)
    await expect.poll(() => names).toEqual([first])
  } finally {
    release()
  }
  const badge = page.getByTestId(`unsaved-row-${id}`)
  await expect(badge).toBeVisible()
  await expect(row).toContainText(second)
  await badge.getByRole('button', { name: 'Discard' }).click()
  await expect(row).toContainText(first)
  await expect(badge).toHaveCount(0)
  expect(names).toEqual([first, second])
  await page.reload()
  await expect(row).toContainText(first)
})

test('keeps typing in a second cell when the previous save completes', async ({ page }) => {
  const { release, respond } = deferredWrite()
  await page.route('**/v1/graphql', async (route) => {
    const body = route.request().postDataJSON()
    if (body.query?.includes('LibraryClientUpdateData')) await respond
    return route.continue()
  })
  await page.goto(data)
  const first = page.getByTestId(`library-table-row-${id}`)
  await page.getByTestId(`library-table-rename-${id}`).click()
  await first.getByRole('textbox').fill('First confirmed title')
  await first.getByRole('textbox').press('Enter')
  await expect(first).toHaveAttribute('aria-busy', 'true')
  const second = page.getByTestId('library-table-row-seed-data-202')
  await page.getByTestId('library-table-rename-seed-data-202').click()
  const input = second.getByRole('textbox')
  await input.fill('Still composing')
  release()
  await expect(first).not.toHaveAttribute('aria-busy', 'true')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Still composing')
  await input.press('Escape')
  await expect(second).toContainText('Review content schema')
  await expect(first).toContainText('First confirmed title')
})

test('edits consecutive pages beside the filtered table and expands the selected page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 840 })
  await page.goto(data)
  const search = page.getByTestId('library-table-global-filter')
  await search.fill('re')
  const open = page.getByTestId(`library-table-side-${id}`)
  await open.click()
  const side = page.getByTestId('repository-side-page')
  const title = side.getByTestId('data-editor-title')
  await expect(title).toHaveText('Prepare release notes')
  await expect(page.getByTestId(`library-table-row-${id}`)).toHaveAttribute('aria-current', 'true')
  await title.press('Enter')
  const input = side.getByTestId('data-editor-title-input')
  await input.fill('Abandoned name')
  await input.press('Escape')
  await expect(title).toBeFocused()
  await expect(title).toHaveText('Prepare release notes')
  await title.press('Enter')
  await input.fill('Revised release notes')
  await input.press('Enter')
  await expect(page.getByTestId(`library-table-row-${id}`)).toContainText('Revised release notes')
  await side.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(title).toHaveText('Review content schema')
  await side.getByRole('button', { name: 'Previous', exact: true }).click()
  await expect(title).toHaveText('Revised release notes')
  await side.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(side).toHaveCount(0)
  await expect(open).toBeFocused()
  await expect(search).toHaveValue('re')
  await open.click()
  await side.getByRole('button', { name: 'Open as full page' }).click()
  await expect(page).toHaveURL(`${data}/${id}`)
  await page.getByTestId('data-editor-back').click()
  await expect(search).toHaveValue('re')
  await page.setViewportSize({ width: 960, height: 820 })
  await expect(open).toBeHidden()
})

test('keeps search local, returns to the same view, and lets a temporary board be discarded', async ({ page }) => {
  await page.goto(`${data}?view=board`)
  await expect(page.getByTestId('repository-board')).toBeVisible()
  await page.getByTestId('discard-view-changes').click()
  await expect(page.getByTestId('view-kanban')).toHaveCount(0)
  await addView(page, 'list')
  const search = page.getByTestId('library-table-global-filter')
  await search.fill('Prepare release')
  const contents = page.getByTestId('repository-contents')
  await expect(contents).not.toContainText('Review content schema')
  await expect(page.getByTestId('save-view')).toHaveCount(0)
  await contents.getByRole('button', { name: /^Prepare release notes/ }).click()
  await expect(page.getByTestId('data-page-toggle-properties')).toHaveAttribute('aria-expanded', 'false')
  await page.getByTestId('data-page-toggle-properties').click()
  await expect(page.getByTestId('library-editable-cell-prop-priority')).toBeVisible()
  await page.getByTestId('data-editor-back').click()
  await expect(contents).toBeVisible()
  await expect(search).toHaveValue('Prepare release')
  await page.getByTestId('view-table').click()
  await expect(search).toHaveValue('')
  await page.getByTestId('view-list').click()
  await expect(search).toHaveValue('Prepare release')
  await search.press('Escape')
  await expect(contents).toContainText('Review content schema')
  await expect(page.getByTestId('save-view')).toHaveCount(0)
})

test('lets a pointer move a card and persists the chosen board grouping', async ({ page }) => {
  await page.goto(data)
  await addView(page, 'board')
  const todo = page.getByTestId('board-group-status-todo')
  const progress = page.getByTestId('board-group-status-in_progress')
  const card = `board-card-${id}`
  await expect(todo.getByTestId(card)).toBeVisible()
  const from = (await todo.getByTestId(card).boundingBox())!
  const to = (await progress.boundingBox())!
  await page.mouse.move(from.x + 40, from.y + 40)
  await page.mouse.down()
  await page.mouse.move(to.x + 85, to.y + 150, { steps: 12 })
  await page.mouse.up()
  await expect(progress.getByTestId(card)).toBeVisible()
  await expect(progress.getByTestId(card)).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByTestId('repository-board')).toBeVisible()
  await page.getByTestId('board-settings').click()
  await page.getByRole('combobox', { name: 'Group by' }).selectOption('prop-priority')
  await page.getByRole('button', { name: 'Compact cards' }).click()
  await page.keyboard.press('Escape')
  await page.getByTestId('save-view').click()
  await expect(page.getByTestId('board-group-priority-high').getByTestId(card)).toBeVisible()
  await page.reload()
  await page.getByTestId('board-settings').click()
  await expect(page.getByRole('combobox', { name: 'Group by' })).toHaveValue('prop-priority')
  await expect(page.getByRole('button', { name: 'Compact cards' })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await page.getByTestId('view-table').click()
  await expect(page.getByTestId(`library-table-row-${id}`)).toContainText('In Progress')
})

test('shows the chosen properties on board cards and keeps them after a reload', async ({ page }) => {
  await page.goto(data)
  await addView(page, 'board')
  const card = page.getByTestId(`board-card-${id}`)
  const priority = card.getByTestId('board-card-property-prop-priority')
  await expect(card).toBeVisible()
  const before = await card.innerText()
  await expect(card.getByTestId(/^board-card-property-/)).toHaveCount(0)
  await expect(page.getByTestId('board-group-status-todo').getByRole('button', { name: 'New data' })).toHaveCount(1)

  // Setting a sort is not a choice of properties.
  await page.getByTestId('repository-filter').click()
  await page.getByRole('combobox', { name: 'Sort', exact: true }).click()
  await page.getByRole('option', { name: 'Priority' }).click()
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(card).toBeVisible()
  expect(await card.innerText()).toBe(before)

  await page.getByTestId('library-table-columns-menu').click()
  await page.getByTestId('library-table-column-toggle-prop-priority').click()
  await page.keyboard.press('Escape')
  await expect(priority).toContainText('High')
  await page.reload()
  await expect(priority).toContainText('High')

  await page.getByTestId('library-table-columns-menu').click()
  await page.getByTestId('library-table-reset-layout').click()
  await expect(priority).toHaveCount(0)
  expect(await card.innerText()).toBe(before)
})

test('keeps sorting by a property after it is hidden from the table', async ({ page }) => {
  await page.goto(data)
  const rows = page.getByTestId(/^library-table-row-/)
  await page.getByTestId('library-table-sort-prop-status').click()
  await expect(rows).toContainText(['Prepare release notes', 'Review content schema'])
  await page.getByTestId('library-table-columns-menu').click()
  await page.getByTestId('library-table-column-toggle-prop-status').click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('library-table-sort-prop-status')).toHaveCount(0)
  await page.reload()
  await expect(rows).toContainText(['Prepare release notes', 'Review content schema'])
  await expect(page.getByTestId('library-table-sort-prop-status')).toHaveCount(0)
  await page.getByTestId('repository-filter').click()
  await expect(page.getByRole('combobox', { name: 'Sort', exact: true })).toHaveText('Status')
  await page.getByRole('button', { name: 'Sort descending' }).click()
  await page.keyboard.press('Escape')
  await expect(rows).toContainText(['Review content schema', 'Prepare release notes'])
})

test('retains the named row on failure, validates IME and saves it in place', async ({ page }) => {
  let attempts = 0
  await page.route('**/v1/graphql', async (route) => {
    const body = route.request().postDataJSON()
    if (body.query?.includes('LibraryClientAddData') && ++attempts === 1) {
      return route.fulfill({ json: { data: null, errors: [{ message: 'Creation refused' }] } })
    }
    return route.continue()
  })
  await page.goto(data)
  await page.getByTestId('quick-add-row').click()
  const name = page.getByTestId('quick-row-name')
  await name.fill('資料を更新')
  await name.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })
  await expect(name).toHaveValue('資料を更新')
  await name.press('Enter')
  await expect(page.getByText('Creation refused')).toBeVisible()
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('資料を更新')
  await name.press('Enter')
  await expect(name).toHaveCount(0)
  expect(attempts).toEqual(2)
  await expect(page.getByText('資料を更新', { exact: true })).toHaveCount(1)
  await expect(page.getByTestId('quick-add-row')).toBeFocused()
  await page.reload()
  await expect(page.getByText('資料を更新', { exact: true })).toHaveCount(1)
})

test('persists a property filter in the chosen view and keeps other views unfiltered', async ({ page }) => {
  await page.goto(data)
  await addView(page, 'list')
  await page.getByTestId('repository-filter').click()
  const filter = page.getByRole('dialog')
  await filter.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Todo' }).click()
  await page.keyboard.press('Escape')
  await page.getByTestId('save-view').click()
  const list = page.getByTestId('repository-contents')
  await expect(list).toContainText('Prepare release notes')
  await expect(list).not.toContainText('Review content schema')
  await page.reload()
  await expect(list).toContainText('Prepare release notes')
  await expect(list).not.toContainText('Review content schema')
  await page.getByTestId('view-table').click()
  await expect(page.getByTestId('library-table-row-seed-data-202')).toBeVisible()
  await page.getByTestId('view-list').click()
  await page.getByTestId('repository-filter').click()
  await filter.getByRole('button', { name: 'Reset' }).click()
  await page.keyboard.press('Escape')
  await expect(list).toContainText('Review content schema')
  await page.getByTestId('discard-view-changes').click()
  await expect(list).not.toContainText('Review content schema')
})

test('retains a timeline link while a new browser waits for the same account’s views', async ({ page, browser }) => {
  await openSchedule(page)
  await expect(page.getByTestId('sync-presence-status')).toHaveText('Synced')
  const link = page.url()
  const other = await browser.newContext({ storageState: e2eAuthState })
  const reader = await other.newPage()
  const { respond, release } = deferredWrite()

  // Delay only the fixture room, long enough to use the offline fallback
  // without the local view state already available in the first browser.
  await reader.routeWebSocket((url) => url.port === '50063' && url.pathname === '/ws', async (socket) => {
    await respond
    socket.connectToServer()
  })
  try {
    await reader.goto(link)
    await expect(reader.getByTestId(`library-table-row-${id}`)).toBeVisible()
    await expect(reader).toHaveURL(link)
    release()
    await expect(reader.getByTestId(`timeline-bar-${id}`)).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
    await expect(reader).toHaveURL(link)
  } finally {
    release()
    await other.close()
  }
})

test('keeps a rejected schedule while switching tabs and restores its prior range on discard', async ({ page }) => {
  const { end } = await openSchedule(page)
  const bar = page.getByTestId(`timeline-bar-${id}`)
  const patches: unknown[] = []
  const { release, respond } = deferredWrite()
  await page.route('**/v1/graphql', async (route) => {
    const body = route.request().postDataJSON()
    if (!body.query?.includes('LibraryClientUpdateData')) return route.continue()
    patches.push(body.variables.input.propertyData)
    await respond
    return route.fulfill({ json: { data: null, errors: [{ message: 'Activity conflict' }] } })
  })
  await bar.press('Alt+Shift+ArrowRight')
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 15, 2026/)
  await page.getByTestId('view-table').click()
  release()
  const badge = page.getByTestId(`unsaved-row-${id}`)
  await expect(badge).toBeVisible()
  await page.getByTestId('view-timeline').click()
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 15, 2026/)
  await badge.getByRole('button', { name: 'Discard' }).click()
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
  await expect(badge).toHaveCount(0)
  expect(patches).toEqual([[{ propertyId: end, value: { date: '2026-12-15' } }]])
})

test('opens the latest title immediately while the write is in flight', async ({ page }) => {
  const { release, respond } = deferredWrite()
  let writes = 0
  await page.route('**/v1/graphql', async (route) => {
    if (route.request().postDataJSON().query?.includes('LibraryClientUpdateData')) {
      writes++
      await respond
    }
    return route.continue()
  })
  await page.goto(data)
  const first = page.getByTestId(`library-table-row-${id}`)
  await page.getByTestId(`library-table-rename-${id}`).click()
  await first.getByRole('textbox').fill('Title from the pending row')
  await first.getByRole('textbox').press('Enter')
  await expect(first).toHaveAttribute('aria-busy', 'true')
  await page.getByTestId(`library-table-open-${id}`).click()
  const title = page.getByTestId('data-editor-title')
  try {
    await expect(title).toHaveText('Title from the pending row')
    await expect(page.getByTestId('data-editor-share')).toBeDisabled()
    await expect(title).not.toHaveAttribute('tabindex', '0')
  } finally {
    release()
  }
  await expect(title).toHaveAttribute('tabindex', '0')
  await expect(title).toHaveText('Title from the pending row')
  await expect(page.getByTestId('data-editor-share')).toBeEnabled()
  await page.getByTestId('data-editor-back').click()
  await expect(first).toContainText('Title from the pending row')
  await expect(first).not.toHaveAttribute('aria-busy', 'true')
  expect(writes).toBe(1)
})

test('scrolls at the edge during a drag and cancels without saving on Escape', async ({ page }) => {
  await openSchedule(page)

  const bar = page.getByTestId(`timeline-bar-${id}`)
  await expect(bar).toBeInViewport()
  const scroller = page.getByTestId('timeline-scroller')
  const scrollLeft = () => scroller.evaluate((el) => el.scrollLeft)
  const initial = await scrollLeft()
  const rect = (await bar.boundingBox())!
  const track = (await scroller.boundingBox())!
  const edge = track.x + track.width - 3
  const writes: unknown[] = []
  page.on('request', (request) => {
    if (request.url() === api && request.postDataJSON()?.query?.includes('LibraryClientUpdateData')) {
      writes.push(request.postDataJSON().variables.input.propertyData)
    }
  })
  await page.mouse.move(rect.x + rect.width - 4, rect.y + 14)
  await page.mouse.down()
  await page.mouse.move(edge, rect.y + 14, { steps: 6 })
  await expect.poll(scrollLeft).toBeGreaterThan(initial + 90)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
  expect(writes).toHaveLength(0)

  await scroller.evaluate((el, value) => { el.scrollLeft = value }, initial)
  await expect.poll(scrollLeft).toBe(initial)
  const add = (await page.getByTestId('timeline-add-track').boundingBox())!
  await page.mouse.move(rect.x + 32, add.y + 20)
  await page.mouse.down()
  await page.mouse.move(edge, add.y + 20, { steps: 6 })
  await expect.poll(scrollLeft).toBeGreaterThan(initial + 128)
  await page.mouse.up()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Start date')).toHaveValue('2026-12-10')
  const last = await dialog.getByLabel('End date').inputValue()
  expect(Date.parse(last)).toBeGreaterThan(Date.parse('2026-12-10') + Math.floor((edge - rect.x) / 64) * 86400000)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(writes).toHaveLength(0)
})

test('can undo a schedule before the first response without sending a stale row', async ({ page }) => {
  const { end } = await openSchedule(page)

  const bar = page.getByTestId(`timeline-bar-${id}`)
  const writes: unknown[] = []
  const { release, respond } = deferredWrite()
  await page.route('**/v1/graphql', async (route) => {
    const body = route.request().postDataJSON()
    if (body.query?.includes('LibraryClientUpdateData')) {
      writes.push(body.variables.input.propertyData)
      await respond
    }
    await route.continue()
  })
  const undo = page.getByRole('button', { name: /Undo.*Prepare release notes/ })
  try {
    await bar.press('Alt+Shift+ArrowRight')
    await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 15, 2026/)
    await expect(undo).toBeVisible()
    await bar.press('ControlOrMeta+z')
    await expect(undo).toHaveCount(0)
    await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
    await expect.poll(() => writes.length).toBe(1)
  } finally {
    release()
  }
  await expect(page.getByTestId(`timeline-row-${id}`)).not.toHaveAttribute('aria-busy', 'true')
  expect(writes).toEqual([
    [{ propertyId: end, value: { date: '2026-12-15' } }],
    [{ propertyId: end, value: { date: '2026-12-14' } }],
  ])
  await page.reload()
  await expect(bar).toHaveAccessibleName(/Dec 10, 2026.*Dec 14, 2026/)
})

test('leaves text undo alone and restores the last card move on request', async ({ page }) => {
  await page.goto(data)
  await addView(page, 'board')
  const todo = page.getByTestId('board-group-status-todo')
  const card = page.getByTestId(`board-card-${id}`)
  const undo = page.getByRole('button', { name: /Undo.*Prepare release notes/ })
  await card.getByRole('button', { name: 'Edit Prepare release notes' }).click()
  await page.getByRole('menuitem', { name: 'In Progress' }).click()
  await expect(undo).toBeVisible()
  await expect(card).toHaveAttribute('aria-busy', 'false')
  const search = page.getByTestId('library-table-global-filter')
  await search.pressSequentially('re')
  await search.press('ControlOrMeta+z')
  await expect(undo).toBeVisible()
  await search.clear()
  await undo.click()
  await expect(todo.getByTestId(`board-card-${id}`)).toBeVisible()
  await expect(undo).toHaveCount(0)
  await expect(card).toHaveAttribute('aria-busy', 'false')
  await page.reload()
  await expect(todo.getByTestId(`board-card-${id}`)).toBeVisible()
})

test('keeps a typed row per view and never navigates back on a late create', async ({ page }) => {
  const { release, respond } = deferredWrite()
  let writes = 0
  await page.route('**/v1/graphql', async (route) => {
    if (route.request().postDataJSON().query?.includes('LibraryClientAddData')) {
      writes++
      await respond
    }
    await route.continue()
  })
  await page.goto(data)
  await addView(page, 'board')
  await page.getByTestId('view-table').click()
  await page.getByTestId('quick-add-row').click()
  const title = page.getByTestId('quick-row-name')
  await expect(title).toBeFocused()
  await title.fill('まだ入力中')
  await page.getByTestId('view-kanban').click()
  await page.getByTestId('view-table').click()
  await expect(title).toHaveValue('まだ入力中')
  await title.press('Escape')
  expect(writes).toBe(0)
  try {
    await page.getByTestId('library-table-add-row').click()
    await expect.poll(() => writes).toBe(1)
    await page.getByTestId('view-kanban').click()
    await expect(page.getByTestId('repository-board')).toContainText('Untitled')
  } finally {
    release()
  }
  await expect(page.getByTestId('library-table-add-row')).toBeEnabled()
  await expect(page.getByTestId('view-kanban')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('data-editor-page')).toHaveCount(0)
  await expect(page.getByText('Untitled', { exact: true })).toHaveCount(1)
  expect(writes).toBe(1)
})
