import { useState } from 'react'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { ja } from '../i18n/messages/ja'
import { createLibraryRouter } from '../router'
import { parentId } from './databasePageFixtures'
import { databaseDataPath, stubLibraryWorkspace } from './libraryWorkspaceFixture'
import { appendToMarkdown, artifactsRepo, dataRepo, dataset, organization } from './repositoryBackendFixtures'

function LibraryPage({ path }: { path: string }) {
  const [router] = useState(() => createLibraryRouter(createMemoryHistory({ initialEntries: [path] })))
  return (
    <TooltipProvider>
      <RouterProvider router={router} />
    </TooltipProvider>
  )
}

const gitPath = `/${organization}/${artifactsRepo}`
const gitFilePath = `${gitPath}/data?file=README.md`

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
    await waitFor(async () => {
      await expect(page.getByRole('option', { name: ja['repoBackend.CLOUDFLARE_ARTIFACTS'] })).toBeVisible()
      await expect(page.getByRole('option', { name: ja['repoBackend.DATA_PLATFORM'] })).toBeVisible()
    })
  },
}

export const DatabaseOverview: Story = {
  name: 'DB リポジトリ · 概要',
  args: { path: databaseDataPath.replace(/\/data\/$/, '') },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'release-notes' })).toBeVisible()
    await expect(canvas.getByTestId('repository-tabs').querySelector('[aria-current="page"]')).toHaveTextContent(ja['repository.overview'])
    await expect(canvas.getByTestId('repository-open-data')).toBeVisible()
  },
}

export const GitOverview: Story = {
  name: 'Git リポジトリ · 概要',
  args: { path: gitPath },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(ja['repoBackend.CLOUDFLARE_ARTIFACTS'])).toBeVisible()
    await expect(canvas.getByTestId('repository-open-data')).toBeVisible()
  },
}

export const GitRepository: Story = {
  name: 'Git リポジトリ · ファイル一覧',
  args: { path: gitPath },
  play: async ({ canvas }) => {
    await canvas.findByText(ja['repoBackend.CLOUDFLARE_ARTIFACTS'])
    await userEvent.click(canvas.getByTestId('repository-open-data'))
    await expect(await canvas.findByRole('button', { name: 'README.md' })).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'docs/getting-started.md' })).toBeVisible()
    await expect(canvas.getByTestId('repository-tabs').querySelector('[aria-current="page"]')).toHaveTextContent(ja['repository.tab.data'])
  },
}

export const GitDocument: Story = {
  name: 'Git 文書 · 編集と自動保存',
  args: { path: gitFilePath },
  play: async ({ canvas: page }) => {
    await page.findByRole('heading', { name: 'チームハンドブック' })
    await appendToMarkdown(page, ' 初日に確認してください。')
    await expect(await page.findByText(ja['repoBackend.saved'])).toBeVisible()
    await expect(page.getByRole('button', { name: ja['repoBackend.files'] })).toBeVisible()
    await expect(page.getByRole('button', { name: ja['repoBackend.commitHistory'] })).toBeVisible()
  },
}

export const GitSaveConflict: Story = {
  name: 'Git 文書 · 保存競合',
  args: { path: gitFilePath },
  beforeEach: stubLibraryWorkspace({ conflict: true }),
  play: async ({ canvas: page }) => {
    await page.findByRole('heading', { name: 'チームハンドブック' })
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
    await canvas.findByText(ja['repoBackend.DATA_PLATFORM'])
    await userEvent.click(canvas.getByTestId('repository-open-data'))
    await expect(await canvas.findByText(dataset.version)).toBeVisible()
    await expect(canvas.getByText(ja['public.readOnly'], { exact: true })).toBeVisible()
    await expect(await canvas.findByRole('cell', { name: '有機煎茶' })).toBeVisible()
  },
}
