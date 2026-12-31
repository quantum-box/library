import { expect, test } from './test-fixtures'
import type { Locator, Page } from '@playwright/test'

async function startDrag(page: Page, from: Locator, to: Locator, grabAt = 0.5) {
  const source = await from.boundingBox()
  const target = await to.boundingBox()
  if (!source || !target) throw new Error('Drag source and target must be visible')
  await page.mouse.move(source.x + source.width / 2, source.y + source.height * grabAt)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 })
  return target
}

async function dragPage(page: Page, from: Locator, to: Locator) {
  await startDrag(page, from, to)
  await page.mouse.up()
}

test('uses the pointer within a row for nesting or reordering, even when grabbed off-center', async ({ page, request }) => {
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  const repo = sidebar.getByTestId('database-quantum-box/photon-core')
  await expect(repo.getByText('photon-core', { exact: true })).toBeVisible()
  await expect(repo).toHaveAttribute('title', 'quantum-box/photon-core')
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  const first = sidebar.getByRole('link', { name: 'Prepare release notes' })
  const second = sidebar.getByRole('link', { name: 'Review content schema' })
  const rows = sidebar.getByRole('list').getByRole('link')
  await expect(rows).toHaveText(['Prepare release notes', 'Review content schema'])
  await second.hover()
  await expect(second.locator('svg')).toHaveCount(0)

  const target = await startDrag(page, second, first, 0.1)
  const destination = sidebar.locator('[data-drop-position]')
  await expect(destination).toHaveAttribute('data-drop-position', 'under')
  await page.mouse.move(target.x + 10, target.y + target.height - 2)
  await expect(destination).toHaveAttribute('data-drop-position', 'after')
  await expect(sidebar.getByText('Drop to place after Prepare release notes.')).toBeAttached()
  await page.mouse.move(target.x + 10, target.y + 2)
  await expect(destination).toHaveAttribute('data-drop-position', 'before')
  await expect(sidebar.getByText('Drop to place before Prepare release notes.')).toBeAttached()
  await page.mouse.up()
  await expect(destination).toHaveCount(0)
  await expect(rows).toHaveText(['Review content schema', 'Prepare release notes'])
  await expect(sidebar.getByText('Reordered Review content schema.')).toBeAttached()
  await expect(page).toHaveURL('/home')
  await page.reload()
  await expect(rows).toHaveText(['Review content schema', 'Prepare release notes'])

  await second.press('Space')
  await expect(sidebar.getByText('Picked up Review content schema.')).toBeAttached()
  await page.keyboard.press('ArrowDown')
  await expect(destination).toHaveAttribute('data-drop-position', 'after')
  await page.keyboard.press('Space')
  await expect(rows).toHaveText(['Prepare release notes', 'Review content schema'])
  await expect(sidebar.getByText('Reordered Review content schema.')).toBeAttached()
  const state = await (await request.get('http://127.0.0.1:50063/__e2e/state')).json()
  expect(state.dataWrites).toHaveLength(0)
  expect(JSON.parse(state.repository.sidebarPageOrder)).toEqual({ null: ['seed-data-201', 'seed-data-202'] })
})

test('keeps the keys pressed right after picking a page up with the keyboard', async ({ page }) => {
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  const rows = sidebar.getByRole('list').getByRole('link')
  const source = sidebar.getByRole('link', { name: 'Review content schema' })
  await expect(rows).toHaveText(['Prepare release notes', 'Review content schema'])

  // Queue every key at once so they arrive before the sensor starts listening.
  await source.focus()
  await Promise.all(['Space', 'ArrowUp', 'Space'].map((key) => page.keyboard.press(key)))
  await expect(sidebar.getByText('Reordered Review content schema.')).toBeAttached()
  await expect(rows).toHaveText(['Review content schema', 'Prepare release notes'])
  await expect(sidebar.locator('[data-drop-position]')).toHaveCount(0)
})

test('previews closed branches, restores them on Escape and keeps the destination open on drop', async ({ page, request }) => {
  const api = 'http://127.0.0.1:50063'
  await request.post(`${api}/v1/graphql`, { data: {
    query: 'mutation LibraryClientAddData { addData { id } }',
    variables: { input: { orgUsername: 'quantum-box', repoUsername: 'photon-core', dataName: 'Project notes' } },
  } })
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  const root = sidebar.getByRole('link', { name: 'Prepare release notes' })
  const branch = sidebar.getByRole('button', { name: 'Pages in Prepare release notes' })
  const child = sidebar.getByRole('link', { name: 'Review content schema' })
  const source = sidebar.getByRole('link', { name: 'Project notes' })
  await dragPage(page, child, root)
  await expect(sidebar.getByText('Moved Review content schema under Prepare release notes.')).toBeAttached()
  await branch.click()
  await expect(child).toBeHidden()

  await startDrag(page, source, root)
  await expect(child).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toBeHidden()
  await expect(sidebar.locator('[data-drop-position]')).toHaveCount(0)
  await expect(page).toHaveURL('/home')
  const state = await (await request.get(`${api}/__e2e/state`)).json()
  expect(state.dataWrites).toHaveLength(1)

  await startDrag(page, source, root)
  await expect(child).toBeVisible()
  const target = await child.boundingBox()
  if (!target) throw new Error('Expected a visible child')
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 })
  await expect(sidebar.getByText('Drop to move under Review content schema.')).toBeAttached()
  await page.mouse.up()
  await expect(sidebar.getByText('Moved Project notes under Review content schema.')).toBeAttached()
  await page.reload()
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  await expect(sidebar.getByRole('button', { name: 'Pages in Review content schema' })).toHaveAttribute('aria-expanded', 'true')
  await expect(source).toBeVisible()
})

test('accepts a quick mouse drag and ignores a drop outside the sidebar', async ({ page, request }) => {
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  await page.getByTestId('toggle-side-nav').click()
  await page.mouse.move(500, 200)
  await expect(sidebar).toBeHidden()
  await page.mouse.move(1, 200)
  await expect(sidebar).toBeVisible()
  const first = sidebar.getByRole('link', { name: 'Prepare release notes' })
  const second = sidebar.getByRole('link', { name: 'Review content schema' })
  const firstBox = await first.boundingBox()
  const secondBox = await second.boundingBox()
  if (!firstBox || !secondBox) throw new Error('Expected two visible rows')
  await startDrag(page, second, first)
  await page.mouse.move(500, firstBox.y + 2)
  await expect(sidebar).toBeVisible()
  await expect(sidebar.locator('[data-drop-position]')).toHaveCount(0)
  await page.mouse.up()
  await expect(sidebar.locator('[data-drop-position]')).toHaveCount(0)
  await expect(page).toHaveURL('/home')
  const state = await (await request.get('http://127.0.0.1:50063/__e2e/state')).json()
  expect(state.dataWrites).toHaveLength(0)
  expect(state.repository.sidebarPageOrder).toBeUndefined()

  await page.mouse.move(1, 200)
  await expect(sidebar).toBeVisible()
  await page.mouse.move(secondBox.x + 10, secondBox.y + 12)
  await page.mouse.down()
  await page.mouse.move(firstBox.x + 10, firstBox.y + 2)
  await page.mouse.up()
  await expect(sidebar.getByText('Reordered Review content schema.')).toBeAttached()
  await expect(page).toHaveURL('/home')
})

test('scrolls a long tree without dropping onto rows hidden behind the footer', async ({ page }) => {
  await page.route('**/photon-core/data-tree?*', (route) => route.fulfill({ json: {
    items: Array.from({ length: 45 }, (_, index) => ({ id: `page-${index}`, name: `Page ${index}`, hasChildren: false })),
    paginator: { total_pages: 1 },
  } }))
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  const first = sidebar.getByRole('link', { name: 'Page 0', exact: true })
  const next = sidebar.getByRole('link', { name: 'Page 1', exact: true })
  const footer = await sidebar.getByRole('button', { name: /library-e2e@local.test/ }).boundingBox()
  if (!footer) throw new Error('Expected a visible sidebar footer')
  await startDrag(page, first, next)
  const marker = sidebar.locator('[data-drop-position]')
  await expect(sidebar.getByText('Drop to move under Page 1.')).toBeAttached()
  await page.mouse.move(120, footer.y - 14, { steps: 8 })
  await expect(first).not.toBeInViewport()
  await expect(marker).toHaveCount(1)
  await page.mouse.move(120, footer.y + 8)
  await expect(marker).toHaveCount(0)
  await page.mouse.up()
  await expect(sidebar.getByRole('list').getByRole('link').first()).toHaveText('Page 0')
  await expect(page).toHaveURL('/home')
})

test('inserts beside a nested page, saves its sibling order and moves it back out', async ({ page, request }) => {
  const api = 'http://127.0.0.1:50063'
  const extraId = 'data_00000000000000000000000001'
  await request.put(`${api}/v1beta/repos/quantum-box/photon-core/data/${extraId}/upsert`, {
    data: { name: 'Project notes', property_data: [] },
  })
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  const root = sidebar.getByRole('link', { name: 'Prepare release notes' })
  const child = sidebar.getByRole('link', { name: 'Review content schema' })
  const extra = sidebar.getByRole('link', { name: 'Project notes' })
  const children = sidebar.getByRole('list').getByRole('list').getByRole('link')
  const placeBefore = async (from: Locator, to: Locator) => {
    const box = await startDrag(page, from, to)
    await page.mouse.move(box.x + 12, box.y + 2)
    await expect(sidebar.locator('[data-drop-position="before"]')).toHaveCount(1)
    await page.mouse.up()
  }
  await dragPage(page, child, root)
  await expect(sidebar.getByText('Moved Review content schema under Prepare release notes.')).toBeAttached()
  await expect(children).toHaveText(['Review content schema'])

  await placeBefore(extra, child)
  await expect(sidebar.getByText('Moved Project notes under Prepare release notes.')).toBeAttached()
  await expect(children).toHaveText(['Project notes', 'Review content schema'])
  await placeBefore(child, extra)
  await expect(sidebar.getByText('Reordered Review content schema.')).toBeAttached()
  const state = await (await request.get(`${api}/__e2e/state`)).json()
  expect(JSON.parse(state.repository.sidebarPageOrder)).toEqual({ 'seed-data-201': ['seed-data-202', extraId] })
  await page.reload()
  await expect(children).toHaveText(['Review content schema', 'Project notes'])

  await placeBefore(child, root)
  await expect(sidebar.getByText('Moved Review content schema to the top level.')).toBeAttached()
  await expect(children).toHaveText(['Project notes'])
  await sidebar.getByRole('button', { name: 'Menu for Project notes' }).click()
  await page.getByRole('menuitem', { name: 'Move to top level' }).click()
  await expect(sidebar.getByText('Moved Project notes to the top level.')).toBeAttached()
  await page.reload()
  await expect(sidebar.getByRole('list').getByRole('link')).toHaveText(['Review content schema', 'Prepare release notes', 'Project notes'])
  await expect(children).toHaveCount(0)
  await expect(page).toHaveURL('/home')
})

test('loads repository pages and their children as each branch opens', async ({ page, request }) => {
  const graphql = 'http://127.0.0.1:50063/v1/graphql'
  const repository = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  const added = await request.post(graphql, {
    data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { ...repository, propertyName: 'parent', propertyType: 'PARENT' } },
    },
  })
  const { data: { addProperty: { id: propertyId } } } = await added.json()
  const rootId = 'seed-data-201'
  const childId = 'seed-data-202'
  const moved = await request.post(graphql, {
    data: {
      query: 'mutation LibraryClientUpdateData { updateData { id } }',
      variables: { input: { ...repository, dataId: childId, propertyData: [{ propertyId, value: { relation: [rootId] } }] } },
    },
  })
  expect(moved.ok()).toBe(true)

  const requestedParents: Array<string | null> = []
  await page.route('**/data-tree?*', async (route) => {
    const parent = new URL(route.request().url()).searchParams.get('parent_id')
    requestedParents.push(parent)
    if (requestedParents.length === 1) {
      await route.fulfill({ status: 500 })
      return
    }
    await route.continue()
  })

  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  const repositoryToggle = sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' })
  const root = sidebar.locator(`a[href$="/data/${rootId}"]`)
  const child = sidebar.locator(`a[href$="/data/${childId}"]`)
  await expect(repositoryToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(root).toHaveCount(0)
  expect(requestedParents).toEqual([])

  await repositoryToggle.click()
  await expect(sidebar.getByRole('alert')).toContainText('Failed to load data')
  await sidebar.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(root).toBeVisible()
  await expect(child).toHaveCount(0)
  expect(requestedParents).toEqual([null, null])

  const rootToggle = sidebar.getByRole('button', { name: `Pages in ${await root.innerText()}` })
  await rootToggle.focus()
  await rootToggle.press('Enter')
  await expect(child).toBeVisible()
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'true')
  expect(requestedParents).toEqual([null, null, rootId])

  await repositoryToggle.click()
  await expect(child).toBeHidden()
  await repositoryToggle.click()
  await expect(child).toBeVisible()
  expect(requestedParents).toEqual([null, null, rootId])

  await page.reload()
  await expect(repositoryToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(child).toBeVisible()
  expect(requestedParents).toEqual([null, null, rootId, null, rootId])

  await rootToggle.click()
  await page.reload()
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toHaveCount(0)
  expect(requestedParents).toEqual([null, null, rootId, null, rootId, null])
  await rootToggle.click()
  await expect(child).toBeVisible()

  await child.click()
  await expect(page).toHaveURL(`/quantum-box/photon-core/data/${childId}`)
  await expect(child).toHaveAttribute('aria-current', 'page')
  await expect(sidebar.getByTestId('database-quantum-box/photon-core')).not.toHaveAttribute('aria-current', 'page')
  const title = page.getByTestId('data-editor-title')
  await title.click()
  const input = page.getByTestId('data-editor-title-input')
  await input.fill('Updated child title')
  await input.press('Enter')
  await expect(child).toHaveText('Updated child title')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByTestId('open-mobile-nav').click()
  const drawer = page.getByTestId('mobile-nav')
  const mobileRepository = drawer.getByRole('button', { name: 'Pages in quantum-box/photon-core' })
  await expect(mobileRepository).toHaveAttribute('aria-expanded', 'true')
  const mobileRoot = drawer.locator(`a[href$="/data/${rootId}"]`)
  const mobileChild = drawer.locator(`a[href$="/data/${childId}"]`)
  const mobileRootToggle = drawer.getByRole('button', { name: 'Pages in Prepare release notes' })
  await expect(mobileChild).toBeVisible()
  await expect(mobileChild).toHaveAttribute('aria-current', 'page')
  await expect(drawer.getByTestId('database-quantum-box/photon-core-mobile')).not.toHaveAttribute('aria-current', 'page')
  await mobileRootToggle.click()
  await page.getByTestId('close-mobile-nav').click()
  await page.getByTestId('open-mobile-nav').click()
  await expect(mobileRootToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(mobileChild).toHaveCount(0)
  await expect(mobileRoot).toBeVisible()
  await mobileRoot.click()
  await expect(page).toHaveURL(`/quantum-box/photon-core/data/${rootId}`)
  await expect(drawer).toHaveCount(0)
})

test('restores the unpinned sidebar and the closed repository on reload', async ({ page }) => {
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  const repository = sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' })
  const pageLink = sidebar.getByRole('link', { name: 'Prepare release notes' })
  await repository.click()
  await expect(pageLink).toBeVisible()
  await repository.click()

  await page.getByTestId('toggle-side-nav').click()
  await page.mouse.move(500, 200)
  await page.reload()
  await expect(sidebar).toBeHidden()
  const reveal = page.getByTestId('reveal-side-nav')
  await expect(reveal).toBeVisible()
  await reveal.click()
  await expect(repository).toHaveAttribute('aria-expanded', 'false')
  await expect(pageLink).toHaveCount(0)

  await page.reload()
  await expect(sidebar).toBeVisible()
  await expect(reveal).toHaveCount(0)
  await expect(repository).toHaveAttribute('aria-expanded', 'false')
})

test('keeps loaded pages visible when moving to a new parent by mouse and keyboard', async ({ page, request }) => {
  const graphql = 'http://127.0.0.1:50063/v1/graphql'
  const created = await request.post(graphql, {
    data: {
      query: 'mutation LibraryClientAddData { addData { id } }',
      variables: { input: { orgUsername: 'quantum-box', repoUsername: 'photon-core', dataName: 'Project notes' } },
    },
  })
  expect(created.ok()).toBe(true)
  const { data: { addData: { id: newParentId } } } = await created.json()
  const rootId = 'seed-data-201'
  const childId = 'seed-data-202'

  // Keep the destination on a later page, including after its child moves.
  await page.route('**/photon-core/data-tree?*', (route) => {
    const url = new URL(route.request().url())
    url.searchParams.set('page_size', '1')
    return route.continue({ url: url.href })
  })
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  const root = sidebar.getByRole('link', { name: 'Prepare release notes' })
  const child = sidebar.getByRole('link', { name: 'Review content schema' })
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
  const loadMore = sidebar.getByRole('button', { name: 'Load more', exact: true })
  await loadMore.click()
  await expect(root).toBeVisible()
  await loadMore.click()
  await expect(child).toBeVisible()

  async function expectChild(parentName: string) {
    const toggle = sidebar.getByRole('button', { name: `Pages in ${parentName}`, exact: true })
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const branchId = await toggle.getAttribute('aria-controls')
    await expect(sidebar.locator(`[id="${branchId}"]`).getByRole('link', { name: 'Review content schema' })).toBeVisible()
  }

  await dragPage(page, child, root)
  await expectChild('Prepare release notes')
  await expect(loadMore).toHaveCount(0)
  await expect(page).toHaveURL('/home')

  // Both rows remain visible here. Dropping a parent on its own child is a no-op.
  await dragPage(page, root, child)
  await expectChild('Prepare release notes')

  await child.press('Space', { delay: 60 })
  await expect(sidebar.getByText('Picked up Review content schema.', { exact: true })).toBeAttached()
  await page.keyboard.press('ArrowUp')
  await expect(sidebar.getByText('Drop to move under Prepare release notes.', { exact: true })).toBeAttached()
  await page.keyboard.press('ArrowUp')
  await expect(sidebar.getByText('Drop to move under Project notes.', { exact: true })).toBeAttached()
  await page.keyboard.press('Space')
  await expectChild('Project notes')
  await expect(sidebar.getByRole('button', { name: 'Pages in Prepare release notes' })).toHaveCount(0)

  const state = await (await request.get('http://127.0.0.1:50063/__e2e/state')).json()
  const parentProperties = state.properties.filter((property: { typ: string }) => property.typ === 'PARENT')
  expect(parentProperties).toHaveLength(1)
  expect(state.data.find((record: { id: string }) => record.id === childId).propertyData).toEqual(expect.arrayContaining([
    { propertyId: parentProperties[0].id, value: { dataIds: [newParentId] } },
    { propertyId: 'prop-identifier', value: { id: 'DATA-202' } },
  ]))
  expect(state.dataWrites.map((write: { dataId: string }) => write.dataId)).toEqual([childId, childId])

  await child.press('Enter')
  await expect(page).toHaveURL(`/quantum-box/photon-core/data/${childId}`)
  await expect(page.getByRole('navigation', { name: 'Page hierarchy' }).getByRole('link', { name: 'Project notes' }))
    .toHaveAttribute('href', `/quantum-box/photon-core/data/${newParentId}`)
  await expect(root).toHaveAttribute('href', `/quantum-box/photon-core/data/${rootId}`)
})

test('moves a sidebar page from the menu opened with a left click', async ({ page }) => {
  await page.goto('/home')
  const sidebar = page.getByTestId('side-nav')
  await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()

  const sourceName = 'Review content schema'
  const parentName = 'Prepare release notes'
  const chooseDestination = async (name: string) => {
    await sidebar.getByRole('button', { name: `Menu for ${name}`, exact: true }).click()
    await page.getByRole('menuitem', { name: 'Choose destination…' }).click()
  }

  await chooseDestination(sourceName)
  await expect(sidebar.getByRole('status', { name: '' }).filter({ hasText: 'Choose a destination' }))
    .toHaveText(`Choose a destination for “${sourceName}”`)
  await expect(sidebar.getByRole('button', { name: sourceName, exact: true })).toBeDisabled()
  await sidebar.getByRole('button', { name: parentName, exact: true }).click()

  const parent = sidebar.getByRole('button', { name: `Pages in ${parentName}` })
  await expect(parent).toHaveAttribute('aria-expanded', 'true')
  const branchId = await parent.getAttribute('aria-controls')
  await expect(sidebar.locator(`[id="${branchId}"]`).getByRole('link', { name: sourceName })).toBeVisible()
  await expect(page).toHaveURL('/home')

  await chooseDestination(parentName)
  await expect(sidebar.getByRole('button', { name: sourceName, exact: true })).toBeDisabled()
  await sidebar.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(sidebar.getByRole('link', { name: sourceName })).toBeVisible()
})

for (const parentIsOpen of [false, true]) {
  test(`appends a child page block when a sidebar drop targets ${parentIsOpen ? 'the open editor' : 'another page'}`, async ({ page, request }) => {
    const api = 'http://127.0.0.1:50063'
    const repository = '/quantum-box/photon-core'
    const parentId = 'seed-data-201'
    const childId = 'data_00000000000000000000000001'
    const childTitle = 'Checklist to move'
    const parentTitle = 'Prepare release notes'
    const existing = 'Existing release instructions.'
    const concurrent = 'Another edit before the link was saved.'
    const childHref = `${repository}/data/${childId}`
    const parentHref = `${repository}/data/${parentId}`
    const repositoryInput = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
    const bodyPropertyId = 'prop-description'
    await request.post(`${api}/v1/graphql`, { data: {
      query: 'mutation LibraryClientUpdateRepositoryProperty { updateProperty { id } }',
      variables: { id: bodyPropertyId, input: { ...repositoryInput, propertyName: 'Body', propertyType: 'RICH_TEXT' } },
    } })
    const writeBody = async (paragraphs: string[]) => {
      const response = await request.post(`${api}/v1/graphql`, { data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: { input: { ...repositoryInput, dataId: parentId, propertyData: [{
          propertyId: bodyPropertyId,
          value: { richText: JSON.stringify(paragraphs.map((text) => ({
            type: 'paragraph', content: [{ type: 'text', text, styles: {} }],
          }))) },
        }] } },
      } })
      expect(response.ok()).toBe(true)
    }
    await writeBody([existing])
    expect((await request.put(`${api}/v1beta/repos${repository}/data/${childId}/upsert`, {
      data: { name: childTitle, property_data: [] },
    })).status()).toBe(201)

    const editor = page.locator('.record-body-blocknote')
    const body = editor.locator('[contenteditable="true"]').first()
    let checkpoints = 0
    await page.route(`**${parentHref}/live/checkpoint`, async (route) => {
      checkpoints++
      if (checkpoints === 1) {
        await writeBody([existing, concurrent])
        await route.continue()
      } else {
        // The write committed, but the browser did not receive its response.
        expect((await route.fetch()).ok()).toBe(true)
        await route.abort()
      }
    })

    await page.goto(parentIsOpen ? parentHref : '/home')
    if (parentIsOpen) {
      await expect(body).toContainText(existing)
      await body.click()
      await body.press('ControlOrMeta+End')
      await body.press('Enter')
      await page.keyboard.insertText(concurrent)
    }

    const sidebar = page.getByTestId('side-nav')
    await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
    const parent = sidebar.getByRole('link', { name: parentTitle, exact: true })
    const source = sidebar.getByRole('link', { name: childTitle, exact: true })
    await expect(source).toBeVisible()
    await dragPage(page, source, parent)

    if (!parentIsOpen) {
      const linkError = sidebar.getByRole('alert').filter({ hasText: 'Its child page block could not be added.' })
      await expect(linkError).toBeVisible()
      await linkError.getByRole('button', { name: 'Retry' }).click()
    }
    await expect(sidebar.getByText(`Moved ${childTitle} under ${parentTitle}.`, { exact: true })).toBeAttached()
    expect(checkpoints).toBe(parentIsOpen ? 0 : 2)

    const state = await (await request.get(`${api}/__e2e/state`)).json()
    const parentRecord = state.data.find((record: { id: string }) => record.id === parentId)
    const savedBody = parentRecord.propertyData.find(({ propertyId }: { propertyId: string }) => propertyId === bodyPropertyId).value.richText
    const blocks = JSON.parse(savedBody)
    // BlockNote supplies an empty typing placeholder after the last block.
    const last = blocks.at(-1)
    if (last?.type === 'paragraph' && last.content.length === 0 && !last.children?.length) blocks.pop()
    expect(JSON.stringify(blocks.slice(0, -1))).toContain(existing)
    expect(JSON.stringify(blocks.slice(0, -1))).toContain(concurrent)
    expect(blocks.at(-1)).toMatchObject({
      type: 'paragraph', props: { childPage: true }, content: [{ type: 'link', href: childHref }],
    })
    expect(savedBody.split(childHref)).toHaveLength(2)

    if (!parentIsOpen) await parent.click()
    const childBlock = editor.locator('.library-child-page-link').filter({ hasText: childTitle })
    await expect(childBlock).toHaveAttribute('href', childHref)
    await page.reload()
    await expect(childBlock).toHaveCount(1)
    await childBlock.click()
    await expect(page).toHaveURL(childHref)
    await expect(page.getByRole('navigation', { name: 'Page hierarchy' }).getByRole('link', { name: parentTitle })).toBeVisible()
  })
}
