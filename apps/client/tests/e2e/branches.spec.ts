import type { Page } from '@playwright/test'
import type { BranchDetail, BranchRecord } from '../../src/lib/recordBranches'
import { expect, test } from './test-fixtures'

const repo = 'photon-core'
const dataId = 'seed-data-201'
const org = 'quantum-box'
const id = 'br_7f9252d9913748c591c133795667fa63'
const data = `/${org}/${repo}/data`
const link = `${data}?branch=${id}`
const name = 'Prepare release notes'
const proposed = 'Publish the release notes'
const now = '2026-12-13T01:00:00Z'
const record: BranchRecord = {
  repo, repoId: 'repo-1', repoName: 'Photon Core', databaseId: 'db_main', dataId,
  baseVersion: '1', mainVersion: '1', mergedVersion: null, baseName: name, mainName: name,
  name, nameChanged: false, nameConflict: false, issue: null,
  fields: [{
    propertyId: 'prop-description', key: 'description', label: 'Description', typeKey: 'markdown',
    relationDatabaseId: null, base: 'Draft', main: 'Draft', proposed: 'Draft',
    changed: false, conflict: false, editable: true,
  }],
}
const edited = {
  ...record, name: proposed, nameChanged: true,
  fields: [{ ...record.fields[0], proposed: 'Ready', changed: true }],
}
const branch = {
  id, name: 'release/notes', authorId: 'author', isAuthor: true, revision: '1', status: 'draft',
  title: null, description: null, recordCount: 1, createdAt: now, updatedAt: now,
} as const
const initial: BranchDetail = {
  branch, records: [record], reviews: [], hasChanges: false, hasConflicts: false, relationNames: {},
}
const changed: BranchDetail = {
  ...initial, branch: { ...branch, revision: '2' }, records: [edited], hasChanges: true,
}
const title = 'Release checklist'
const description = 'Include the reviewer'
const open: BranchDetail = {
  ...changed, branch: { ...branch, revision: '3', status: 'open', title, description, isAuthor: false },
  reviews: [{ revision: '3', actorId: 'author', action: 'submit', message: title, createdAt: now }],
}

// Queue only the REST responses under test. The repository, properties, editor
// and main-write audit still run on the ordinary Library E2E fixture.
async function routeBranch(page: Page, first: BranchDetail, ...responses: (BranchDetail | number)[]) {
  const posts: unknown[] = []
  const root = `/v1beta/repos/${org}/${repo}/branches`
  await page.route(`**${root}**`, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice(root.length)
    if (request.method() === 'GET') {
      return route.fulfill({ json: path ? first : { items: [], nextPage: null } })
    }
    posts.push({ path, ...request.postDataJSON() })
    const response = responses.shift()
    if (typeof response === 'number') return route.fulfill({ status: response, json: { error: 'conflict' } })
    if (!response) throw new Error('Unexpected branch request')
    return route.fulfill({ json: response })
  })
  const dialog = page.getByRole('dialog')
  const button = (name: string | RegExp) => dialog.getByRole('button', { name, exact: typeof name === 'string' })
  return { dialog, button, posts }
}

test('opens branches from the data options menu and returns focus to it', async ({ page }) => {
  const { dialog } = await routeBranch(page, initial)
  await page.goto(data)
  const options = page.getByTestId('data-options')
  await options.click()
  await page.getByRole('menuitem', { name: 'Branches', exact: true }).click()
  await expect(dialog.getByLabel('Branch name')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(options).toBeFocused()
})

test('a draft keeps main untouched and preserves proposal text while adding a second repository', async ({ page, request }) => {
  const added: BranchRecord = {
    ...record, repo: 'people', repoId: 'repo-people', repoName: 'People', databaseId: 'db_people',
    dataId: 'new-person', name: 'Misa', nameChanged: true, baseName: null, mainName: null,
    baseVersion: null, mainVersion: null, fields: [],
  }
  const pair = { ...changed, branch: { ...branch, revision: '3', recordCount: 2 }, records: [edited, added] }
  const { dialog, button, posts } = await routeBranch(page, initial, initial, changed, pair, {
    ...open, branch: { ...open.branch, revision: '4', recordCount: 2, isAuthor: true }, records: pair.records,
  })
  await page.goto(`${data}/${dataId}`)
  await page.getByTestId('data-editor-menu').click()
  await page.getByRole('menuitem', { name: 'Branches', exact: true }).click()
  await dialog.getByLabel('Branch name').fill(branch.name)
  await button('Create branch').click()
  await dialog.getByLabel('Title', { exact: true }).fill(proposed)
  await dialog.getByLabel('Description', { exact: true }).fill('Ready')
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('alert')).toContainText('Discard unsaved edits?')
  await dialog.getByRole('alert').getByRole('button', { name: 'Cancel' }).click()
  await button('Save to branch').click()
  await expect(dialog.getByText('Ready', { exact: true })).toBeVisible()
  const proposal = dialog.getByLabel('Proposal title')
  await proposal.fill(title)
  await dialog.getByLabel(/Reason for the change/).fill(description)
  await button('Add record').click()
  await dialog.getByRole('combobox', { name: 'Repository' }).selectOption('people')
  await dialog.getByLabel('New record').fill('Misa')
  await button('Create in branch').click()
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Misa')
  await dialog.getByRole('button', { name: 'Back', exact: true }).last().click()
  await expect(proposal).toHaveValue(title)
  await expect(dialog.getByText('People', { exact: true })).toBeVisible()
  await button('Request review').click()
  await expect(dialog.getByText(/Waiting for another editor/)).toBeVisible()
  await expect(button('Approve proposal')).toHaveCount(0)
  expect(posts).toEqual([
    { path: '', name: branch.name, dataId, baseVersion: '1' },
    { path: `/${id}/records`, operation: 'edit', expectedRevision: '1', repo, dataId, name: proposed,
      values: [{ propertyId: 'prop-description', value: 'Ready' }] },
    { path: `/${id}/records`, operation: 'edit', expectedRevision: '2', repo: 'people', name: 'Misa' },
    { path: `/${id}/actions`, action: 'submit', expectedRevision: '3', title, description },
  ])
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  const state = await (await request.get('http://127.0.0.1:50063/__e2e/state')).json()
  expect(state.dataWrites).toEqual([])
})

test('a draft picks options and dates with the record page editors', async ({ page }) => {
  const picked = (propertyId: string, key: string, label: string, typeKey: string, proposed: unknown) => ({
    propertyId, key, label, typeKey, relationDatabaseId: null, base: proposed, main: proposed, proposed,
    changed: false, conflict: false, editable: true,
  })
  const fields = [
    ...record.fields,
    picked('prop-status', 'status', 'Status', 'select', 'status-todo'),
    picked('prop-priority', 'priority', 'Priority', 'select', 'priority-high'),
    picked('prop-due', 'due', 'Due', 'date', '2026-12-10'),
  ]
  const detail = { ...initial, records: [{ ...record, fields }] }
  const { dialog, button, posts } = await routeBranch(page, detail, {
    ...changed, records: [{ ...record, fields: fields.map((field) => ({ ...field, changed: field.key !== 'priority' })) }],
  })
  await page.goto(link)
  await dialog.getByRole('button', { name: /^Edit/ }).first().click()

  const status = button('Status')
  await expect(status).toContainText('Todo')
  await status.click()
  await expect(page.getByRole('option', { name: /Add/ })).toHaveCount(0)
  await page.getByRole('option', { name: 'Done', exact: true }).click()
  await expect(status).toContainText('Done')

  // Opening an editor and leaving it is not a change.
  await button('Priority').click()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await expect(button('Priority')).toBeFocused()

  // The editor opens outside the dialog's own element, which must not stop it scrolling.
  await button('Priority').click()
  expect(await page.getByRole('listbox').evaluate((list) =>
    list.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 })))).toBe(true)
  await page.keyboard.press('Escape')

  await button('Due').click()
  const day = page.getByTestId('branch-date-prop-due')
  await day.fill('2026-12-24')
  await day.press('Enter')
  await expect(day).toHaveCount(0)
  await expect(button('Reset')).toHaveCount(2)
  await button('Reset').first().click()
  await expect(status).toContainText('Todo')
  await status.click()
  await page.getByRole('option', { name: 'Backlog', exact: true }).click()

  await button('Save to branch').click()
  await expect.poll(() => posts).toEqual([
    { path: `/${id}/records`, operation: 'edit', expectedRevision: '1', repo, dataId, values: [
      { propertyId: 'prop-status', value: 'status-backlog' },
      { propertyId: 'prop-due', value: '2026-12-24' },
    ] },
  ])
})

test('a shared proposal requires independent approval and a separate confirmed merge', async ({ page }) => {
  const message = 'Ready to ship'
  const approved: BranchDetail = {
    ...open, branch: { ...open.branch, status: 'approved', revision: '4' },
    reviews: [...open.reviews, { revision: '4', action: 'approve', message, actorId: 'reviewer', createdAt: now }],
  }
  const { dialog, button, posts } = await routeBranch(page, open, approved, {
    ...approved, branch: { ...approved.branch, status: 'merged', revision: '5' },
    records: [{ ...edited, mergedVersion: '2', mainVersion: '2' }],
  })
  await page.goto(link)
  await expect(dialog.getByRole('heading', { name: proposed })).toBeVisible()
  await expect(button('Merge into main')).toHaveCount(0)
  await expect(button('Request changes')).toBeDisabled()
  await expect(button(/Edit Publish/)).toHaveCount(0)
  await dialog.getByLabel('Review comment').fill(message)
  await expect(button('Request changes')).toBeEnabled()
  await button('Approve proposal').click()
  await expect(dialog.getByText(message)).toBeVisible()
  await button('Merge into main').click()
  await expect(dialog.getByText(/Apply all approved changes/)).toBeVisible()
  await button('Cancel').click()
  expect(posts).toHaveLength(1)
  await button('Merge into main').click()
  await button('Confirm').click()
  await expect(dialog.getByText('v2', { exact: true })).toBeVisible()
  await expect(button('Merge into main')).toHaveCount(0)
  expect(posts).toEqual([
    { path: `/${id}/actions`, action: 'approve', message, expectedRevision: '3' },
    { path: `/${id}/actions`, action: 'merge', expectedRevision: '4' },
  ])
})

test('choices for competing edits require the inspected main version and every conflicting field', async ({ page }) => {
  const conflict: BranchDetail = {
    ...changed, hasConflicts: true, records: [{
      ...edited, nameConflict: true, mainName: 'Title on main', mainVersion: '8',
      fields: [{ ...edited.fields[0], main: 'Text on main', conflict: true }],
    }],
  }
  const { dialog, button, posts } = await routeBranch(page, conflict, 409)
  await page.goto(link)
  await expect(button('Request review')).toBeDisabled()
  await dialog.getByLabel('Proposal title').fill(title)
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    expect(await button('Use proposal').first().evaluate((node) => node.getBoundingClientRect().right)).toBeLessThanOrEqual(width)
  }
  await button('Use main').first().click()
  await expect(button('Apply choices')).toBeDisabled()
  await button('Use proposal').last().click()
  await button('Apply choices').click()
  await expect(dialog.getByText(/Refresh to compare again/)).toBeVisible()
  expect(posts).toEqual([{
    path: `/${id}/records`, repo, dataId, operation: 'resolve', expectedRevision: '2',
    expectedMainVersion: '8', nameChoice: 'main', choices: { 'prop-description': 'branch' },
  }])
  await dialog.getByRole('alert').getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog.getByText('Discard unsaved edits?')).toBeVisible()
  await button('Cancel').click()
  await expect(dialog.getByLabel('Proposal title')).toHaveValue(title)
  await expect(button('Use main').first()).toHaveAttribute('aria-pressed', 'true')
})

test('the current version links back to its cross-repository review', async ({ page }) => {
  const { dialog } = await routeBranch(page, {
    ...open, branch: { ...open.branch, status: 'merged', revision: '5' },
    records: [{ ...edited, mainVersion: '2', mergedVersion: '2' }],
  })
  const person = 'person-aoi'
  await page.route(`**/v1beta/repos/${org}/people/data/${person}/versions`, (route) => route.fulfill({ json: {
    current: {
      recordVersion: '1', name: 'Aoi Tanaka', updatedAt: now,
      proposal: { title, repo, branchId: id },
    },
    items: [], nextBefore: null,
  } }))
  await page.goto(`/${org}/people/data/${person}`)
  await page.getByTestId('data-editor-menu').click()
  await page.getByRole('menuitem', { name: 'Version history', exact: true }).click()
  const origin = dialog.getByRole('link', { name: /Release checklist/ })
  await expect(origin).toHaveAttribute('href', link)
  await origin.click()
  await expect(dialog.getByRole('heading', { name: title })).toBeVisible()
  await expect(dialog.getByText('v2', { exact: true })).toBeVisible()
  await dialog.getByRole('link', { name: `Open ${proposed}` }).click()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`${data}/${dataId}$`))
})

test('a merged proposal never links to a replacement record or offers draft actions', async ({ page }) => {
  const { dialog, button, posts } = await routeBranch(page, {
    ...open, branch: { ...open.branch, isAuthor: true, status: 'merged', revision: '5' },
    records: [{
      ...edited, issue: 'record_replaced', baseVersion: null, baseName: null,
      mergedVersion: '1', mainVersion: null, mainName: null, fields: [],
    }],
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(link)
  await expect(dialog.getByRole('alert')).toHaveText('The original record was replaced.')
  await expect(dialog.getByRole('heading', { name: proposed })).toBeVisible()
  await expect(dialog.getByRole('link', { name: `Open ${proposed}` })).toHaveCount(0)
  await expect(button(/Remove|Edit|Merge into main/)).toHaveCount(0)
  expect(posts).toEqual([])
})

test('branching from history pins the selected version and does not restore it on main', async ({ page }) => {
  const current = { recordVersion: '5', name, updatedAt: now }
  const version = { recordVersion: '1', name: 'First draft', updatedAt: now }
  const view = { ...initial, records: [{ ...record, name: version.name, baseName: version.name, mainVersion: '5' }] }
  const { button, dialog, posts } = await routeBranch(page, view, view)
  await page.route(`**/v1beta/repos/${org}/${repo}/data/${dataId}/versions**`, (route) => {
    expect(route.request().method()).toBe('GET')
    return route.fulfill({ json: route.request().url().endsWith('/1')
      ? { current, version, compatible: true, relationNames: {}, properties: [] }
      : { current, items: [version], nextBefore: null },
    })
  })
  await page.goto(`${data}/${dataId}`)
  await page.getByTestId('data-editor-menu').click()
  await page.getByRole('menuitem', { name: 'Version history', exact: true }).click()
  await button(/v1.*First draft/).click()
  await button('Branch from this version').click()
  await expect(dialog.getByText(/Start from “First draft”/)).toBeVisible()
  await dialog.getByLabel('Branch name').fill(branch.name)
  await button('Create branch').click()
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue(version.name)
  expect(posts).toEqual([{ path: '', dataId, baseVersion: '1', name: branch.name }])
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
})
