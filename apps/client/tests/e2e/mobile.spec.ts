import { expect, test } from './test-fixtures'

test.describe('Library mobile shell', () => {
  test('long-presses to reorder sidebar pages without following the link, then taps to open', async ({ page }) => {
    await page.goto('/home')
    await page.getByTestId('open-mobile-nav').tap()
    const drawer = page.getByTestId('mobile-nav')
    await drawer.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).tap()
    const first = drawer.getByRole('link', { name: 'Prepare release notes' })
    const second = drawer.getByRole('link', { name: 'Review content schema' })
    const from = await second.boundingBox()
    const to = await first.boundingBox()
    if (!from || !to) throw new Error('Expected two visible pages')
    const start = { identifier: 1, clientX: from.x + 20, clientY: from.y + from.height / 2 }
    const end = { identifier: 1, clientX: to.x + 20, clientY: to.y + 3 }
    await second.dispatchEvent('touchstart', { touches: [start], changedTouches: [start] })
    await expect(drawer.getByText('Picked up Review content schema.')).toBeAttached()
    await second.dispatchEvent('touchmove', { touches: [end], changedTouches: [end] })
    await expect(drawer.locator('[data-drop-position="before"]')).toHaveCount(1)
    await expect(drawer.getByText('Drop to place before Prepare release notes.')).toBeAttached()
    await second.dispatchEvent('touchend', { touches: [], changedTouches: [end] })
    await expect(drawer.getByText('Reordered Review content schema.')).toBeAttached()
    await expect(drawer.getByRole('list').getByRole('link')).toHaveText(['Review content schema', 'Prepare release notes'])
    await expect(page).toHaveURL('/home')
    await second.tap()
    await expect(drawer).toHaveCount(0)
    await expect(page).toHaveURL('/quantum-box/photon-core/data/seed-data-202')
  })

  test('opens a narrow timeline bar by tapping its label and keeps the chosen zoom', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data?view=timeline')
    const bar = page.getByTestId('timeline-bar-seed-data-201')
    const row = page.getByTestId('timeline-row-seed-data-201')
    const month = page.getByTestId('timeline-scale-month')
    await expect(bar).toHaveAccessibleName(/Prepare release notes.*Jul 15, 2026.*Jul 16, 2026/)
    await month.tap()
    await expect(month).toHaveAttribute('aria-pressed', 'true')
    await page.getByTestId('save-view').tap()
    await expect(bar).toBeInViewport()
    // Two days at month scale make a ten-pixel bar. The external text is
    // part of the button, giving touch users a larger target.
    await bar.getByText('Prepare release notes').tap()
    await expect(page.getByTestId('data-editor-title')).toHaveText('Prepare release notes')
    await page.getByTestId('data-editor-back').tap()
    await expect(month).toHaveAttribute('aria-pressed', 'true')
    await expect(bar).toBeInViewport()

    const jump = page.getByTestId('timeline-date-jump')
    await jump.tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Go to date').fill('2035-01-03')
    await dialog.getByRole('button', { name: 'Go to date' }).tap()
    await expect(jump).toContainText('January 2035')
    await expect(row.getByRole('button', { name: 'Prepare release notes', exact: true })).toBeInViewport()
    await row.getByRole('button', { name: 'Show on timeline' }).tap()
    await expect(bar).toBeInViewport()
    await expect(jump).toContainText('July 2026')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0)
  })

  test('supports core workspace flows on a phone viewport', async ({ page }) => {
    const title = `Mobile smoke data ${Date.now()}`

    await page.goto('/home')

    await expect(page.getByTestId('sync-presence-status-mobile')).toBeVisible()
    await expect(page.getByTestId('side-nav')).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible()

    // The workspace nav lives behind the app bar's drawer on a phone.
    await expect(page.getByTestId('mobile-nav')).toHaveCount(0)
    await page.getByTestId('open-mobile-nav').click()
    await expect(page.getByTestId('mobile-nav')).toBeVisible()
    await expect(page.getByTestId('mobile-nav').getByText(/Ask Library|Sync status|Library User Guide|MCP Setup Guide/)).toHaveCount(0)
    await expect(
      page.getByTestId('mobile-nav').getByText('photon-core', { exact: true })
    ).toBeVisible()
    await page.getByTestId('close-mobile-nav').click()
    await expect(page.getByTestId('mobile-nav')).toHaveCount(0)

    await page.getByRole('button', { name: 'New data', exact: true }).click()
    await page.getByTestId('create-record-repository').selectOption('quantum-box/photon-core')
    await expect(page.getByTestId('create-record-repository')).toHaveValue('quantum-box/photon-core')
    await page.getByLabel(/Data name/i).fill(title)
    await page.getByTestId('create-record-submit').click()

    // Created data opens in its editor; the list is one step back.
    await expect(page.getByTestId('data-editor-title')).toHaveText(title)
    await page.getByRole('button', { name: 'Back to data' }).click()
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible()

    await page.getByTestId('library-table-global-filter').fill(title)
    await expect(page.getByTestId('library-table-card')).toHaveCount(1)
    await expect(page.getByTestId('library-table-card').getByText(title)).toBeVisible()

    await page.getByTestId('library-table-card').click()
    await expect(page.getByTestId('data-editor-title')).toHaveText(title)
    await page.getByRole('button', { name: 'Back to data' }).click()
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeVisible()

    await page.getByTestId('open-mobile-nav').click()
    await page.getByTestId('open-command-palette-mobile').click()
    await expect(page.getByRole('option', { name: /Sync status/ })).toBeVisible()
    await expect(page.getByRole('option', { name: /Ask Library/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.goto('/chat')
    await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()

    await page.getByTestId('open-mobile-nav').click()
    await page.getByTestId('open-command-palette-mobile').click()
    await page.getByRole('option', { name: /Sync status/ }).click()
    await expect(page).toHaveURL(/\/sync/)
    await expect(page.getByRole('heading', { name: 'Engine diagnostics' })).toBeVisible()
  })

  test('shows repository data as cards instead of a wide table', async ({ page }) => {
    await page.goto('/quantum-box/photon-core/data')

    const cards = page.getByTestId('library-table-card')
    await expect(cards.first()).toBeVisible()
    await expect(page.getByTestId('library-table-view').locator('table')).toHaveCount(0)

    // The shell never pans sideways: every overflow is owned by a pane.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
    expect(overflow).toBeLessThanOrEqual(0)

    await cards.first().click()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data\//)
  })

  /**
   * A data name is free text and nothing stops it being one 200-character
   * token -- a pasted URL, an exported identifier. Wrapping is what keeps that
   * inside the card instead of widening the pane and letting the phone pan.
   */
  test('keeps a long unbroken title inside the screen', async ({ page, request }) => {
    const title = `long-${'x'.repeat(180)}`

    // Renamed through the API rather than the UI: the point is what the list
    // does with a name it cannot break, not how the name got there.
    const renamed = await request.post('http://127.0.0.1:50063/v1/graphql', {
      data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: {
          input: {
            orgUsername: 'quantum-box',
            repoUsername: 'photon-core',
            dataId: 'seed-data-201',
            dataName: title,
          },
        },
      },
    })
    expect(renamed.ok(), await renamed.text()).toBe(true)

    await page.goto('/quantum-box/photon-core/data')
    const card = page.getByTestId('library-table-card').filter({ hasText: 'long-xxx' })
    await expect(card).toHaveCount(1)

    const pagePan = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
    const spill = (locator: ReturnType<typeof page.getByTestId>) =>
      locator.evaluate((element) => element.scrollWidth - element.clientWidth)

    expect(await pagePan()).toBeLessThanOrEqual(0)
    expect(await spill(card)).toBeLessThanOrEqual(0)

    // The data page shows the same name as a heading, at three times the size.
    await card.click()
    await expect(page).toHaveURL(/\/quantum-box\/photon-core\/data\/.+/)
    await expect(page.getByText('long-xxx', { exact: false }).first()).toBeVisible()

    expect(await pagePan()).toBeLessThanOrEqual(0)
    expect(
      await page.evaluate(() => {
        const main = document.querySelector('main') ?? document.body
        return main.scrollWidth - main.clientWidth
      })
    ).toBeLessThanOrEqual(0)
  })

  test('reads public documentation without signing in on mobile', async ({ page, request }) => {
    // The public route is what a shared link opens, so exercise it the way a
    // visitor arrives: no session, phone viewport.
    await request.post('http://127.0.0.1:50063/v1/graphql', {
      data: {
        query: 'mutation LibraryClientUpdateRepository { updateRepo { id } }',
        variables: {
          input: {
            orgUsername: 'quantum-box',
            repoUsername: 'photon-core',
            isPublic: true,
          },
        },
      },
    })
    await page.context().clearCookies()
    await page.goto('/public/quantum-box/photon-core')
    await page.evaluate(() => window.localStorage.clear())
    await page.reload()

    const cards = page.getByRole('main').getByRole('link', { name: 'Prepare release notes', exact: true })
    await expect(cards.first()).toBeVisible()
    await expect(page.locator('table')).toHaveCount(0)

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
    expect(overflow).toBeLessThanOrEqual(0)

    await cards.first().click()
    await expect(page).toHaveURL(/\/public\/quantum-box\/photon-core\/.+/)
    await expect(page.getByRole('heading', { name: 'Prepare release notes', exact: true })).toBeVisible()
    await expect(page.locator('[contenteditable="true"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Open article menu' }).click()
    await page.getByRole('navigation', { name: 'Articles', exact: true }).getByRole('link', { name: 'Review content schema', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Review content schema', exact: true })).toBeVisible()
  })
})
