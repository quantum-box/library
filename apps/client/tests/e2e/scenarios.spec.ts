import type { Locator } from '@playwright/test'
import type { Scenario } from '../../src/lib/scenariosApi'
import { expect, test } from './test-fixtures'

test.use({ locale: 'ja-JP' })

// Compare the rendered curve endpoints and controls in the same coordinate
// space. At phone widths one curve feeds the shared rail beside the cards.
async function expectConnectedBranches(timeline: Locator, stacked: boolean) {
  const { cards, gaps } = await timeline.evaluate((root, vertical) => {
    const point = root.querySelector('.scenario-point[aria-pressed="true"] i')!.getBoundingClientRect()
    const cards = root.querySelectorAll('.scenario-outcome')
    const paths = Array.from(root.querySelectorAll<SVGPathElement>('.scenario-fork > svg > path'))
      .filter((path) => path.ownerSVGElement!.getBoundingClientRect().height > 0)
    const gaps = paths.map((path, i) => {
      const matrix = path.getScreenCTM()!
      const start = path.getPointAtLength(0).matrixTransform(matrix)
      const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix)
      const card = cards[i].getBoundingClientRect()
      const targetX = vertical
        ? cards[i].querySelector('.scenario-join')!.getBoundingClientRect().left
        : card.left + card.width / 2
      return {
        origin: Math.hypot(start.x - point.left - point.width / 2, start.y - point.top - point.height / 2),
        target: Math.hypot(end.x - targetX, end.y - card.top),
      }
    })
    return { cards: cards.length, gaps }
  }, stacked)
  expect(gaps).toHaveLength(stacked ? 1 : cards)
  for (const gap of gaps) {
    expect(gap.origin).toBeLessThan(2)
    expect(gap.target).toBeLessThan(2)
  }
}

for (const width of [390, 1440]) {
  test(`try hiring plans without writing to a repository at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 })
    const writes: string[] = []
    await page.route('**/v1beta/repos/quantum-box/photon-core/scenarios**', async (route) => {
      const request = route.request()
      if (request.method() !== 'GET') writes.push(request.url())
      await route.fulfill({ json: { items: [], next: null } })
    })
    await page.goto('/quantum-box/photon-core/scenarios')
    const example = page.getByRole('region', { name: /予算.*12人を採用/ })
    await expect(example).toBeVisible()
    const result = example.getByRole('status')
    await expect(result).toContainText('予算を1,200万円超えます')
    await example.getByRole('button', { name: /6月に12人/ }).click()
    await expect(result).toContainText('すべての条件を満たす')
    await example.getByRole('checkbox', { name: '4月に最低8人' }).check()
    await expect(result).toContainText('4月に人が足りません')
    await example.getByRole('button', { name: /4月に8人、10月に4人/ }).click()
    await expect(result).toContainText('すべての条件を満たす')
    await expect(result).toContainText('1,200万円')
    await expect(example.getByRole('button', { name: /4月に8人、10月に4人/ })).toHaveAttribute('aria-pressed', 'true')
    await page.screenshot({ path: info.outputPath('hiring.png'), animations: 'disabled' })
    await example.getByRole('button', { name: 'この案をもとに設定する' }).click()
    await expect(page.getByRole('checkbox', { name: '4月に最低8人' })).toBeChecked()
    await expect(page.getByRole('button', { name: '承認を依頼' })).toBeDisabled()
    await expect(page.getByText(/4月入社 8 人.*10月入社 4 人/)).toBeVisible()
    await page.screenshot({ path: info.outputPath('rules.png'), animations: 'disabled' })
    expect(writes).toEqual([])
  })
}

test.describe('public hiring example', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('the example does not make repository scenarios public', async ({ page }) => {
    await page.goto('/scenarios/')
    await expect(page.getByRole('region', { name: /予算.*12人を採用/ })).toBeVisible()
    await page.goto('/quantum-box/photon-core/scenarios')
    await expect(page.getByLabel('メールアドレスまたはユーザー名')).toBeVisible()
    await expect(page.getByRole('region', { name: /予算.*12人を採用/ })).toHaveCount(0)
  })

  for (const width of [390, 1440]) {
    test(`compares monthly staffing without sign-in or a repository at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 })
      const calls: string[] = []
      await page.route(/\/(v1beta|v1\/graphql)\b/, async (route) => {
        calls.push(route.request().url())
        await route.abort()
      })
      await page.goto('/scenarios')
      const example = page.getByRole('region', { name: /予算.*12人を採用/ })
      const months = example.getByRole('listitem')
      await expect(months).toHaveCount(12)
      await expect(example.getByRole('button', { name: 'この案をもとに設定する' })).toHaveCount(0)
      await example.getByRole('button', { name: /6月に12人/ }).click()
      await expect(months.nth(0)).toHaveText('4月0')
      await expect(months.nth(1)).toHaveText('5月0')
      await expect(months.nth(2)).toHaveText('6月12')
      const february = example.getByRole('button', { name: /2月1日/ })
      const march = example.getByRole('button', { name: /3月1日/ })
      const condition = example.getByRole('checkbox', { name: '4月に最低8人' })
      await expect(february).toHaveAttribute('aria-pressed', 'true')
      await march.press('Enter')
      await expect(march).toHaveAttribute('aria-pressed', 'true')
      await expect(condition).toBeChecked()
      await expect(example.getByRole('button', { name: /6月に12人/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(example.getByRole('status')).toContainText('4月に人が足りません')
      await page.screenshot({ path: info.outputPath('june.png'), animations: 'disabled' })
      await february.click()
      await expect(condition).not.toBeChecked()
      await expect(example.getByRole('status')).toContainText('すべての条件を満たす')
      await condition.check()
      await expect(march).toHaveAttribute('aria-pressed', 'true')
      await example.getByRole('button', { name: /4月に8人、10月に4人/ }).click()
      await expect(example.getByRole('status')).toContainText('すべての条件を満たす')
      await expect(months.nth(0)).toHaveText('4月8')
      await expect(months.nth(5)).toHaveText('9月8')
      await expect(months.nth(6)).toHaveText('10月12')
      await expect(months.last()).toHaveText('3月12')
      await page.screenshot({ path: info.outputPath('split.png'), animations: 'disabled' })
      await page.getByRole('button', { name: 'リセット' }).click()
      await expect(example.getByRole('checkbox')).not.toBeChecked()
      await expect(example.getByRole('status')).toContainText('予算を1,200万円超えます')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      expect(calls).toEqual([])
    })
  }
})

function voyage(id: string, title: string, base: number, boats: number, version: number | null = null): Scenario {
  const minimum = (version ?? base) === 1 ? 2 : 3
  const passed = boats >= minimum
  const effectiveOn = version === 1 ? '2026-07-03' : version === 2 ? '2026-07-06' : '2026-07-18'
  const values = { boats: String(boats) }
  return {
    summary: {
      id: `trip-${id}`,
      sequenceId: Number(id),
      kind: version ? 'policy' : 'plan',
      model: 'stargazing',
      title,
      base,
      version,
      effectiveOn,
      createdAt: `${effectiveOn}T02:00:00Z`,
      createdBy: 'sora',
      reviewedAt: version ? `${effectiveOn}T03:00:00Z` : null,
      reviewedBy: version ? 'umi' : null,
      reviewNote: null,
      reason: '星見島の観測会に向かう参加者全員が、日没までに島に着けるようにします。',
      passed,
    },
    snapshot: {
      policy: {
        name: '星見島の観測会',
        inputs: [{ key: 'boats', label: '船の便数', unit: '便', kind: 'variable', integer: true }],
        formulas: [],
        constraints: [{ label: '参加者全員の座席を確保', metric: 'boats', operator: 'gte', limit: String(minimum) }],
        recordIds: [],
      },
      inputs: values,
      records: [],
      result: { values, errors: {}, dependencies: {}, findings: [{ actual: values.boats, passed }], passed },
    },
  }
}

for (const width of [390, 1440]) {
  test(`follows saved plans from their effective revision at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 960 })
    const rows = [
      voyage('6', '夕方に1便を追加', 2, 3),
      voyage('5', '当初の2便で運航', 2, 2),
      voyage('4', '昼と夕方に1便ずつ追加', 2, 4),
      voyage('3', '参加者が60人に増加', 1, 2, 2),
      voyage('2', '定期便を2便確保', 1, 2),
      voyage('1', '参加者40人で計画', 0, 2, 1),
    ]
    const writes: string[] = []
    const simulations: number[] = []
    await page.route('**/v1beta/repos/quantum-box/photon-core/scenarios**', async (route) => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
      if (pathname.endsWith('/simulate')) {
        const { base, values } = request.postDataJSON()
        simulations.push(base)
        return route.fulfill({ json: voyage('7', '試算', base, Number(values.boats)).snapshot.result })
      }
      if (request.method() !== 'GET') writes.push(pathname)
      const detail = rows.find((row) => pathname.endsWith('/' + row.summary.id))
      if (detail) return route.fulfill({ json: detail })
      const version = searchParams.has('latest') ? 2 : Number(searchParams.get('version'))
      const items = rows.map((row) => row.summary).filter((row) => !version || row.version === version)
      await route.fulfill({ json: { items, next: null } })
    })
    await page.goto('/quantum-box/photon-core/scenarios')
    const timeline = page.getByRole('region', { name: '時間軸と分岐' })
    const plans = timeline.getByRole('group', { name: 'この時点からの案' })
    const old = timeline.getByRole('button', { name: /参加者40人で計画/ })
    const latest = timeline.getByRole('button', { name: /参加者が60人に増加/ })
    await expect(latest).toHaveAttribute('aria-pressed', 'true')
    await expect(plans.getByRole('button')).toHaveCount(4)
    await expect(plans.getByRole('button', { name: /夕方に1便を追加/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(plans).not.toContainText('定期便を2便確保')
    await expectConnectedBranches(timeline, width === 390)
    expect(await timeline.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(4)
    await page.screenshot({ path: info.outputPath('timeline.png'), animations: 'disabled' })
    const original = plans.getByRole('button', { name: /当初の2便で運航/ })
    await original.press('Enter')
    await expect(page.getByRole('heading', { name: '当初の2便で運航' })).toBeVisible()
    await expect(original).toBeFocused()
    await expect(latest).toHaveAttribute('aria-pressed', 'true')
    await expect(page).toHaveURL(/revision=trip-5/)
    await old.press('Space')
    await expect(old).toHaveAttribute('aria-pressed', 'true')
    await expect(old).toBeFocused()
    await expect(plans.getByRole('button')).toHaveCount(2)
    await expect(plans).toContainText('定期便を2便確保')
    await expect(plans).not.toContainText('当初の2便で運航')
    await expectConnectedBranches(timeline, width === 390)
    await page.screenshot({ path: info.outputPath('earlier.png'), animations: 'disabled' })
    await plans.getByRole('button', { name: '別案を試す' }).click()
    await expect(page.getByRole('alert')).toContainText('新しい版があります')
    await page.getByLabel('理由', { exact: true }).fill('過去の条件で試算')
    await expect.poll(() => simulations).toContain(1)
    await expect(page.getByRole('button', { name: '承認を依頼' })).toBeDisabled()
    await page.getByRole('button', { name: 'キャンセル' }).first().click()
    await latest.click()
    await expect(latest).toHaveAttribute('aria-pressed', 'true')
    await plans.getByRole('button', { name: '別案を試す' }).click()
    await page.getByLabel('船の便数 · 便').fill('3')
    await page.getByLabel('理由', { exact: true }).fill('60人分の座席を確保')
    await expect.poll(() => simulations).toContain(2)
    await expect(page.getByRole('button', { name: '承認を依頼' })).toBeEnabled()
    expect(writes).toEqual([])
  })
}
