import type { Locator } from '@playwright/test'
import type { NewScenarioBranch, Scenario, ScenarioBranch } from '../../src/lib/scenariosApi'
import { expect, test } from './test-fixtures'

test.use({ locale: 'ja-JP' })

// Verify the path and each branch at their rendered positions, including
// offscreen points in the phone layout and cards with wrapped labels.
async function expectConnectedBranches(timeline: Locator, vertical: boolean) {
  const { offsets, plans, stages } = await timeline.evaluate((root, stacked) => {
    const stages = Array.from(root.querySelectorAll('.decision-stage'))
    const offsets: number[] = []
    const centre = (stage: Element) => {
      const dot = stage.querySelector('.decision-dot')!.getBoundingClientRect()
      return { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 }
    }
    for (const [index, stage] of stages.entries()) {
      const start = centre(stage)
      const next = stages[index + 1]
      if (next) {
        const path = stage.querySelector('.decision-route:not([data-gap])')!.getBoundingClientRect()
        const end = centre(next)
        if (stacked) {
          offsets.push(path.left + path.width / 2 - start.x, path.top - start.y, path.bottom - end.y, start.x - end.x)
        } else {
          offsets.push(path.top + path.height / 2 - start.y, path.left - start.x, path.right - end.x, start.y - end.y)
        }
      }
      for (const plan of stage.querySelectorAll('.decision-plan')) {
        const card = plan.getBoundingClientRect()
        const join = plan.querySelector('.decision-join')!.getBoundingClientRect()
        offsets.push(join.right - card.left, join.bottom - 1 - card.top - card.height / 2)
        const point = stage.querySelector('.decision-point')!
        const rail = getComputedStyle(point, '::after')
        offsets.push(point.getBoundingClientRect().left + parseFloat(rail.left) + parseFloat(rail.width) - join.left - 2)
      }
    }
    return { offsets, plans: root.querySelectorAll('.decision-plan').length, stages: stages.length }
  }, vertical)
  expect(stages).toBeGreaterThan(1)
  expect(plans).toBeGreaterThan(1)
  expect(Math.max(...offsets.map(Math.abs))).toBeLessThan(2)
  expect(await timeline.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(4)
}

const plansFrom = (timeline: Locator, version: number) =>
  timeline.getByRole('group', { name: `この時点からの案 · v${version}`, exact: true })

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
    await example.getByRole('button', { name: /v2 · 6月に12人 · 採用/ }).click()
    await expect(result).toContainText('すべての条件を満たす')
    await example.getByRole('checkbox', { name: '4月に最低8人' }).check()
    await expect(result).toContainText('4月に人が足りません')
    await plansFrom(example, 3).getByRole('button', { name: /4月に8人、10月に4人/ }).click()
    await expect(result).toContainText('すべての条件を満たす')
    await expect(result).toContainText('1,200万円')
    await expect(plansFrom(example, 3).getByRole('button', { name: /4月に8人、10月に4人/ })).toHaveAttribute('aria-pressed', 'true')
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
      await example.getByRole('button', { name: /v2 · 6月に12人 · 採用/ }).click()
      await expect(months.nth(0)).toHaveText('4月0')
      await expect(months.nth(1)).toHaveText('5月0')
      await expect(months.nth(2)).toHaveText('6月12')
      const february = example.getByRole('button', { name: /2月1日/ })
      const march = example.getByRole('button', { name: /3月1日/ })
      const condition = example.getByRole('checkbox', { name: '4月に最低8人' })
      const adopted = example.getByRole('button', { name: /v2 · 6月に12人 · 採用/ })
      const earlier = plansFrom(example, 1).getByRole('button', { name: /4月に8人、10月に4人/ })
      await expect(adopted).toHaveAttribute('aria-pressed', 'true')
      await expect(earlier).toContainText('見送り')
      const timeline = example.getByRole('region', { name: '時間軸と分岐' })
      await expectConnectedBranches(timeline, width === 390)
      await march.press('Enter')
      await expect(march).toHaveAttribute('aria-pressed', 'true')
      await expect(condition).toBeChecked()
      await expect(plansFrom(example, 3).getByRole('button', { name: /6月に12人/ })).toHaveAttribute('aria-pressed', 'true')
      await expect(example.getByRole('status')).toContainText('4月に人が足りません')
      const adopt = example.getByRole('button', { name: 'この案を採用' })
      await expect(adopt).toBeDisabled()
      await page.screenshot({ path: info.outputPath('june.png'), animations: 'disabled' })
      await february.click()
      await expect(condition).not.toBeChecked()
      await expect(example.getByRole('status')).toContainText('すべての条件を満たす')
      await condition.check()
      await expect(march).toHaveAttribute('aria-pressed', 'true')
      await plansFrom(example, 3).getByRole('button', { name: /4月に8人、10月に4人/ }).click()
      await expect(example.getByRole('status')).toContainText('すべての条件を満たす')
      await expect(months.nth(0)).toHaveText('4月8')
      await expect(months.nth(5)).toHaveText('9月8')
      await expect(months.nth(6)).toHaveText('10月12')
      await expect(months.last()).toHaveText('3月12')
      await page.screenshot({ path: info.outputPath('split.png'), animations: 'disabled' })
      await adopt.click()
      const chosen = example.getByRole('button', { name: /v4 · 4月に8人、10月に4人 · 採用/ })
      await expect(chosen).toHaveAttribute('aria-pressed', 'true')
      await expect(chosen).toBeFocused()
      await expect(earlier).toContainText('見送り')
      await expect(adopted).toBeVisible()
      await expect(plansFrom(example, 3)).not.toContainText('4月に8人、10月に4人')
      await expect(plansFrom(example, 4).getByRole('button')).toHaveCount(2)
      await expectConnectedBranches(timeline, width === 390)
      await page.screenshot({ path: info.outputPath('adopted.png'), animations: 'disabled' })
      await plansFrom(example, 4).getByRole('button', { name: /4月に9人、10月に3人/ }).click()
      await expect(example.getByRole('status')).toContainText('予算を300万円超えます')
      await expect(months.first()).toHaveText('4月9')
      await earlier.click()
      await expect(february).toHaveAttribute('aria-pressed', 'true')
      await expect(chosen).toHaveAttribute('aria-pressed', 'false')
      await expect(plansFrom(example, 4)).toContainText('1人不足')
      await page.getByRole('button', { name: 'リセット' }).click()
      await expect(example.getByRole('checkbox')).not.toBeChecked()
      await expect(chosen).toHaveCount(0)
      await expect(adopted).toHaveAttribute('aria-pressed', 'true')
      await expect(example.getByRole('status')).toContainText('すべての条件を満たす')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      expect(calls).toEqual([])
    })
  }
})

test.describe('counterfactual hiring example', () => {
  test.use({ storageState: { cookies: [], origins: [] } })
  test('opens a direct comparison, then goes back to the unchanged example', async ({ page }) => {
    await page.goto('/scenarios?compare=split')
    const view = page.getByRole('region', { name: 'もし採用していたら' })
    await expect(view.getByRole('row').filter({ hasText: '4月入社' }).getByRole('cell').last()).toHaveText('+8')
    await view.getByRole('button', { name: '履歴に戻る' }).click()
    await expect(page).toHaveURL(/\/scenarios$/)
    await expect(page.getByRole('button', { name: /v2 · 6月に12人 · 採用/ })).toHaveAttribute('aria-pressed', 'true')
  })
  for (const width of [390, 1440]) {
    test(`follows a missed choice into a second and third alternative at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 960 })
      const calls: string[] = []
      await page.route(/\/(v1beta|v1\/graphql)\b/, async (route) => {
        calls.push(route.request().url())
        await route.abort()
      })
      await page.goto('/scenarios')
      const explore = page.getByRole('button', { name: 'もし採用していたら' })
      await explore.click()
      const view = page.getByRole('region', { name: 'もし採用していたら' })
      const timeline = view.getByRole('group', { name: '時間軸と分岐' })
      const march = timeline.getByRole('button', { name: /3月1日/ })
      const feb = timeline.getByRole('button', { name: /2月15日/ })
      await expect(feb).toContainText(/2\/2.*2\/2/)
      await expect(march).toContainText(/2\/3.*3\/3/)
      await expect(march).toHaveAttribute('aria-pressed', 'true')
      const row = (name: string) => view.getByRole('row').filter({ hasText: name })
      await expect(row('4月入社').getByRole('cell').last()).toHaveText('+8')
      await expect(row('年間費用').getByRole('cell').last()).toHaveText('0')
      await expect(view).toBeFocused()
      expect(await view.evaluate((root) => root.scrollWidth - root.clientWidth)).toBeLessThanOrEqual(2)
      await page.screenshot({ path: info.outputPath('what-if.png'), fullPage: true, animations: 'disabled' })
      const measure = view.getByLabel('項目', { exact: true })
      await measure.selectOption({ label: '4月入社 · 人' })
      await expect(feb).toContainText(/0 人.*8 人/)
      await expect(march).toContainText(/0 人.*8 人/)
      await measure.selectOption({ label: '満たした条件の数' })
      await expect(march).toContainText(/2\/3.*3\/3/)
      const fork = view.getByRole('button', { name: 'ここから分岐' })
      const add = view.getByRole('button', { name: '分岐を追加' })
      const tree = view.getByRole('group', { name: '仮の案の分岐' })
      await fork.press('Enter')
      await expect(add).toBeDisabled()
      await view.getByRole('button', { name: '4月に9人、10月に3人', exact: true }).click()
      await expect(row('年間費用').getByRole('cell').last()).toHaveText('+3,000,000')
      await add.click()
      await expect(tree.getByRole('button')).toHaveCount(2)
      await fork.click()
      await view.getByRole('button', { name: '4月に8人、10月に3人', exact: true }).click()
      await add.click()
      await expect(tree.getByRole('button')).toHaveCount(3)
      await expect(row('年間費用').getByRole('cell').last()).toHaveText('-3,000,000')
      await expect(row('採用人数').getByRole('cell').last()).toHaveText('-1')
      await page.screenshot({ path: info.outputPath('what-if-tree.png'), fullPage: true, animations: 'disabled' })
      await feb.press('Space')
      await expect(row('年間費用').getByRole('cell').last()).toHaveText('0')
      await expect(row('4月入社').getByRole('cell').last()).toHaveText('+8')
      await tree.getByRole('button', { name: /4月に9人/ }).click()
      await expect(march).toHaveAttribute('aria-pressed', 'true')
      await expect(row('年間費用').getByRole('cell').last()).toHaveText('+3,000,000')
      await view.getByRole('button', { name: '履歴に戻る' }).click()
      await expect(page.getByRole('button', { name: /v2 · 6月に12人 · 採用/ })).toBeVisible()
      await explore.click()
      await expect(tree.getByRole('button')).toHaveCount(3)
      await page.getByRole('button', { name: 'リセット' }).click()
      await explore.click()
      await expect(row('4月入社').getByRole('cell').last()).toHaveText('+8')
      await expect(tree).toHaveCount(0)
      expect(calls).toEqual([])
    })
  }
})

for (const width of [390, 1440]) {
  test(`stores alternative paths separately from approvals and reloads them at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 960 })
    const rejected = voyage('2', '定期船の2便で運航', 1, 2)
    rejected.summary.reviewedAt = '2026-07-05T03:00:00Z'
    rejected.summary.reviewedBy = 'umi'
    rejected.summary.reviewNote = '60人分の座席が足りません。'
    const rows = [
      voyage('6', '予備の1便を確保', 2, 4, 3),
      voyage('4', '夕方に1便を追加', 1, 3, 2),
      rejected,
      voyage('1', '60人で観測会を計画', 0, 2, 1),
    ]
    const branches: ScenarioBranch[] = []
    const writes: NewScenarioBranch[] = []
    const unexpected: string[] = []
    await page.route('**/v1beta/repos/quantum-box/photon-core/scenarios**', async (route) => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
      if (pathname.endsWith('/trip-2/branches')) {
        if (request.method() === 'GET') return route.fulfill({ json: { items: branches, next: null } })
        const input: NewScenarioBranch = request.postDataJSON()
        writes.push(input)
        const { values, ...meta } = input
        const branch = { ...meta, id: 'fork-' + writes.length, variables: { boats: { value: values.boats, unit: '便' } } }
        branches.push(branch)
        return route.fulfill({ json: branch })
      }
      if (pathname.endsWith('/simulate')) {
        const { base, values } = request.postDataJSON()
        if (!/^\d+$/.test(values.boats)) return route.fulfill({ status: 422 })
        return route.fulfill({ json: voyage('7', '試算', base, Number(values.boats)).snapshot.result })
      }
      if (request.method() !== 'GET') unexpected.push(pathname)
      const detail = rows.find((row) => pathname.endsWith('/' + row.summary.id))
      if (detail) return route.fulfill({ json: detail })
      const version = searchParams.has('latest') ? rows[0].summary.version : Number(searchParams.get('version'))
      const items = rows.map((row) => row.summary).filter((row) => !version || row.version === version)
      await route.fulfill({ json: { items, next: null } })
    })
    await page.goto('/quantum-box/photon-core/scenarios?revision=trip-2')
    const open = page.getByRole('button', { name: 'もし採用していたら' })
    const view = page.getByRole('region', { name: 'もし採用していたら' })
    const table = view.getByRole('table')
    const tree = view.getByRole('group', { name: '仮の案の分岐' })
    const add = view.getByRole('button', { name: 'ここから分岐' })
    const save = view.getByRole('button', { name: '分岐を保存' })
    const boats = view.getByLabel('船の便数 · 便')
    const title = view.getByLabel('分岐の名前')
    await open.click()
    await expect(table.getByRole('cell').last()).toHaveText('-2')
    await expect(page.getByRole('button', { name: '承認', exact: true })).toHaveCount(0)
    await view.getByRole('button', { name: /7月6日/ }).click()
    await expect(table.getByRole('cell').last()).toHaveText('-1')
    await add.click()
    await expect(boats).toHaveValue('2')
    await title.fill('昼に1便を追加')
    await boats.fill('-1')
    await expect(view.getByRole('alert')).toBeVisible()
    await expect(save).toBeDisabled()
    await boats.fill('3')
    await expect(table.getByRole('cell').last()).toHaveText('0')
    expect(writes).toEqual([])
    await save.click()
    await expect(tree.getByRole('button')).toHaveCount(2)
    await view.getByRole('button', { name: /7月9日/ }).click()
    await expect(table.getByRole('cell').last()).toHaveText('-1')
    await add.click()
    await expect(boats).toHaveValue('3')
    await title.fill('朝夕にも1便ずつ追加')
    await boats.fill('5')
    await save.click()
    await expect(table.getByRole('cell').last()).toHaveText('+1')
    expect(writes).toEqual([
      { title: '昼に1便を追加', forkVersion: 2, parentId: null, values: { boats: '3' } },
      { title: '朝夕にも1便ずつ追加', forkVersion: 3, parentId: 'fork-1', values: { boats: '5' } },
    ])
    await expect(page).toHaveURL(/compare=fork-2/)
    await page.reload()
    await expect(tree.getByRole('button')).toHaveCount(3)
    await expect(tree.getByRole('button', { name: /朝夕/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(table.getByRole('cell').last()).toHaveText('+1')
    await expect(view.getByRole('group', { name: '時間軸と分岐' })).toContainText('昼に1便を追加')
    await view.getByLabel('項目', { exact: true }).selectOption({ label: '船の便数 · 便' })
    await expect(view.getByRole('button', { name: /7月9日/ })).toContainText(/4 便.*5 便/)
    expect(await view.evaluate((root) => root.scrollWidth - root.clientWidth)).toBeLessThanOrEqual(2)
    await page.screenshot({ path: info.outputPath('alternative-history.png'), animations: 'disabled' })

    // The real timeline keeps advancing even after the alternatives were saved.
    rows.unshift(voyage('10', '最終便を増便', 4, 6, 5), voyage('8', '臨時便を追加', 3, 5, 4))
    await page.reload()
    const last = view.getByRole('button', { name: /7月15日/ })
    await expect(last).toHaveAttribute('aria-pressed', 'true')
    await expect(table.getByRole('cell').last()).toHaveText('-1')
    await view.getByRole('button', { name: /7月6日/ }).click()
    await expect(last).toBeVisible()
    await expect(table.getByRole('cell').last()).toHaveText('0')
    expect(await view.evaluate((root) => root.scrollWidth - root.clientWidth)).toBeLessThanOrEqual(2)
    // Fork at the earlier point while a later descendant is selected.
    // This is a sibling of that descendant, not a change to its past.
    await add.click()
    await expect(boats).toHaveValue('3')
    await title.fill('昼と夜を増便')
    await boats.fill('4')
    await save.click()
    await expect(page).toHaveURL(/compare=fork-3/)
    expect(writes[2]).toEqual({ title: '昼と夜を増便', forkVersion: 2, parentId: 'fork-1', values: { boats: '4' } })
    await expect(tree.getByRole('button')).toHaveCount(4)
    await last.click()
    await expect(table.getByRole('cell').last()).toHaveText('-2')
    await tree.getByRole('button', { name: /朝夕/ }).click()
    await expect(table.getByRole('cell').last()).toHaveText('-1')
    await view.getByRole('button', { name: '履歴に戻る' }).click()
    await expect(page.getByRole('button', { name: /v3 · 予備の1便を確保 · 採用/ })).toBeVisible()
    await expect(page.getByRole('heading', { name: '定期船の2便で運航' })).toBeVisible()
    expect(unexpected).toEqual([])
  })
}

function voyage(id: string, title: string, base: number, boats: number, version: number | null = null): Scenario {
  const minimum = 3
  const passed = boats >= minimum
  const effectiveOn = ['2026-07-18', '2026-07-03', '2026-07-06', '2026-07-09', '2026-07-12', '2026-07-15'][version ?? 0]
  const submitted = version ? effectiveOn : (['', '2026-07-04', '2026-07-07', '2026-07-10'][base] ?? effectiveOn)
  const values = { boats: String(boats) }
  return {
    summary: {
      id: `trip-${id}`,
      sequenceId: Number(id),
      kind: version === 1 ? 'policy' : 'plan',
      model: 'stargazing',
      title,
      base,
      version,
      effectiveOn,
      createdAt: `${submitted}T02:00:00Z`,
      createdBy: 'sora',
      reviewedAt: version ? `${effectiveOn}T03:00:00Z` : null,
      reviewedBy: version ? 'umi' : null,
      reviewNote: version ? '参加者全員が日没までに到着できるよう手配します。' : null,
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
    const rejected = voyage('2', '定期船の2便で運航', 1, 2)
    rejected.summary.reason = '定期船だけで運航費を抑えます。'
    rejected.summary.reviewedAt = '2026-07-05T03:00:00Z'
    rejected.summary.reviewedBy = 'umi'
    rejected.summary.reviewNote = '60人分の座席が足りません。'
    const rows = [
      voyage('8', '朝の臨時便を追加', 3, 5),
      voyage('7', '予備便を取りやめる', 3, 3),
      voyage('6', '予備の1便を確保', 2, 4, 3),
      voyage('5', '3便のまま運航', 2, 3),
      voyage('4', '夕方に1便を追加', 1, 3, 2),
      voyage('3', '昼に1便を追加', 1, 3),
      rejected,
      voyage('1', '60人で観測会を計画', 0, 2, 1),
    ]
    const writes: string[] = []
    const simulations: number[] = []
    const reviews: unknown[] = []
    await page.route('**/v1beta/repos/quantum-box/photon-core/scenarios**', async (route) => {
      const request = route.request()
      const { pathname, searchParams } = new URL(request.url())
      if (pathname.endsWith('/simulate')) {
        const { base, values } = request.postDataJSON()
        simulations.push(base)
        return route.fulfill({ json: voyage('7', '試算', base, Number(values.boats)).snapshot.result })
      }
      if (pathname.endsWith('/review')) {
        const review = request.postDataJSON()
        reviews.push(review)
        const candidate = rows[0]
        if (review.id !== candidate.summary.id || !review.approve) return route.fulfill({ status: 409 })
        candidate.summary.version = 4
        candidate.summary.reviewedBy = 'umi'
        candidate.summary.reviewedAt = '2026-07-11T03:00:00Z'
        candidate.summary.reviewNote = review.note
        return route.fulfill({ json: candidate })
      }
      if (request.method() !== 'GET') writes.push(pathname)
      const detail = rows.find((row) => pathname.endsWith('/' + row.summary.id))
      if (detail) return route.fulfill({ json: detail })
      const version = searchParams.has('latest') ? (rows[0].summary.version ?? 3) : Number(searchParams.get('version'))
      const items = rows.map((row) => row.summary).filter((row) => !version || row.version === version)
      await route.fulfill({ json: { items, next: null } })
    })
    await page.goto('/quantum-box/photon-core/scenarios')
    const timeline = page.getByRole('region', { name: '時間軸と分岐' })
    const old = timeline.getByRole('button', { name: /v1 · 60人で観測会を計画/ })
    const middle = timeline.getByRole('button', { name: /v2 · 夕方に1便を追加 · 採用/ })
    const latest = timeline.getByRole('button', { name: /v3 · 予備の1便を確保 · 採用/ })
    const branch = page.getByRole('button', { name: '別案を試す' })
    const original = plansFrom(timeline, 1).getByRole('button', { name: /定期船の2便で運航/ })
    const future = plansFrom(timeline, 3).getByRole('button', { name: /朝の臨時便を追加/ })
    await expect(latest).toHaveAttribute('aria-pressed', 'true')
    await expect(original).toContainText('却下済み')
    await expect(plansFrom(timeline, 1).getByRole('button', { name: /昼に1便を追加/ })).toContainText('承認待ち')
    await expect(plansFrom(timeline, 2)).toContainText('3便のまま運航')
    await expect(timeline.getByText('夕方に1便を追加')).toHaveCount(1)
    await expect(timeline.getByText('予備の1便を確保')).toHaveCount(1)
    await expect(future).toHaveAttribute('aria-pressed', 'true')
    await expectConnectedBranches(timeline, width === 390)
    await page.screenshot({ path: info.outputPath('timeline.png'), animations: 'disabled' })
    await original.press('Enter')
    await expect(page.getByRole('heading', { name: '定期船の2便で運航' })).toBeVisible()
    await expect(original).toBeFocused()
    await expect(old).toHaveAttribute('aria-pressed', 'true')
    await expect(page).toHaveURL(/revision=trip-2/)
    await expect(future).toHaveAttribute('aria-pressed', 'false')
    await expect(middle).toBeVisible()
    await expect(latest).toBeVisible()
    await expectConnectedBranches(timeline, width === 390)
    await page.screenshot({ path: info.outputPath('earlier.png'), animations: 'disabled' })
    await middle.press('Space')
    await expect(middle).toHaveAttribute('aria-pressed', 'true')
    await expect(middle).toBeFocused()
    await expect(original).toBeVisible()
    await expect(future).toBeVisible()
    await old.press('Space')
    await expect(old).toHaveAttribute('aria-pressed', 'true')
    await expect(old).toBeFocused()
    await branch.click()
    await expect(page.getByRole('alert')).toContainText('新しい版があります')
    await page.getByLabel('理由', { exact: true }).fill('過去の条件で試算')
    await expect.poll(() => simulations).toContain(1)
    await expect(page.getByRole('button', { name: '承認を依頼' })).toBeDisabled()
    await page.getByRole('button', { name: 'キャンセル' }).first().click()
    await latest.click()
    await expect(latest).toHaveAttribute('aria-pressed', 'true')
    await branch.click()
    await page.getByLabel('船の便数 · 便').fill('5')
    await page.getByLabel('理由', { exact: true }).fill('60人分の座席を確保')
    await expect.poll(() => simulations).toContain(3)
    await expect(page.getByRole('button', { name: '承認を依頼' })).toBeEnabled()
    await page.getByRole('button', { name: 'キャンセル' }).first().click()
    await future.click()
    if (width === 390) await page.setViewportSize({ width, height: 780 })
    await page.getByLabel('判断の理由').fill('朝の便で混雑を緩和')
    await page.getByRole('button', { name: '承認', exact: true }).click()
    const adopted = timeline.getByRole('button', { name: /v4 · 朝の臨時便を追加 · 採用/ })
    await expect(adopted).toHaveAttribute('aria-pressed', 'true')
    await expect(adopted).toBeFocused()
    await expect(adopted).toBeInViewport({ ratio: 0.95 })
    await expect(timeline.getByText('朝の臨時便を追加')).toHaveCount(1)
    await expect(future).toHaveCount(0)
    await expect(plansFrom(timeline, 3)).toContainText('予備便を取りやめる')
    await expect(original).toBeVisible()
    await expectConnectedBranches(timeline, width === 390)
    const track = timeline.getByRole('group', { name: '分岐の起点' })
    expect(await track.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: info.outputPath('next-decision.png'), animations: 'disabled' })
    await branch.click()
    await expect.poll(() => simulations).toContain(4)
    expect(reviews).toEqual([{ id: 'trip-8', approve: true, note: '朝の便で混雑を緩和' }])
    expect(writes).toEqual([])
  })
}
