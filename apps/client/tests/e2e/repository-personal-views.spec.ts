import type { Page } from '@playwright/test'
import { expect, test } from './test-fixtures'
import { e2eAuthState } from './auth-state'
import { data, id } from './repository-view-helpers'

const origin = e2eAuthState.origins[0]
const first = JSON.parse(origin.localStorage[0].value)
const second = { ...first, accessToken: 'dev:ren', userId: 'library-e2e-ren', username: 'Ren', email: 'ren@local.test' }
const accounts = { version: 1, activeUserId: first.userId, accounts: [first, second] }

async function selectTodo(page: Page) {
  await page.getByTestId('repository-filter').click()
  await page.getByRole('dialog').getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Todo' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('save-view')).toBeVisible()
}

async function togglePriority(page: Page) {
  await page.getByTestId('library-table-columns-menu').click()
  await page.getByTestId('library-table-column-toggle-prop-priority').click()
  await page.keyboard.press('Escape')
}

async function switchAccount(page: Page, from: string, to: string) {
  await page.getByRole('button', { name: new RegExp(from) }).click()
  await page.getByTestId('account-switch-item').filter({ hasText: to }).click()
  await expect(page.getByRole('button', { name: new RegExp(to) })).toBeVisible()
  await expect(page.getByTestId('sync-presence-status')).toHaveText('Synced')
}

test.describe('views on a shared device', () => {
  test.use({ storageState: { cookies: [], origins: [{ origin: origin.origin, localStorage: [
    { name: 'library_auth_accounts', value: JSON.stringify(accounts) },
  ] }] } })

  test('keeps named views, draft filters and local columns separate across account switches', async ({ page, browser }) => {
    await page.goto(data)
    await expect(page.getByTestId('sync-presence-status')).toHaveText('Synced')
    await page.getByTestId('add-view').click()
    const dialog = page.getByRole('dialog', { name: 'New view' })
    await expect(dialog).toContainText('Only me')
    const name = dialog.getByRole('textbox', { name: 'View name' })
    await expect(name).toBeFocused()
    await name.fill('  Release review  ')
    await dialog.getByTestId('new-list-view').click()
    const tab = page.getByRole('button', { name: 'Release review', exact: true })
    await expect(tab).toHaveAttribute('aria-current', 'page')
    await expect(tab).toHaveAccessibleDescription('Only me')
    await selectTodo(page)
    await page.getByTestId('save-view').click()
    const link = page.url()
    expect(decodeURIComponent(link)).not.toContain('Release review')
    await expect(page.getByTestId('repository-contents')).not.toContainText('Review content schema')

    // The same account can load the saved view on a device with empty caches.
    const otherDevice = await browser.newContext({ storageState: e2eAuthState })
    try {
      const reader = await otherDevice.newPage()
      await reader.goto(link)
      await expect(reader.getByTestId('view-list')).toHaveText('Release review')
      await expect(reader.getByTestId('repository-contents')).toContainText('Prepare release notes')
      await expect(reader.getByTestId('repository-contents')).not.toContainText('Review content schema')
    } finally {
      await otherDevice.close()
    }

    // The seeded table has the same id for every reader. Leave both a draft
    // and a changed local arrangement there when switching users in this tab.
    await page.getByTestId('view-table').click()
    const row = page.getByTestId(`library-table-row-${id}`)
    const otherRow = page.getByTestId('library-table-row-seed-data-202')
    await expect(row).toContainText('High')
    await togglePriority(page)
    await expect(row).not.toContainText('High')
    await selectTodo(page)
    await expect(otherRow).toHaveCount(0)
    await switchAccount(page, first.email, second.email)
    await expect(page.getByTestId('view-table')).toHaveAttribute('aria-current', 'page')
    await expect(row).toContainText('High')
    await expect(otherRow).toBeVisible()
    await expect(page.getByTestId('save-view')).toHaveCount(0)
    await expect(tab).toHaveCount(0)
    await page.goto(link)
    await expect(page.getByTestId('sync-presence-status')).toHaveText('Synced')
    await expect(otherRow).toBeVisible()
    await expect(page.getByTestId('view-list')).toHaveCount(0)
    await expect(page.getByTestId('view-table')).toHaveAttribute('aria-current', 'page')
    await switchAccount(page, second.email, first.email)
    await expect(tab).toHaveAttribute('aria-current', 'page')
    await page.getByTestId('view-table').click()
    await expect(row).toBeVisible()
    await expect(row).not.toContainText('High')
    await expect(page.getByTestId('save-view')).toBeVisible()
    await expect(otherRow).toHaveCount(0)
    await page.getByTestId('discard-view-changes').click()
    await expect(otherRow).toBeVisible()
  })
})

test('cancels an unfinished name and creates a view from the keyboard using the current layout', async ({ page }) => {
  await page.goto(data)
  const add = page.getByTestId('add-view')
  const name = page.getByRole('textbox', { name: 'View name' })
  await add.click()
  await name.fill('Leave this unsaved')
  await name.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await add.click()
  await expect(name).toHaveValue('')
  await page.getByTestId('new-list-view').click()
  const list = page.getByTestId('view-list')
  await expect(list).toHaveAttribute('aria-current', 'page')
  await add.click()
  await name.fill('Second list')
  await name.press('Enter')
  await expect(page.getByRole('button', { name: 'Second list', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('repository-contents')).toContainText('Prepare release notes')
  await expect(list).not.toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Leave this unsaved')).toHaveCount(0)
})

test('creates a named copy with pending filters and columns and preserves a rename through save', async ({ page }) => {
  await page.goto(data)
  await expect(page.getByTestId(`library-table-row-${id}`)).toContainText('High')
  await togglePriority(page)
  await selectTodo(page)
  await page.getByTestId('add-view').click()
  const dialog = page.getByRole('dialog', { name: 'New view' })
  await dialog.getByLabel('View name').fill('To review')
  await dialog.getByRole('button', { name: 'Duplicate current view' }).click()
  const copy = page.getByRole('button', { name: 'To review', exact: true })
  await expect(copy).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('save-view')).toHaveCount(0)
  const row = page.getByTestId(`library-table-row-${id}`)
  const otherRow = page.getByTestId('library-table-row-seed-data-202')
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('High')
  await expect(otherRow).toHaveCount(0)
  await page.reload()
  await expect(copy).toHaveAttribute('aria-current', 'page')
  await expect(row).toBeVisible()
  await expect(row).not.toContainText('High')
  await expect(otherRow).toHaveCount(0)
  await togglePriority(page)
  await expect(row).toContainText('High')
  await page.getByTestId('repository-filter').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reset' }).click()
  await page.keyboard.press('Escape')
  await expect(otherRow).toBeVisible()
  await expect(copy).toHaveAccessibleDescription(/Unsaved changes/)
  await copy.dblclick()
  const rename = page.getByRole('dialog', { name: 'Rename view' })
  await rename.getByLabel('View name').fill('Reading list')
  await rename.getByRole('button', { name: 'Rename view' }).click()
  const renamed = page.getByRole('button', { name: 'Reading list', exact: true })
  await expect(renamed).toHaveAttribute('aria-current', 'page')
  await page.getByTestId('save-view').click()
  await page.reload()
  await expect(renamed).toHaveAttribute('aria-current', 'page')
  await expect(otherRow).toBeVisible()
  await page.getByTestId('view-table').click()
  await expect(page.getByTestId('save-view')).toBeVisible()
  await expect(otherRow).toHaveCount(0)
  await expect(row).not.toContainText('High')
})
