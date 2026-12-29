import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState, type ComponentProps } from 'react'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { ja } from '../i18n/messages/ja'
import type { NotebookContents } from '../lib/notebook'
import { emptyOutput } from './notebook/draft'
import type { RepositoryDataset, RepositoryDatasetPreview, RepositoryNotebookCommit } from '../lib/recordsApi'
import { ExternalRepositoryView } from './ExternalRepositoryView'

type Props = ComponentProps<typeof ExternalRepositoryView>
const organization = 'demo'
const artifactsRepo = 'team-handbook'
const dataRepo = 'product-catalogue'
const notebookPath = 'notebooks/team.ipynb'
const contentsPath = 'guides/reviews/index.ipynb'
const contents: NotebookContents = {
  language: 'python',
  cells: [
    { cell_type: 'markdown', id: 'start', source: [
      '# コードレビューの記録',
      '今週のレビュー件数を集計し、結果をチームで振り返ります。',
      '## 目次',
      '1. [週別のレビュー件数](../../notebooks/team.ipynb)\n2. [集計結果を見る](../../notebooks/team.ipynb#cell-id=total)',
    ].join('\n\n') },
  ],
}
const notebook: NotebookContents = {
  language: 'python',
  cells: [
    { cell_type: 'markdown', source: [
      '## 週別のレビュー件数',
      '3週間の合計を集計します。',
      '<details>\n<summary>集計のルールと確認方法</summary>',
      '- レビューを完了した週に数えます。\n- `Shift + Enter` で実行し、3週間分の合計を確認します。',
      '</details>',
    ].join('\n\n') },
    { cell_type: 'code', id: 'total', source: 'reviews = [8, 12, 15]\nsum(reviews)', execution_count: 1,
      outputs: { outputs: [{ kind: 'text', value: '35' }], failed: false, truncated: false, unsupported: false } },
  ],
}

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
  ['docs/reviews/2026-04-01-team-review-checklist.md', '# レビューの進め方\n\n今週の確認事項を整理します。'],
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

function stubBackend({ empty = false, conflict = false, editable = false, linked = false } = {}) {
  return () => {
    const original = window.fetch
    const files = new Map<string, string>(empty ? [] : markdownFiles)
    let current: NotebookContents = linked ? { ...notebook, cells: [
      ...notebook.cells, { cell_type: 'markdown', source: '[目次に戻る](../guides/reviews/index.ipynb)' },
    ] } : notebook
    let revision = 1
    const head = () => files.size === 0 ? null : revision.toString(16).padEnd(40, '0')
    const gitPath = `/v1beta/repos/${organization}/${artifactsRepo}/markdown`
    const dataPath = `/v1beta/repos/${organization}/${dataRepo}/dataset`

    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, window.location.href)
      const method = init?.method ?? 'GET'
      init?.signal?.throwIfAborted()
      if (url.pathname === gitPath && method === 'GET') {
        const notebooks = !empty && url.searchParams.has('include_notebooks') ? [notebookPath] : undefined
        if (linked) notebooks?.push(contentsPath)
        return Response.json({ head: head(), paths: [...files.keys()].sort(), notebooks })
      }
      if (url.pathname === gitPath.replace(/markdown$/, 'notebook')) {
        if (linked && method === 'GET' && url.searchParams.get('path') === contentsPath) {
          return Response.json({ head: head(), notebook: contents })
        }
        if (method === 'PUT') {
          if (!editable) return Response.json({}, { status: 403 })
          const change = JSON.parse(String(init?.body)) as RepositoryNotebookCommit
          if (change.path !== notebookPath || !change.message.trim()) return Response.json({}, { status: 400 })
          if (conflict || change.expected_head !== head()) return Response.json({}, { status: 409 })
          current = { ...current, cells: change.cells.map((edit) => {
            if (edit.kind === 'existing') {
              const cell = current.cells[edit.index]
              if (edit.source === undefined) return cell
              if (cell.cell_type !== 'code') return { ...cell, source: edit.source }
              return { ...cell, source: edit.source, execution_count: null, outputs: emptyOutput }
            }
            if (edit.kind === 'markdown') return { cell_type: 'markdown', source: edit.source }
            return { cell_type: 'code', source: edit.source, execution_count: null, outputs: emptyOutput }
          }) }
          revision++
        } else if (url.searchParams.get('path') !== notebookPath) return Response.json({}, { status: 404 })
        return Response.json({ head: head(), notebook: current, can_edit: editable })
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
        <div className="flex h-dvh min-w-0 overflow-hidden">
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
  await userEvent.click(await page.findByRole('treeitem', { name: 'README.md' }))
  await expect(await page.findByRole('heading', { name: 'チームハンドブック' })).toBeVisible()
  return page
}

export const ArtifactsReading: Story = {
  name: 'Library Git Server の Markdown 閲覧',
  play: async ({ canvasElement }) => {
    await openMarkdown(canvasElement)
  },
}

export const ArtifactsTree: Story = {
  name: 'Library Git Server のフォルダと検索',
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    const folder = await page.findByRole('treeitem', { name: 'reviews' })
    await expect(folder).toHaveAttribute('aria-expanded', 'false')
    const search = page.getByRole('textbox', { name: ja['local.searchFiles'] })
    await userEvent.type(search, 'review-checklist')
    await expect(folder).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('treeitem', { name: /team-review-checklist/ })).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(folder).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(folder)
    await expect(page.getByRole('treeitem', { name: /team-review-checklist/ })).toHaveAttribute('aria-level', '3')
  },
}

export const ArtifactsNotebook: Story = {
  name: 'Library Git Server のノートブック閲覧',
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    await userEvent.click(await page.findByRole('treeitem', { name: notebookPath }))
    // The read-only viewer is loaded on the first notebook selection.
    await expect(await page.findByText(ja['notebook.savedOutput'], {}, { timeout: 15000 })).toBeVisible()
    const summary = page.getByText('集計のルールと確認方法')
    const rule = page.getByText('レビューを完了した週に数えます。')
    await expect(rule).not.toBeVisible()
    await userEvent.click(summary)
    await expect(rule).toBeVisible()
    await expect(page.getByText('35')).toBeVisible()
    await expect(page.queryByRole('button', { name: ja['common.edit'] })).toBeNull()
  },
}

export const NotebookLinks: Story = {
  name: '別のノートブックと指定セルに移動',
  beforeEach: stubBackend({ linked: true }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    await userEvent.click(await page.findByRole('treeitem', { name: notebookPath }))
    await userEvent.click(await page.findByRole('link', { name: '目次に戻る' }, { timeout: 15000 }))
    await expect(await page.findByRole('treeitem', { name: contentsPath })).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(await page.findByRole('link', { name: '集計結果を見る' }))
    await expect((await page.findByText('35')).closest('section')).toHaveFocus()
    await userEvent.click(page.getByRole('link', { name: '目次に戻る' }))
    await expect(await page.findByRole('heading', { name: '目次' })).toBeVisible()
  },
}

async function editNotebook(canvasElement: HTMLElement) {
  const page = within(canvasElement)
  await userEvent.click(await page.findByRole('treeitem', { name: notebookPath }))
  await userEvent.click(await page.findByRole('button', { name: ja['common.edit'] }, { timeout: 15000 }))
  const name = ja['notebook.editCell'].replace('{number}', '2')
  await userEvent.click(await page.findByRole('button', { name }, { timeout: 15000 }))
  const input = page.getByRole('textbox', { name })
  await userEvent.clear(input)
  await userEvent.type(input, 'sum(range(10))')
  await expect(page.queryByText('35')).toBeNull()
  await expect(page.getByText(ja['repoBackend.staleOutput'])).toBeVisible()
  return page
}

export const ArtifactsNotebookEditing: Story = {
  name: 'Library Git Server のノートブック編集',
  beforeEach: stubBackend({ editable: true }),
  play: async ({ canvasElement }) => {
    const page = await editNotebook(canvasElement)
    await userEvent.click(page.getByRole('button', { name: ja['notebook.markdown'] }))
    const name = ja['notebook.editCell'].replace('{number}', '3')
    const blocks = await page.findByRole('textbox', { name }, { timeout: 20000 })
    await expect(blocks).toHaveClass('bn-editor')
    await userEvent.type(blocks, '集計結果')
    await userEvent.click(page.getByRole('button', { name: ja['repoBackend.commit'] }))
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    const summary = ja['repoBackend.cellChanges'].replace('{edited}', '1').replace('{added}', '1').replace('{removed}', '0')
    await waitFor(() => expect(dialog.getByText(summary)).toBeVisible())
    await expect(dialog.getByText(ja['repoBackend.clearResults'].replace('{count}', '1'))).toBeVisible()
    await userEvent.click(dialog.getByRole('button', { name: ja['repoBackend.commitMain'] }))
    await expect(await page.findByText(ja['repoBackend.committed'].replace('{sha}', '20000000'))).toBeVisible()
    await expect(page.getByRole('article')).toHaveTextContent('sum(range(10))')
    await expect(page.getByText('集計結果')).toBeVisible()
  },
}

export const ArtifactsNotebookConflict: Story = {
  name: 'Library Git Server のノートブック競合',
  beforeEach: stubBackend({ editable: true, conflict: true }),
  play: async ({ canvasElement }) => {
    const page = await editNotebook(canvasElement)
    await userEvent.click(page.getByRole('button', { name: ja['repoBackend.commit'] }))
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await userEvent.click(dialog.getByRole('button', { name: ja['repoBackend.commitMain'] }))
    await expect(await page.findByRole('alert')).toHaveTextContent(ja['repoBackend.commitConflict'])
    await expect(page.getByRole('textbox', { name: ja['notebook.editCell'].replace('{number}', '2') })).toHaveValue('sum(range(10))')
  },
}

export const ArtifactsPublic: Story = {
  name: 'Library Git Server の公開ページ',
  args: { anonymous: true },
  play: async ({ canvasElement }) => {
    const page = await openMarkdown(canvasElement)
    await expect(page.queryByRole('treeitem', { name: notebookPath })).toBeNull()
    await expect(page.queryByRole('button', { name: ja['common.edit'] })).toBeNull()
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
    await page.findByText(ja['repoBackend.noDocuments'])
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
