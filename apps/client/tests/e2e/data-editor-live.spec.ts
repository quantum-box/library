import type { Page } from '@playwright/test'
import { test, expect } from './test-fixtures'
import { e2eAuthState } from './auth-state'
import { openSchedule, id as scheduleId } from './repository-view-helpers'

const api = 'http://127.0.0.1:50063'
const route = '/quantum-box/photon-core/data/seed-data-201'
const seed = 'Seed data for deterministic E2E coverage.'
const live = 'http://127.0.0.1:8788'
const otherAuthState = structuredClone(e2eAuthState)
otherAuthState.origins[0].localStorage[0].value = JSON.stringify({
  ...JSON.parse(otherAuthState.origins[0].localStorage[0].value),
  accessToken: 'dev:ren',
  userId: 'library-e2e-ren',
  email: 'ren@local.test',
  username: 'Ren',
})

/**
 * Wait until the Live room is actually carrying the body.
 *
 * The editor mounts immediately on a local draft and joins a room once one
 * answers, so text on screen no longer proves a room is carrying it. Every
 * shared-editing assertion below lets the room attach first.
 */
async function liveRoomAttached(page: Page) {
  await expect(page.locator('.record-body-blocknote')).toHaveAttribute('data-live-collab', 'on')
}

test('the Live edge rejects missing credentials, forbidden origins and non-body properties', async ({ request }) => {
  const data = { org: 'quantum-box', repo: 'photon-core', data_id: 'seed-data-201', property_id: 'prop-description' }
  const anonymous = await request.post(`${live}/live/session`, {
    headers: { Origin: 'http://127.0.0.1:5187' }, data,
  })
  expect([401, 403]).toContain(anonymous.status())
  const forbiddenOrigin = await request.post(`${live}/live/session`, {
    headers: { Origin: 'https://unrelated.example', Authorization: 'Bearer dev:local' }, data,
  })
  expect(forbiddenOrigin.status()).toBe(403)
  const wrongProperty = await request.post(`${live}/live/session`, {
    headers: { Origin: 'http://127.0.0.1:5187', Authorization: 'Bearer dev:local' },
    data: { ...data, property_id: 'prop-assignee' },
  })
  expect(wrongProperty.status()).toBe(404)
})

for (const format of ['markdown', 'richText'] as const) {
  test(`two independent browsers merge ${format} and checkpoint without duplicating the seed`, async ({ browser, page }) => {
    await page.request.post(`${api}/__e2e/live-delay`, { data: { checkpointMs: 1000, authorizeMs: 750 } })
    if (format === 'richText') {
      const property = await page.request.post(`${api}/v1/graphql`, {
        data: {
          query: 'mutation LibraryClientUpdateRepositoryProperty { updateProperty { id } }',
          variables: {
            id: 'prop-description',
            input: { orgUsername: 'quantum-box', repoUsername: 'photon-core', propertyName: 'Body', propertyType: 'RichText' },
          },
        },
      })
      expect(property.ok()).toBe(true)
      const body = await page.request.post(`${api}/v1/graphql`, {
        data: {
          query: 'mutation LibraryClientUpdateData { updateData { id } }',
          variables: {
            input: {
              orgUsername: 'quantum-box', repoUsername: 'photon-core', dataId: 'seed-data-201',
              propertyData: [{ propertyId: 'prop-description', value: {
                richText: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: seed, styles: {} }] }]),
              } }],
            },
          },
        },
      })
      expect(body.ok()).toBe(true)
    }
    const otherContext = await browser.newContext({ storageState: otherAuthState })
    const other = await otherContext.newPage()
    try {
      const liveErrors: string[] = []
      for (const participant of [page, other]) {
        participant.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
          if (typeof payload === 'string' && payload.includes('live-error') && !payload.includes('CHECKPOINT_STALE')) {
            liveErrors.push(payload)
          }
        }))
      }
      await Promise.all([page.goto(route), other.goto(route)])
      await Promise.all([liveRoomAttached(page), liveRoomAttached(other)])
      const firstEditor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
      const secondEditor = other.locator('.record-body-blocknote [contenteditable="true"]').first()
      await expect(firstEditor).toContainText(seed)
      await expect(secondEditor).toContainText(seed)
      expect((await firstEditor.innerText()).split(seed)).toHaveLength(2)
      expect((await secondEditor.innerText()).split(seed)).toHaveLength(2)

      await firstEditor.click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.insertText(' First sequential edit.')
      await expect(secondEditor).toContainText('First sequential edit.')
      for (const participant of [page, other]) {
        await expect(participant.getByTestId('data-editor-save-status'), JSON.stringify(liveErrors)).toHaveText('Saved')
      }

      await firstEditor.click()
      await page.keyboard.press('ControlOrMeta+End')
      await secondEditor.click()
      await other.keyboard.press('ControlOrMeta+End')
      await Promise.all([
        page.keyboard.insertText(' Aoi contribution.'),
        other.keyboard.insertText(' Ren contribution.'),
      ])
      for (const editor of [firstEditor, secondEditor]) {
        await expect(editor).toContainText('Aoi contribution.')
        await expect(editor).toContainText('Ren contribution.')
        const text = await editor.innerText()
        expect(text.split('Aoi contribution.')).toHaveLength(2)
        expect(text.split('Ren contribution.')).toHaveLength(2)
      }
      await expect.poll(async () => {
        const state = await (await page.request.get(`${api}/__e2e/state`)).json()
        return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
          .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value[format] as string
      }).toContain('Aoi contribution.')
      await expect.poll(async () => {
        const state = await (await page.request.get(`${api}/__e2e/state`)).json()
        return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
          .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value[format] as string
      }).toContain('Ren contribution.')

      if (format === 'richText') {
        const childId = 'data_00000000000000000000000001'
        const childTitle = 'Shared child page'
        const childHref = `/quantum-box/photon-core/data/${childId}`
        const created = await page.request.put(`${api}/v1beta/repos${childHref}/upsert`, {
          data: { name: childTitle, property_data: [] },
        })
        expect(created.status()).toBe(201)
        const sidebar = page.getByTestId('side-nav')
        await sidebar.getByRole('button', { name: 'Pages in quantum-box/photon-core' }).click()
        await sidebar.getByRole('button', { name: `Menu for ${childTitle}` }).click()
        await page.getByRole('menuitem', { name: 'Choose destination…' }).click()
        await sidebar.getByRole('button', { name: 'Prepare release notes', exact: true }).click()
        for (const participant of [page, other]) {
          await expect(participant.locator('.library-child-page-link').filter({ hasText: childTitle }))
            .toHaveAttribute('href', childHref)
        }
        await expect(sidebar.getByText(`Moved ${childTitle} under Prepare release notes.`, { exact: true })).toBeAttached()
      }

      // The generic relay (/ws) admits no one without a ticket, so the data
      // editor's room name cannot be used to open anything there either.
      const exchange = await page.request.post(`${live}/live/session`, {
        headers: { Origin: 'http://127.0.0.1:5187', Authorization: 'Bearer dev:local' },
        data: { org: 'quantum-box', repo: 'photon-core', data_id: 'seed-data-201', property_id: 'prop-description' },
      })
      expect(exchange.ok()).toBe(true)
      const session = await exchange.json() as { room_id: string }
      const outcome = await page.evaluate((roomId) => new Promise<string>((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:8788/ws?room=${encodeURIComponent(roomId)}`)
        socket.binaryType = 'arraybuffer'
        socket.onmessage = () => { resolve('received'); socket.close() }
        socket.onclose = () => resolve('refused')
      }), session.room_id)
      expect(outcome).toBe('refused')

      await other.reload()
      // This page types again below and then goes offline, so the room has
      // to be carrying its body first.
      await liveRoomAttached(other)
      await expect(other.locator('.record-body-blocknote [contenteditable="true"]').first()).toContainText('Aoi contribution.')
      await expect(other.locator('.record-body-blocknote [contenteditable="true"]').first()).toContainText('Ren contribution.')
      await otherContext.setOffline(true)
      const offline = other.getByTestId('data-editor-save-status')
      await expect(offline).toHaveText('Offline')
      await expect(offline).toHaveAttribute('aria-label', 'Offline — your edits sync when the connection returns')
      await secondEditor.click()
      await other.keyboard.press('ControlOrMeta+End')
      await other.keyboard.insertText(' Offline contribution.')
      await expect(secondEditor).toContainText('Offline contribution.')
      await firstEditor.click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.insertText(' Reconnected contribution.')
      await otherContext.setOffline(false)
      await expect(other.locator('.record-body-blocknote [contenteditable="true"]').first()).toContainText('Reconnected contribution.')
      await expect.poll(async () => {
        const state = await (await page.request.get(`${api}/__e2e/state`)).json()
        return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
          .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value[format] as string
      }).toContain('Reconnected contribution.')
      for (const participant of [page, other]) {
        await expect(participant.getByTestId('data-editor-save-status')).toHaveText('Saved')
      }
      for (const editor of [firstEditor, secondEditor]) {
        await expect(editor).toContainText('Offline contribution.')
        await expect(editor).toContainText('Reconnected contribution.')
      }
      await other.reload()
      await expect(secondEditor).toContainText('Offline contribution.')
      await expect(secondEditor).toContainText('Reconnected contribution.')
      expect(liveErrors).toEqual([])
      await page.screenshot({ path: `test-results/data-editor-live-${format}.png`, fullPage: true })
    } finally {
      try {
        const fixtureState = await page.request.get(`${api}/__e2e/state`, { timeout: 3_000 })
        await test.info().attach('live-fixture-state', {
          body: await fixtureState.body(),
          contentType: 'application/json',
        })
        if (test.info().status !== test.info().expectedStatus) {
          console.log('Live fixture diagnostics:', await fixtureState.text())
        }
      } catch {
        // A timed-out test may already have closed its API context. Preserve
        // the original failure rather than replacing it with diagnostics.
      }
      await otherContext.close()
    }
  })
}

test('a different data record is isolated from the live body', async ({ browser, page }) => {
  const context = await browser.newContext({ storageState: e2eAuthState })
  const other = await context.newPage()
  try {
    await Promise.all([
      page.goto(route),
      other.goto('/quantum-box/photon-core/data/seed-data-202'),
    ])
    await Promise.all([liveRoomAttached(page), liveRoomAttached(other)])
    const editor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
    const otherEditor = other.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(editor).toBeVisible()
    await expect(otherEditor).toBeVisible()
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.insertText(' Only the first record.')
    await expect(editor).toContainText('Only the first record.')
    await expect(otherEditor).not.toContainText('Only the first record.')
    await other.reload()
    await expect(other.locator('.record-body-blocknote [contenteditable="true"]').first()).not.toContainText('Only the first record.')
  } finally {
    await context.close()
  }
})

test('keeps a shared body and a timeline move made in another browser', async ({ page, browser }) => {
  const { start, end } = await openSchedule(page)
  const writer = await browser.newContext({ storageState: otherAuthState })
  const first = ' Notes from the editor.'
  const second = ' The schedule is ready.'
  const complete = seed + first + second
  async function readNote() {
    const state = await (await page.request.get(`${api}/__e2e/state`)).json()
    const note = state.data.find((item: { id: string }) => item.id === scheduleId)
    const value = (key: string) => note.propertyData.find((field: { propertyId: string }) => field.propertyId === key)?.value
    // End can land on BlockNote's trailing paragraph. Compare the entire
    // document in order without depending on markdown's paragraph spacing.
    const text = value('prop-description')?.markdown?.replace(/\s+/g, ' ').trim()
    return { text, start: value(start)?.date, end: value(end)?.date }
  }

  try {
    const other = await writer.newPage()
    await other.goto(route)
    await liveRoomAttached(other)
    const editor = other.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(editor).toContainText(seed)
    await editor.click()
    await other.keyboard.press('ControlOrMeta+End')
    await other.keyboard.insertText(first)
    await expect.poll(async () => (await readNote()).text).toBe(seed + first)

    // This table predates the edit. Its schedule write must omit the stale
    // body, and the next checkpoint must preserve the two new dates.
    const bar = page.getByTestId(`timeline-bar-${scheduleId}`)
    await bar.press('Alt+ArrowRight')
    await expect(bar).toHaveAccessibleName(/Dec 11, 2026.*Dec 15, 2026/)
    await expect.poll(readNote).toEqual({
      text: seed + first, start: '2026-12-11', end: '2026-12-15',
    })
    await editor.click()
    await other.keyboard.press('ControlOrMeta+End')
    await other.keyboard.insertText(second)
    await expect.poll(readNote).toEqual({
      text: complete, start: '2026-12-11', end: '2026-12-15',
    })
    await other.reload()
    await liveRoomAttached(other)
    await expect(editor).toHaveText(complete, { useInnerText: true })
    await page.reload()
    await expect(bar).toHaveAccessibleName(/Dec 11, 2026.*Dec 15, 2026/)
  } finally {
    await writer.close()
  }
})

test('editing a normal property preserves the body and allows the next shared checkpoint', async ({ page }) => {
  await page.goto(route)
  await liveRoomAttached(page)
  const editor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
  await expect(editor).toContainText(seed)
  await page.getByTestId('library-editable-cell-prop-assignee').click()
  const input = page.getByTestId('library-editable-input-prop-assignee')
  await input.fill('Aoi')
  await input.press('Enter')
  await expect.poll(async () => {
    const state = await (await page.request.get(`${api}/__e2e/state`)).json()
    return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
      .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-assignee')?.value.string
  }).toBe('Aoi')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText(' Body after property change.')
  await expect.poll(async () => {
    const state = await (await page.request.get(`${api}/__e2e/state`)).json()
    return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
      .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value.markdown
  }).toContain('Body after property change.')
  await page.reload()
  await expect(page.getByTestId('library-editable-cell-prop-assignee')).toHaveText('Aoi')
  await expect(page.locator('.record-body-blocknote [contenteditable="true"]').first()).toContainText('Body after property change.')
})

for (const format of ['markdown', 'richText'] as const) {
  test(`refreshes an idle ${format} room from an externally changed canonical body`, async ({ browser, page }) => {
    const externalBodyText = 'External canonical body after the room was idle.'
    const previousContribution = ' Saved before the room became idle.'
    const recoveryContribution = ' Recovery contribution after reopening.'
    const richTextValue = (text: string) => JSON.stringify([{
      type: 'paragraph',
      content: [{ type: 'text', text, styles: {} }],
    }])
    const canonicalBody = async (): Promise<string> => {
      const state = await (await page.request.get(`${api}/__e2e/state`)).json()
      return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
        .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value[format] as string
    }

    if (format === 'richText') {
      const property = await page.request.post(`${api}/v1/graphql`, {
        data: {
          query: 'mutation LibraryClientUpdateRepositoryProperty { updateProperty { id } }',
          variables: {
            id: 'prop-description',
            input: {
              orgUsername: 'quantum-box',
              repoUsername: 'photon-core',
              propertyName: 'Body',
              propertyType: 'RichText',
            },
          },
        },
      })
      expect(property.ok()).toBe(true)
      const initialBody = await page.request.post(`${api}/v1/graphql`, {
        data: {
          query: 'mutation LibraryClientUpdateData { updateData { id } }',
          variables: {
            input: {
              orgUsername: 'quantum-box',
              repoUsername: 'photon-core',
              dataId: 'seed-data-201',
              propertyData: [{ propertyId: 'prop-description', value: { richText: richTextValue(seed) } }],
            },
          },
        },
      })
      expect(initialBody.ok()).toBe(true)
    }

    const initialContext = await browser.newContext({ storageState: e2eAuthState })
    try {
      const initialPage = await initialContext.newPage()
      await initialPage.goto(route)
      await liveRoomAttached(initialPage)
      const initialEditor = initialPage.locator('.record-body-blocknote [contenteditable="true"]').first()
      await expect(initialEditor).toContainText(seed)
      await initialEditor.click()
      await initialPage.keyboard.press('ControlOrMeta+End')
      await initialPage.keyboard.insertText(previousContribution)
      await expect.poll(canonicalBody).toContain(previousContribution.trim())
    } finally {
      // The external write below must happen after every participant has left
      // so the next authorization exercises the worker's idle-room recovery.
      await initialContext.close()
    }

    const externalUpdate = await page.request.post(`${api}/v1/graphql`, {
      data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: {
          input: {
            orgUsername: 'quantum-box',
            repoUsername: 'photon-core',
            dataId: 'seed-data-201',
            propertyData: [{
              propertyId: 'prop-description',
              value: format === 'markdown'
                ? { markdown: externalBodyText }
                : { richText: richTextValue(externalBodyText) },
            }],
          },
        },
      },
    })
    expect(externalUpdate.ok()).toBe(true)
    await expect.poll(canonicalBody).toContain(externalBodyText)

    const reopenedContext = await browser.newContext({ storageState: e2eAuthState })
    try {
      const reopenedPage = await reopenedContext.newPage()
      await reopenedPage.goto(route)
      await liveRoomAttached(reopenedPage)
      const reopenedEditor = reopenedPage.locator('.record-body-blocknote [contenteditable="true"]').first()
      await expect(reopenedEditor).toContainText(externalBodyText)
      await expect(reopenedEditor).not.toContainText(previousContribution.trim())
      await reopenedEditor.click()
      await reopenedPage.keyboard.press('ControlOrMeta+End')
      await reopenedPage.keyboard.insertText(recoveryContribution)
      await expect.poll(canonicalBody).toContain(recoveryContribution.trim())
      await expect(reopenedPage.getByTestId('data-editor-save-status')).toHaveText('Saved')

      const nextContext = await browser.newContext({ storageState: otherAuthState })
      try {
        const nextPage = await nextContext.newPage()
        await nextPage.goto(route)
        await liveRoomAttached(nextPage)
        const nextEditor = nextPage.locator('.record-body-blocknote [contenteditable="true"]').first()
        await expect(nextEditor).toContainText(externalBodyText)
        await expect(nextEditor).toContainText(recoveryContribution.trim())

        const existingParticipantContribution = ' Existing participant next edit.'
        const newParticipantContribution = ' New participant next edit.'
        await reopenedEditor.click()
        await reopenedPage.keyboard.press('ControlOrMeta+End')
        await nextEditor.click()
        await nextPage.keyboard.press('ControlOrMeta+End')
        await Promise.all([
          reopenedPage.keyboard.insertText(existingParticipantContribution),
          nextPage.keyboard.insertText(newParticipantContribution),
        ])
        for (const editor of [reopenedEditor, nextEditor]) {
          await expect(editor).toContainText(existingParticipantContribution.trim())
          await expect(editor).toContainText(newParticipantContribution.trim())
        }
        await expect.poll(canonicalBody).toContain(existingParticipantContribution.trim())
        await expect.poll(canonicalBody).toContain(newParticipantContribution.trim())
      } finally {
        await nextContext.close()
      }
    } finally {
      await reopenedContext.close()
    }
  })
}

test('does not merge a retained offline document into a replacement room', async ({ browser, page }) => {
  const initialText = ' Saved before going offline.'
  const externalText = 'Replacement canonical body created while the first participant was offline.'
  const oldContext = await browser.newContext({ storageState: e2eAuthState })
  const freshContext = await browser.newContext({ storageState: otherAuthState })
  const canonicalBody = async (): Promise<string> => {
    const state = await (await page.request.get(`${api}/__e2e/state`)).json()
    return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
      .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value.markdown
  }
  try {
    const oldPage = await oldContext.newPage()
    await oldPage.goto(route)
    await liveRoomAttached(oldPage)
    const oldEditor = oldPage.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(oldEditor).toContainText(seed)
    await oldEditor.click()
    await oldPage.keyboard.press('ControlOrMeta+End')
    await oldPage.keyboard.insertText(initialText)
    await expect.poll(canonicalBody).toContain(initialText.trim())
    await expect(oldPage.getByTestId('data-editor-save-status')).toHaveText('Saved')
    await oldContext.setOffline(true)
    const offline = oldPage.getByTestId('data-editor-save-status')
    await expect(offline).toHaveText('Offline')
    await expect(offline).toHaveAttribute('aria-label', 'Offline — your edits sync when the connection returns')
    await oldEditor.click()
    await oldPage.keyboard.press('ControlOrMeta+End')
    await oldPage.keyboard.insertText(' Retained offline draft.')

    const update = await page.request.post(`${api}/v1/graphql`, {
      data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: { input: {
          orgUsername: 'quantum-box', repoUsername: 'photon-core', dataId: 'seed-data-201',
          propertyData: [{ propertyId: 'prop-description', value: { markdown: externalText } }],
        } },
      },
    })
    expect(update.ok()).toBe(true)
    const freshPage = await freshContext.newPage()
    await freshPage.goto(route)
    await liveRoomAttached(freshPage)
    const freshEditor = freshPage.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(freshEditor).toContainText(externalText)
    await oldContext.setOffline(false)
    await expect(oldPage.getByTestId('data-editor-live-status')).toHaveText('Shared editing stopped after a conflicting change. This text isn’t saved yet. It will be saved the next time you edit it')
    await expect(oldPage.getByTestId('data-editor-save-status')).toHaveText('Unsaved')
    await expect(oldPage.locator('.record-body-blocknote')).toContainText(initialText.trim())
    await expect(oldPage.locator('.record-body-blocknote')).toContainText('Retained offline draft.')
    await expect(oldPage.locator('.record-body-blocknote')).not.toContainText(externalText)
    // A conflicted room stops carrying the body, but it does not take the
    // editor with it: the retained draft stays on screen and editable, and
    // saves through the ordinary REST body from here on.
    await expect(oldPage.locator('.record-body-blocknote')).toHaveAttribute('data-live-collab', 'off')
    await expect(oldPage.locator('.record-body-blocknote [contenteditable="true"]')).toHaveCount(1)
    await freshEditor.click()
    await freshPage.keyboard.press('ControlOrMeta+End')
    await freshPage.keyboard.insertText(' Fresh room stays writable.')
    await expect.poll(canonicalBody).toContain('Fresh room stays writable.')
    expect(await canonicalBody()).not.toContain(initialText.trim())
  } finally {
    await oldContext.close()
    await freshContext.close()
  }
})

test('keeps recovering when an external write restores an earlier body', async ({ browser, page }) => {
  const initialContext = await browser.newContext({ storageState: e2eAuthState })
  const initialPage = await initialContext.newPage()
  await initialPage.goto(route)
  await expect(initialPage.locator('.record-body-blocknote [contenteditable="true"]').first()).toContainText(seed)
  // The body is on screen before the room answers, so the text above no longer
  // proves this page ever joined. Wait for the room itself: the whole point of
  // this page is to leave a durable room behind for the external write below.
  await liveRoomAttached(initialPage)
  await initialContext.close()
  for (const [index, body] of ['External body A.', 'External body B.', 'External body A.'].entries()) {
    const result = await page.request.post(`${api}/v1/graphql`, {
      data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: { input: {
          orgUsername: 'quantum-box', repoUsername: 'photon-core', dataId: 'seed-data-201',
          propertyData: [{ propertyId: 'prop-description', value: { markdown: body } }],
        } },
      },
    })
    expect(result.ok()).toBe(true)
    const context = await browser.newContext({ storageState: e2eAuthState })
    try {
      const participant = await context.newPage()
      await participant.goto(route)
      await liveRoomAttached(participant)
      const editor = participant.locator('.record-body-blocknote [contenteditable="true"]').first()
      await expect(editor).toContainText(body)
      await expect(editor).not.toContainText('Cycle edit')
      await editor.click()
      await participant.keyboard.press('ControlOrMeta+End')
      await participant.keyboard.insertText(` Cycle edit ${index}.`)
      await expect(participant.getByTestId('data-editor-save-status')).toHaveText('Saved')
    } finally {
      await context.close()
    }
  }
})

test('an edit typed before the room answers reaches a participant already in it', async ({ browser, page }) => {
  const early = ' Typed before the room answered.'
  const otherContext = await browser.newContext({ storageState: otherAuthState })
  const canonicalBody = async (): Promise<string> => {
    const state = await (await page.request.get(`${api}/__e2e/state`)).json()
    return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
      .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value.markdown
  }
  try {
    const other = await otherContext.newPage()
    await other.goto(route)
    await liveRoomAttached(other)
    const otherEditor = other.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(otherEditor).toContainText(seed)

    // Hold this page's room until it has typed -- what anyone who opens a
    // record and starts typing straight away does before the room answers.
    let releaseRoom = () => {}
    const roomHeld = new Promise<void>((resolve) => {
      releaseRoom = resolve
    })
    await page.route('**/live/session', async (route) => {
      await roomHeld
      await route.continue()
    })
    await page.goto(route)
    const editor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(editor).toContainText(seed)
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.insertText(early)
    await expect(editor).toContainText(early.trim())
    await expect(page.locator('.record-body-blocknote')).not.toHaveAttribute('data-live-collab', 'on')
    releaseRoom()

    // The room answers after the keystroke, and the page still joins it,
    // bringing the early edit with it instead of saving around the room.
    await liveRoomAttached(page)
    await expect(otherEditor).toContainText(early.trim())
    await expect(other.locator('.record-body-blocknote')).toHaveAttribute('data-live-collab', 'on')
    expect((await editor.innerText()).split(seed)).toHaveLength(2)
    expect((await otherEditor.innerText()).split(early.trim())).toHaveLength(2)

    await otherEditor.click()
    await other.keyboard.press('ControlOrMeta+End')
    await other.keyboard.insertText(' Reply from the room.')
    await expect(editor).toContainText('Reply from the room.')
    await expect.poll(canonicalBody).toContain('Reply from the room.')
    expect(await canonicalBody()).toContain(early.trim())
    for (const participant of [page, other]) {
      await expect(participant.getByTestId('data-editor-save-status')).toHaveText('Saved')
    }
  } finally {
    await otherContext.close()
  }
})

test('an edit typed before the room answers can still be undone after joining', async ({ page }) => {
  const early = ' Typed before the room answered.'
  let releaseRoom = () => {}
  const roomHeld = new Promise<void>((resolve) => {
    releaseRoom = resolve
  })
  await page.route('**/live/session', async (route) => {
    await roomHeld
    await route.continue()
  })
  await page.goto(route)
  const editor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
  await expect(editor).toContainText(seed)
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.insertText(early)
  await expect(editor).toContainText(early.trim())
  releaseRoom()

  // Joining switches the editor onto the room's document and undo history;
  // the typing it carried in is still this person's to undo.
  await liveRoomAttached(page)
  await expect(editor).toContainText(early.trim())
  await editor.click()
  // The editor's shortcut follows the platform the page reports.
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform))
  await page.keyboard.press(mac ? 'Meta+z' : 'Control+z')
  await expect(editor).not.toContainText(early.trim())
  await expect(editor).toContainText(seed)
})

test('a participant is moved onto the new body when an ordinary save replaces it', async ({ browser, page }) => {
  const replacement = 'Replaced by an ordinary save.'
  const otherContext = await browser.newContext({ storageState: otherAuthState })
  try {
    await page.goto(route)
    await liveRoomAttached(page)
    const editor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(editor).toContainText(seed)

    // Anything that saves the body outside the room: another client, the
    // API, MCP, a sync. The next session sees the newer canonical body.
    const update = await page.request.post(`${api}/v1/graphql`, {
      data: {
        query: 'mutation LibraryClientUpdateData { updateData { id } }',
        variables: { input: {
          orgUsername: 'quantum-box', repoUsername: 'photon-core', dataId: 'seed-data-201',
          propertyData: [{ propertyId: 'prop-description', value: { markdown: replacement } }],
        } },
      },
    })
    expect(update.ok()).toBe(true)
    const other = await otherContext.newPage()
    await other.goto(route)
    await liveRoomAttached(other)
    const otherEditor = other.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(otherEditor).toContainText(replacement)

    // The page that was idle in the replaced room follows the body into the
    // new one instead of being stranded outside it.
    await expect(editor).toContainText(replacement)
    await expect(editor).not.toContainText(seed)
    await liveRoomAttached(page)
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.insertText(' Still shared.')
    await expect(otherEditor).toContainText('Still shared.')
  } finally {
    await otherContext.close()
  }
})

test('an edit typed before the room answers is merged with what the room gained meanwhile', async ({ browser, page }) => {
  const early = ' Typed before the room answered.'
  const meanwhile = 'Written in the room meanwhile.'
  const otherContext = await browser.newContext({ storageState: otherAuthState })
  const canonicalBody = async (): Promise<string> => {
    const state = await (await page.request.get(`${api}/__e2e/state`)).json()
    return state.data.find((item: { id: string }) => item.id === 'seed-data-201')
      .propertyData.find((entry: { propertyId: string }) => entry.propertyId === 'prop-description').value.markdown
  }
  try {
    const other = await otherContext.newPage()
    await other.goto(route)
    await liveRoomAttached(other)
    const otherEditor = other.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(otherEditor).toContainText(seed)

    let releaseRoom = () => {}
    const roomHeld = new Promise<void>((resolve) => {
      releaseRoom = resolve
    })
    await page.route('**/live/session', async (route) => {
      await roomHeld
      await route.continue()
    })
    await page.goto(route)
    const editor = page.locator('.record-body-blocknote [contenteditable="true"]').first()
    await expect(editor).toContainText(seed)
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.insertText(early)

    // While this page waits for its room, the room gains a new paragraph.
    await otherEditor.click()
    await other.keyboard.press('ControlOrMeta+End')
    await other.keyboard.press('Enter')
    await other.keyboard.insertText(meanwhile)
    await expect.poll(canonicalBody).toContain(meanwhile)
    releaseRoom()

    // Both survive, on both pages and in the saved body; nothing is doubled.
    await liveRoomAttached(page)
    for (const target of [editor, otherEditor]) {
      await expect(target).toContainText(early.trim())
      await expect(target).toContainText(meanwhile)
      expect((await target.innerText()).split(meanwhile)).toHaveLength(2)
    }
    await expect.poll(canonicalBody).toContain(early.trim())
    expect(await canonicalBody()).toContain(meanwhile)
    await expect(other.locator('.record-body-blocknote')).toHaveAttribute('data-live-collab', 'on')
  } finally {
    await otherContext.close()
  }
})
