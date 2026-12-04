import { useState } from 'react'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { ja } from '../i18n/messages/ja'
import { createLibraryRouter } from '../router'
import { parentId } from './databasePageFixtures'
import { databaseDataPath, stubLibraryWorkspace } from './libraryWorkspaceFixture'
import { appendToMarkdown, artifactsRepo, dataRepo, dataset, openMarkdown, organization } from './repositoryBackendFixtures'

function LibraryPage({ path }: { path: string }) {
  const [router] = useState(() => createLibraryRouter(createMemoryHistory({ initialEntries: [path] })))
  return (
    <TooltipProvider>
      <RouterProvider router={router} />
    </TooltipProvider>
  )
}

const gitPath = `/${organization}/${artifactsRepo}`

const meta = {
  title: 'Pages/Library',
  render: (args: { path: string }) => <LibraryPage key={args.path} {...args} />,
  globals: { locale: 'ja' },
  parameters: { layout: 'fullscreen', workspacePage: true, controls: { disable: true } },
  beforeEach: stubLibraryWorkspace(),
} satisfies Meta<{ path: string }>

export default meta
type Story = StoryObj<typeof meta>

export const Repositories: Story = {
  name: 'リポジトリ一覧',
  args: { path: '/repositories' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('link', { name: /demo\/team-handbook/ })).toBeVisible()
    await expect(canvas.getByRole('link', { name: /demo\/product-catalogue/ })).toBeVisible()
  },
}

export const CreateRepository: Story = {
  name: 'リポジトリ作成 · バックエンド選択',
  args: { path: '/repositories' },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: ja['sidebar.repositories.new'] }))
    const page = within(canvasElement.ownerDocument.body)
    const dialog = within(await page.findByRole('dialog'))
    const backend = dialog.getByRole('combobox', { name: ja['repoBackend.label'] })
    await expect(backend).toHaveTextContent(ja['repoBackend.DATABASE'])
    await userEvent.click(backend)
    await expect(await page.findByRole('option', { name: ja['repoBackend.CLOUDFLARE_ARTIFACTS'] })).toBeVisible()
    await expect(page.getByRole('option', { name: ja['repoBackend.DATA_PLATFORM'] })).toBeVisible()
  },
}

export const GitRepository: Story = {
  name: 'Git リポジトリ · ファイル一覧',
  args: { path: gitPath },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'README.md' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'docs/getting-started.md' })).toBeVisible()
    await expect(canvas.getByTestId('side-nav')).toBeInTheDocument()
  },
}

export const GitDocument: Story = {
  name: 'Git 文書 · 編集と自動保存',
  args: { path: gitPath },
  play: async ({ canvasElement }) => {
    const page = await openMarkdown(canvasElement)
    await appendToMarkdown(page, ' 初日に確認してください。')
    await expect(await page.findByText(ja['repoBackend.saved'])).toBeVisible()
    await expect(page.getByRole('button', { name: ja['repoBackend.files'] })).toBeVisible()
    await expect(page.getByRole('button', { name: ja['repoBackend.commitHistory'] })).toBeVisible()
  },
}

export const GitSaveConflict: Story = {
  name: 'Git 文書 · 保存競合',
  args: { path: gitPath },
  beforeEach: stubLibraryWorkspace({ conflict: true }),
  play: async ({ canvasElement }) => {
    const page = await openMarkdown(canvasElement)
    await appendToMarkdown(page, ' 初日に確認してください。')
    await expect(await page.findByText(ja['repoBackend.conflict'])).toBeVisible()
    await expect(page.queryByRole('searchbox', { name: ja['repoBackend.searchFiles'] })).not.toBeInTheDocument()
  },
}

export const GitApi: Story = {
  name: 'Git リポジトリ · API',
  args: { path: `${gitPath}/api` },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: ja['apiKeys.title'] })).toBeVisible()
    await expect(await canvas.findByText('/markdown/commits', { exact: true })).toBeVisible()
  },
}

export const DatabaseDocument: Story = {
  name: 'DB 文書 · 編集',
  args: { path: `${databaseDataPath}${parentId}` },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('link', { name: /^公開前チェック$/ }, { timeout: 5000 })).toBeVisible()
    await expect(canvas.getByTestId('data-editor-title')).toHaveTextContent('リリースノート')
  },
}

export const DatasetPreview: Story = {
  name: 'Data Platform · 固定版とプレビュー',
  args: { path: `/${organization}/${dataRepo}` },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(dataset.version)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: ja['repoBackend.previewRows'] }))
    await expect(await canvas.findByRole('cell', { name: '有機煎茶' })).toBeVisible()
  },
}
