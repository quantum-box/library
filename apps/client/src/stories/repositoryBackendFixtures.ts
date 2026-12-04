import { expect, userEvent, within } from 'storybook/test'
import type { RepositoryDataset, RepositoryDatasetPreview, RepositoryMarkdownCommit } from '../lib/recordsApi'

export const organization = 'demo'
export const artifactsRepo = 'team-handbook'
export const dataRepo = 'product-catalogue'

const markdownFiles = [
  ['README.md', [
    '# チームハンドブック',
    '',
    '新しいメンバーが作業を始めるときの案内です。',
    '',
    '## 最初にやること',
    '',
    '1. 開発環境をセットアップする',
    '2. レビュー担当と連絡方法を確認する',
    '3. 次回のリリースに向けたチェック項目を読む',
  ].join('\n')],
  ['docs/getting-started.md', '# 開発環境のセットアップ\n\n依存関係をインストールし、テストを実行します。'],
  ['docs/release-checklist.md', '# リリースチェックリスト\n\n- [ ] 動作確認\n- [ ] リリースノート\n- [ ] チームへの共有'],
] as const

export const dataset = {
  dataset: {
    id: 'ds_products',
    name: '日本向け商品カタログ',
    description: '商品名と分類、内容量をまとめたサンプルデータです。',
  },
  version: 'dsv_20261203',
  row_count: 6,
  schema: {
    columns: [
      { name: 'product_name', type: 'string', nullable: false },
      { name: 'category', type: 'string', nullable: false },
      { name: 'net_weight_g', type: 'integer', nullable: true },
      { name: 'available', type: 'boolean', nullable: false },
    ],
  },
  sql_dialect: 'duckdb',
} satisfies RepositoryDataset

const datasetPreview = {
  schema: dataset.schema,
  rows: [
    ['有機煎茶', '飲料', 80, true],
    ['玄米茶', '飲料', 150, true],
    ['黒豆きなこ', '加工食品', 100, true],
    ['全粒粉クラッカー', '菓子', 120, false],
    ['ドライりんご', '菓子', 60, true],
    ['梅ジャム', '加工食品', 200, true],
  ],
  truncated: false,
} satisfies RepositoryDatasetPreview

export function stubBackend({ empty = false, conflict = false } = {}) {
  return () => {
    const original = window.fetch
    const files = new Map<string, string>(empty ? [] : markdownFiles)
    let revision = 1
    const sha = () => revision.toString(16).padEnd(40, '0')
    const head = () => files.size === 0 ? null : sha()
    const commits: RepositoryMarkdownCommit[] = empty ? [] : [{
      sha: sha(), message: 'Add the team handbook', author: 'Library', committed_at: 1796342400,
    }]
    const gitPath = `/v1beta/repos/${organization}/${artifactsRepo}/markdown`
    const dataPath = `/v1beta/repos/${organization}/${dataRepo}/dataset`

    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, window.location.href)
      const method = init?.method ?? 'GET'
      init?.signal?.throwIfAborted()
      if (url.pathname === gitPath && method === 'GET') {
        return Response.json({ head: head(), paths: [...files.keys()].sort() })
      }
      if (url.pathname === `${gitPath}/commits` && method === 'GET') {
        return Response.json({ commits, next_before: null })
      }
      if (url.pathname === `${gitPath}/file` && method === 'GET') {
        const markdown = files.get(url.searchParams.get('path') ?? '')
        return markdown === undefined
          ? Response.json({ message: 'File not found' }, { status: 404 })
          : Response.json({ markdown, head: head() })
      }
      if (url.pathname === `${gitPath}/file` && method === 'PUT') {
        const { path, markdown, expected_head, create } = JSON.parse(String(init?.body)) as {
          path: string
          markdown: string
          expected_head: string | null
          create: boolean
        }
        if (conflict || expected_head !== head() || (create && files.has(path))) {
          return Response.json({ message: 'Git branch changed' }, { status: 409 })
        }
        if (!path.endsWith('.md') || path.startsWith('/') || path.split('/').includes('..')) {
          return Response.json({ message: 'Invalid Markdown path' }, { status: 400 })
        }
        files.set(path, markdown)
        revision++
        commits.unshift({ sha: sha(), message: `Save ${path}`, author: 'Library', committed_at: 1796346000 })
        return Response.json({ markdown, head: head() })
      }
      if (url.pathname === dataPath && method === 'GET') return Response.json(dataset)
      if (url.pathname === `${dataPath}/preview` && method === 'POST') return Response.json(datasetPreview)
      return original(input, init)
    }
    return () => { window.fetch = original }
  }
}

export async function openMarkdown(canvasElement: HTMLElement) {
  const page = within(canvasElement)
  await userEvent.click(await page.findByRole('button', { name: 'README.md' }, { timeout: 5000 }))
  await expect(await page.findByRole('heading', { name: 'チームハンドブック' })).toBeVisible()
  return page
}

export async function appendToMarkdown(page: ReturnType<typeof within>, text: string) {
  const paragraph = page.getByText('新しいメンバーが作業を始めるときの案内です。')
  await userEvent.click(paragraph)
  paragraph.ownerDocument.getSelection()?.collapse(paragraph, paragraph.childNodes.length)
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)
  paragraph.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
}
