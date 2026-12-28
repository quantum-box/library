import { expect, test } from './test-fixtures'
import { api, data, id } from './repository-view-helpers'

test.use({ locale: 'ja-JP', viewport: { width: 1440, height: 850 } })

test('displays custom date, select and text properties in Japanese at different pane widths', async ({ page }, info) => {
  const repo = { orgUsername: 'quantum-box', repoUsername: 'photon-core' }
  async function mutate(operation: string, input: object, property?: string) {
    const response = await page.request.post(api, { data: {
      query: `mutation LibraryClient${operation} { result { id } }`,
      variables: { input: { ...repo, ...input }, id: property },
    } })
    const payload = await response.json()
    expect(payload.errors).toBeUndefined()
    return payload.data
  }
  const change = (name: string, displayName: string, propertyType: string, labels?: Record<string, string>) =>
    mutate('UpdateRepositoryProperty', {
      propertyName: name, propertyType, displayName,
      meta: labels ? { select: Object.entries(labels).map(([identifier, label]) => ({ identifier, label })) } : undefined,
    }, 'prop-' + name)
  await change('identifier', '番号', 'ID')
  await change('status', '状態', 'SELECT', { todo: '未着手', in_progress: '進行中', in_review: '確認待ち', done: '完了' })
  await change('priority', '優先度', 'SELECT', { high: '高', medium: '中', low: '低' })
  await change('assignee', '担当', 'STRING')
  const date = (await mutate('AddRepositoryProperty', { propertyName: 'scheduled', displayName: '予定日', propertyType: 'DATE' })).addProperty.id
  const records = [
    ['招待メールの文面を見直す', '登録時に必要な情報を冒頭の二行にまとめる。', 'in_review', 'high', '森 美月', '21'],
    ['検索結果にページの階層を表示', '同じ名前の資料を開く前に見分けたい。', 'in_progress', 'high', '佐藤 直樹', '21'],
    ['料金表のモバイル表示を調整', '小さい画面でも比較する列の見出しを残す。', 'in_progress', 'medium', '山本 葵', '22'],
    ['利用ガイドの図版を差し替える', '初めての人向けに操作の順番を示す。', 'todo', 'low', '森 美月', '23'],
    ['初回オンボーディングの構成と説明資料を確認', 'サポートチームのコメントを反映する。', 'todo', 'medium', '鈴木 蓮', '24'],
    ['取材メモをチームで共有', '先週のヒアリングから主な要望を抜粋。', 'in_review', 'medium', '山本 葵', '24'],
    ['ヘルプのリンク切れを確認', '', 'todo', 'low', '', '25'],
    ['次期リリースの告知を準備', '変更点と使い方を一つのページにまとめる。', 'todo', 'high', '佐藤 直樹', ''],
    ['週次レビューの議事録を公開', '決まったことと保留事項を分けて記載。', 'done', 'medium', '鈴木 蓮', '18'],
    ['プロトタイプを共有', 'コメント用のリンクをデザイン資料に追加。', 'done', 'low', '森 美月', '18'],
  ]
  for (const [index, [dataName, body, status, priority, owner, day]] of records.entries()) {
    await mutate(index < 2 ? 'UpdateData' : 'AddData', {
      dataId: [id, 'seed-data-202'][index], dataName,
      propertyData: [
        { propertyId: 'prop-status', value: { select: 'status-' + status } },
        { propertyId: 'prop-priority', value: { select: 'priority-' + priority } },
        { propertyId: 'prop-assignee', value: { string: owner } },
        { propertyId: 'prop-description', value: { markdown: body } },
        ...(day ? [{ propertyId: date, value: { date: '2026-12-' + day } }] : []),
      ],
    })
  }
  const screenshot = (name: string) => page.screenshot({ path: info.outputPath('data-' + name + '-ja.png'), animations: 'disabled' })
  await page.goto(data)
  const table = page.getByTestId('library-table-view')
  const tableRow = table.getByTestId('library-table-row-' + id)
  await expect(tableRow).toContainText('確認待ち')
  await expect(tableRow).toContainText('2026年12月21日')
  await expect(page.getByTestId('sync-presence-status')).toContainText('同期済み')
  await screenshot('table')
  const sort = page.getByTestId('library-table-sort-' + date)
  await sort.click()
  const rows = table.getByTestId(/^library-table-row-/)
  await expect(rows.first()).toContainText('2026年12月18日')
  await expect(rows.last()).toContainText('次期リリース')
  await sort.click()
  await expect(rows.first()).toContainText('2026年12月25日')
  await expect(rows.last()).toContainText('次期リリース')
  await page.getByTestId('add-view').click()
  const create = page.getByRole('dialog', { name: '新しいビュー' })
  const inputName = create.getByRole('textbox', { name: 'ビュー名' })
  await expect(create).toContainText('自分のみ')
  await expect(create).toContainText('データの共有範囲は変わりません。')
  await inputName.fill('今週の予定')
  await inputName.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })
  await expect(inputName).toBeFocused()
  await screenshot('new-view')
  const shared = create.getByRole('button', { name: '共有', exact: true })
  await shared.click()
  await expect(shared).toHaveAttribute('aria-pressed', 'true')
  await expect(create).toContainText('リポジトリのメンバー')
  await page.mouse.move(1, 1)
  await screenshot('new-shared-view')
  await create.getByRole('button', { name: 'リスト', exact: true }).click()
  await expect(page.getByTestId('view-list')).toHaveText('今週の予定')
  await expect(page.getByTestId('view-list')).toHaveAccessibleDescription('共有')
  const list = page.getByTestId('repository-contents')
  const first = list.getByTestId('repository-list-row-' + id)
  await expect(first).toContainText('2026年12月21日')
  await expect(first).toContainText('確認待ち')
  await page.mouse.move(1, 1)
  await screenshot('list')
  for (const width of [1250, 1030, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(first).toBeVisible()
    await expect.poll(() => list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    await screenshot('list-' + (width === 390 ? 'mobile' : width))
  }
  await first.getByTestId('library-editable-cell-' + date).click()
  const input = page.getByTestId('library-editable-input-' + date)
  await input.fill('2026-12-22')
  await input.press('Enter')
  await expect(first).toContainText('2026年12月22日')
  await expect(first).not.toHaveAttribute('aria-busy', 'true')
  await page.setViewportSize({ width: 1440, height: 850 })
  await page.getByRole('button', { name: /library-e2e@local.test/ }).click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(0)
  await page.getByRole('menuitem', { name: '外観' }).click()
  await page.getByRole('menuitemradio', { name: 'ダーク' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await screenshot('list-dark')
  await page.getByTestId('view-table').click()
  await expect(tableRow).toContainText('2026年12月22日')
  await screenshot('table-dark')
})
