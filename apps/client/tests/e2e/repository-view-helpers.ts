import { expect, type Page } from '@playwright/test'

export const data = '/quantum-box/photon-core/data'
export const api = 'http://127.0.0.1:50063/v1/graphql'
const repo = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
export const id = 'seed-data-201'

export async function addView(page: Page, type: 'timeline' | 'board' | 'list') {
  await page.getByTestId('add-view').click()
  await page.getByTestId(`new-${type}-view`).click()
}

async function addDates(page: Page) {
  async function property(propertyName: string) {
    const result = await page.request.post(api, { data: {
      query: 'mutation LibraryClientAddRepositoryProperty { addProperty { id } }',
      variables: { input: { ...repo, propertyName, propertyType: 'DATE' } },
    } })
    return (await result.json()).data.addProperty.id as string
  }
  const start = await property('Start')
  const end = await property('End')
  await page.request.post(api, { data: {
    query: 'mutation LibraryClientUpdateData { updateData { id } }',
    variables: { input: { ...repo, dataId: id, dataName: 'Prepare release notes', propertyData: [
      { propertyId: start, value: { date: '2026-12-10' } },
      { propertyId: end, value: { date: '2026-12-14' } },
    ] } },
  } })
  return { start, end }
}

export async function openSchedule(page: Page) {
  const { start, end } = await addDates(page)
  await page.goto(data)
  await addView(page, 'timeline')
  await page.getByTestId('timeline-dates').click()
  await page.getByTestId('timeline-start-property').selectOption(`property:${start}`)
  await expect(page.getByTestId('new-timeline-view')).toHaveCount(0)
  await expect(page.getByTestId('timeline-start-property')).toBeFocused()
  await page.getByTestId('timeline-end-property').selectOption(end)
  await page.keyboard.press('Escape')
  await page.getByTestId('save-view').click()
  await expect(page.getByTestId('save-view')).toHaveCount(0)
  return { start, end }
}
