import type { Page } from '@playwright/test'
import { expect, test } from './test-fixtures'

const api = 'http://127.0.0.1:50063'
const installs = '**/v1beta/orgs/quantum-box/template-installs'

async function fixtureState(page: Page) {
  return (await page.request.get(`${api}/__e2e/state`)).json()
}

async function openUseDialog(page: Page) {
  await page.goto('/t/issue-management-en')
  await page.getByRole('button', { name: 'Use this template' }).click()
  return page.getByRole('dialog', { name: 'Use “Issue management”' })
}

test('finds an official template and installs its repositories', async ({ page }) => {
  await page.goto('/home')
  await page.getByTestId('view-templates').click()
  await expect(page).toHaveURL(/\/t$/)
  const official = page.getByRole('region', { name: 'Official' })
  await expect(official.getByRole('link')).toHaveCount(3)
  await page.getByRole('button', { name: 'Sales' }).click()
  await expect(official.getByRole('link')).toHaveCount(1)
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search templates…' }).fill('issue')
  await expect(official.getByRole('link')).toHaveCount(1)
  await page.getByTestId('repo-template-issue-management-en').click()

  await expect(page.getByRole('heading', { name: 'Issue management', level: 1 })).toBeVisible()
  await expect(page.getByText('Issues.Project → Projects')).toBeVisible()
  await page.getByRole('button', { name: 'Use this template' }).click()
  const dialog = page.getByRole('dialog', { name: 'Use “Issue management”' })
  await expect(dialog.getByRole('switch', { name: 'Make them public' })).not.toBeChecked()
  await dialog.getByLabel('Slug for Issues').fill('team-issues')
  await dialog.getByRole('button', { name: 'Create from template' }).click()

  await expect(page).toHaveURL(/\/quantum-box\/team-issues$/)
  await expect(page.getByTestId('repository-page')).toBeVisible()
  for (const slug of ['team-issues', 'projects', 'cycles', 'initiatives']) {
    await expect(page.getByTestId(`database-quantum-box/${slug}`)).toBeVisible()
  }
  const { installedRepositories } = await fixtureState(page)
  expect(installedRepositories.map((entry: { repository: { isPublic: boolean } }) => entry.repository.isPublic))
    .toEqual([false, false, false, false])

  // An installed repository opens with the template's shared views and no records.
  await page.goto('/quantum-box/team-issues/data')
  await expect(page.getByRole('navigation', { name: 'Library data views' }).getByRole('button', { name: 'This cycle' })).toBeVisible()
})

test('marks taken slugs from the list and from the server', async ({ page }) => {
  const dialog = await openUseDialog(page)
  const create = dialog.getByRole('button', { name: 'Create from template' })
  const slug = dialog.getByLabel('Slug for Issues')
  await slug.fill('people')
  await expect(dialog.getByText('This slug is already used in this organization.')).toBeVisible()
  await expect(create).toBeDisabled()
  await slug.fill('ab')
  await expect(slug).toHaveAccessibleDescription(/3–40 letters/)
  await slug.fill('projects')
  await expect(dialog.getByText('Two repositories here have the same slug.')).toHaveCount(2)

  await slug.fill('hidden-issues')
  await page.route(installs, (route) => route.fulfill({
    status: 409, json: { message: 'Already in use: hidden-issues, cycles' },
  }), { times: 1 })
  await create.click()
  await expect(dialog.getByText('This slug is already used in this organization.')).toHaveCount(2)
  await expect(slug).toHaveAttribute('aria-invalid', 'true')
  await expect(create).toBeDisabled()
})

test('reloads a template that changed while it was open', async ({ page }) => {
  const dialog = await openUseDialog(page)
  await dialog.getByLabel('Name for Issues').fill('Tickets')
  await page.route(installs, (route) => route.fulfill({
    status: 409, json: { message: 'The template changed' },
  }), { times: 1 })
  await dialog.getByRole('button', { name: 'Create from template' }).click()
  await expect(dialog.getByRole('alert')).toContainText('This template changed after you opened it.')
  await dialog.getByRole('button', { name: 'Load the latest version' }).click()
  await expect(dialog.getByRole('alert')).toBeHidden()
  await expect(dialog.getByLabel('Name for Issues')).toHaveValue('Tickets')
  await dialog.getByRole('button', { name: 'Create from template' }).click()
  await expect(page).toHaveURL(/\/quantum-box\/issues$/)
})

test('recognizes an install whose answer was lost', async ({ page }) => {
  const dialog = await openUseDialog(page)
  await page.route(installs, async (route) => {
    await route.fetch()
    await route.abort()
  })
  await dialog.getByRole('button', { name: 'Create from template' }).click()
  await expect(dialog.getByRole('status')).toHaveText('The connection was lost, but the repositories were created.')
  await dialog.getByRole('button', { name: 'Open repository' }).click()
  await expect(page).toHaveURL(/\/quantum-box\/issues$/)
  expect((await fixtureState(page)).installedRepositories).toHaveLength(4)
})

test('finds an install that finishes after its answer was lost', async ({ page }) => {
  const dialog = await openUseDialog(page)
  await page.request.post(`${api}/__e2e/install-delay`, { data: { ms: 5000 } })
  let finished: Promise<unknown> = Promise.resolve()
  await page.route(installs, async (route) => {
    finished = page.request.fetch(route.request())
    await route.abort()
  }, { times: 1 })
  await dialog.getByRole('button', { name: 'Create from template' }).click()
  await expect(dialog.getByRole('alert')).toContainText('No answer came back')
  await expect(dialog.getByRole('button', { name: 'Check again' })).toBeVisible()
  await finished
  await expect(dialog.getByRole('status')).toHaveText('The connection was lost, but the repositories were created.', { timeout: 15_000 })
  await dialog.getByRole('button', { name: 'Open repository' }).click()
  await expect(page).toHaveURL(/\/quantum-box\/issues$/)
  expect((await fixtureState(page)).installedRepositories).toHaveLength(4)
})

test('says that a template was unpublished while its dialog was open', async ({ page }) => {
  const dialog = await openUseDialog(page)
  await page.route(installs, (route) => route.fulfill({ status: 404, json: { message: 'NotFoundError: template' } }))
  await dialog.getByRole('button', { name: 'Create from template' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Template not found')
  await expect(dialog.getByRole('button', { name: 'Create from template' })).toBeDisabled()
})

test('publishes, updates and unpublishes a template', async ({ page }) => {
  await page.request.post(`${api}/v1/graphql`, { data: {
    query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
    variables: { input: {
      orgUsername: 'quantum-box', repoUsername: 'photon-core',
      propertyName: 'reviewer', displayName: 'Reviewer', propertyType: 'RELATION', meta: { relation: 'db_people' },
    } },
  } })
  await page.goto('/organizations/quantum-box')
  await page.getByRole('button', { name: 'Publish as template' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Records, members and images are never included.')).toBeVisible()
  await dialog.getByRole('checkbox', { name: /photon-core/ }).click()
  await dialog.getByRole('button', { name: 'Next' }).click()

  await expect(dialog.getByText('the relation “Reviewer” points to a repository you did not choose')).toBeVisible()
  await dialog.getByRole('button', { name: 'Add people too' }).click()
  await expect(dialog.getByRole('group', { name: 'People' })).toBeVisible()
  await expect(dialog.getByText('was left out')).toBeHidden()

  await expect(dialog.getByRole('checkbox', { name: 'Include Weekly report' })).not.toBeChecked()
  await expect(dialog.getByText('Numbers for the Acme account')).toBeVisible()
  // Closed columns still name what goes public.
  await expect(dialog.getByRole('button', { name: /^Status .*Todo/ })).toBeVisible()
  await expect(dialog.getByLabel('Option name: Todo')).toBeHidden()
  await dialog.getByRole('button', { name: /^Assignee / }).click()
  const column = dialog.getByLabel('Column name: Assignee')
  await column.fill('')
  await expect(dialog.getByRole('alert')).toContainText('Names cannot be empty.')
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled()
  await column.fill('Owner')
  await dialog.getByRole('button', { name: /^Status / }).click()
  await dialog.getByLabel('Option name: Todo').fill('To do')
  await dialog.getByRole('button', { name: 'Next' }).click()

  await expect(dialog.getByText('It is a copy')).toBeVisible()
  await dialog.getByLabel('Template title').fill('Release tracking')
  await dialog.getByRole('combobox', { name: 'Category' }).click()
  await page.getByRole('option', { name: 'Projects' }).click()
  await dialog.getByRole('button', { name: 'Publish' }).click()

  await expect(page).toHaveURL(/\/t\/tpl_1$/)
  await expect(page.getByText('Photon Core.Reviewer → People')).toBeVisible()
  const [published] = (await fixtureState(page)).templates
  expect(published.manifest.repos[0].richTextTemplates).toEqual([])
  expect(published.manifest.repos[0].properties[3]).toMatchObject({ name: 'Assignee', displayName: 'Owner' })
  expect(JSON.stringify(published.manifest)).toContain('"To do"')

  await page.getByRole('button', { name: 'Update template' }).click()
  await dialog.getByRole('button', { name: 'Edit the published version instead' }).click()
  // The second click of a double-click lands where the publish button appears.
  await expect(dialog.getByRole('button', { name: 'Next' })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Next' }).dblclick()
  // Neither does Enter in a field publish.
  await expect(dialog.getByRole('button', { name: 'Publish update' })).toBeEnabled()
  await dialog.getByLabel('Template title').press('Enter')
  await expect(dialog.getByLabel('Template title')).toBeVisible()
  expect((await fixtureState(page)).templates[0].revision).toBe(1)
  await dialog.getByLabel('Template title').fill('Release planning')
  await dialog.getByRole('button', { name: 'Publish update' }).click()
  await expect(page.getByRole('heading', { name: 'Release planning', level: 1 })).toBeVisible()

  await page.getByRole('button', { name: 'Unpublish' }).click()
  await dialog.getByRole('button', { name: 'Unpublish' }).click()
  await expect(page).toHaveURL(/\/t$/)
  await expect(page.getByRole('region', { name: 'Official' })).toBeVisible()
  await expect(page.getByText('Release planning')).toBeHidden()
  await page.goto('/t/tpl_1')
  await expect(page.getByRole('heading', { name: 'Template not found' })).toBeVisible()
})

test('explains a refused publish and keeps the choice', async ({ page }) => {
  await page.goto('/organizations/quantum-box')
  await page.getByRole('button', { name: 'Publish as template' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: /people/ }).click()
  await page.route('**/template-drafts', (route) => route.fulfill({ status: 403, json: { message: 'Denied' } }))
  await dialog.getByRole('button', { name: 'Next' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('You do not have permission to do this in quantum-box.')
  await expect(dialog.getByRole('checkbox', { name: /people/ })).toBeChecked()
})

test('offers a template where there is no repository yet', async ({ page }) => {
  await page.goto('/organizations/aurora')
  await page.getByRole('main').getByRole('link', { name: 'Start from a template' }).click()
  await expect(page).toHaveURL(/\/t$/)
})
