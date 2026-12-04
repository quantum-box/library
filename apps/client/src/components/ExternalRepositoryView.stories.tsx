import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState, type ComponentProps } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { ja } from '../i18n/messages/ja'
import type { RepositoryDataset, RepositoryDatasetPreview } from '../lib/recordsApi'
import { ExternalRepositoryView } from './ExternalRepositoryView'

type Props = ComponentProps<typeof ExternalRepositoryView>
const organization = 'demo'
const artifactsRepo = 'team-handbook'
const dataRepo = 'product-catalogue'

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

const dataset = {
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

function stubBackend({ empty = false, conflict = false } = {}) {
  return () => {
    const original = window.fetch
    const files = new Map<string, string>(empty ? [] : markdownFiles)
    let revision = 1
    const head = () => files.size === 0 ? null : revision.toString(16).padStart(40, '0')
    const gitPath = `/v1beta/repos/${organization}/${artifactsRepo}/markdown`
    const dataPath = `/v1beta/repos/${organization}/${dataRepo}/dataset`

    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, window.location.href)
      const method = init?.method ?? 'GET'
      init?.signal?.throwIfAborted()
      if (url.pathname === gitPath && method === 'GET') {
        return Response.json({ head: head(), paths: [...files.keys()].sort() })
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
        return Response.json({ markdown, head: head() })
      }
      if (url.pathname === dataPath && method === 'GET') return Response.json(dataset)
      if (url.pathname === `${dataPath}/preview` && method === 'POST') return Response.json(datasetPreview)
      return original(input, init)
    }
    return () => { window.fetch = original }
  }
}

function RoutedPreview(props: Props) {
  const [router] = useState(() => {
    const root = createRootRoute({
      component: () => (
        <div className="flex min-h-[min(42rem,80vh)] overflow-hidden rounded-lg border border-border">
          <ExternalRepositoryView {...props} />
        </div>
      ),
    })
    const repository = createRoute({ getParentRoute: () => root, path: '/$organization/$repository' })
    const org = createRoute({ getParentRoute: () => root, path: '/organizations/$organization' })
    const settings = createRoute({ getParentRoute: () => root, path: '/$organization/$repository/settings' })
    return createRouter({
      routeTree: root.addChildren([repository, org, settings]),
      history: createMemoryHistory({ initialEntries: [`/${props.organization}/${props.repository}`] }),
    })
  })
  return <RouterProvider router={router} />
}

const meta = {
  title: 'Library/Repository backends/Repository content',
  component: ExternalRepositoryView,
  render: (args) => <RoutedPreview key={args.repository} {...args} />,
  globals: { locale: 'ja' },
  parameters: { layout: 'fullscreen', controls: { disable: true } },
  beforeEach: stubBackend(),
  args: {
    organization,
    repository: artifactsRepo,
    kind: 'CLOUDFLARE_ARTIFACTS',
  },
} satisfies Meta<typeof ExternalRepositoryView>

export default meta
type Story = StoryObj<typeof meta>

async function openMarkdown(canvasElement: HTMLElement) {
  const page = within(canvasElement)
  await userEvent.click(await page.findByRole('button', { name: 'README.md' }))
  await expect(await page.findByRole('heading', { name: 'チームハンドブック' })).toBeVisible()
  return page
}

export const ArtifactsReading: Story = {
  name: 'Library Git Server の Markdown 閲覧',
  play: async ({ canvasElement }) => {
    await openMarkdown(canvasElement)
  },
}

export const ArtifactsEditing: Story = {
  name: 'Library Git Server の Markdown 編集',
  play: async ({ canvasElement }) => {
    const page = await openMarkdown(canvasElement)
    await userEvent.click(page.getByRole('button', { name: ja['common.edit'] }))
    await expect(page.getByRole('textbox', { name: ja['repoBackend.markdown'] }))
      .toHaveValue(markdownFiles[0][1])
  },
}

export const EmptyArtifacts: Story = {
  name: 'Library Git Server の初回ファイル作成',
  beforeEach: stubBackend({ empty: true }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    await page.findByText(ja['repoBackend.noFiles'])
    await userEvent.click(page.getByRole('button', { name: ja['repoBackend.newFile'] }))
    await expect(page.getByRole('textbox', { name: ja['repoBackend.path'] })).toBeVisible()
  },
}

export const ArtifactsConflict: Story = {
  name: 'Library Git Server の保存競合',
  beforeEach: stubBackend({ conflict: true }),
  play: async ({ canvasElement }) => {
    const page = await openMarkdown(canvasElement)
    await userEvent.click(page.getByRole('button', { name: ja['common.edit'] }))
    const editor = page.getByRole('textbox', { name: ja['repoBackend.markdown'] })
    const draft = '# 更新したチームハンドブック'
    await userEvent.clear(editor)
    await userEvent.type(editor, draft)
    await userEvent.click(page.getByRole('button', { name: ja['common.save'] }))
    await expect(await page.findByRole('alert')).toHaveTextContent(ja['repoBackend.conflict'])
    await expect(editor).toHaveValue(draft)
  },
}

export const DatasetSchema: Story = {
  name: 'Data Platform の固定版と列定義',
  args: { repository: dataRepo, kind: 'DATA_PLATFORM' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    await expect(await page.findByText(dataset.version)).toBeVisible()
    await expect(page.getByRole('cell', { name: 'product_name' })).toBeVisible()
  },
}

export const DatasetRows: Story = {
  name: 'Data Platform の行プレビュー',
  args: { repository: dataRepo, kind: 'DATA_PLATFORM' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    await userEvent.click(await page.findByRole('button', { name: ja['repoBackend.previewRows'] }))
    await expect(await page.findByRole('cell', { name: '有機煎茶' })).toBeVisible()
  },
}
