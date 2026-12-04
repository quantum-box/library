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
import { appendToMarkdown, artifactsRepo, dataRepo, dataset, openMarkdown, organization, stubBackend } from '../stories/repositoryBackendFixtures'
import { ExternalRepositoryView } from './ExternalRepositoryView'

type Props = ComponentProps<typeof ExternalRepositoryView>

function RoutedPreview(props: Props) {
  const [router] = useState(() => {
    const root = createRootRoute({
      component: () => (
        <div className="flex h-[calc(100vh-3rem)] min-h-[520px] w-full overflow-hidden rounded-lg border border-border">
          <ExternalRepositoryView {...props} />
        </div>
      ),
    })
    const repository = createRoute({ getParentRoute: () => root, path: '/$organization/$repository' })
    const org = createRoute({ getParentRoute: () => root, path: '/organizations/$organization' })
    const settings = createRoute({ getParentRoute: () => root, path: '/$organization/$repository/settings' })
    const api = createRoute({ getParentRoute: () => root, path: '/$organization/$repository/api' })
    return createRouter({
      routeTree: root.addChildren([repository, org, settings, api]),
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

export const ArtifactsReading: Story = {
  name: 'Library Git Server の Markdown 閲覧',
  play: async ({ canvasElement }) => {
    await openMarkdown(canvasElement)
  },
}

export const ArtifactsSearchAndHistory: Story = {
  name: 'Library Git Server のファイル検索とコミット履歴',
  play: async ({ canvasElement }) => {
    const page = await openMarkdown(canvasElement)
    const portal = within(canvasElement.ownerDocument.body)
    await expect(page.queryByRole('searchbox', { name: ja['repoBackend.searchFiles'] })).not.toBeInTheDocument()
    await userEvent.click(page.getByRole('button', { name: ja['repoBackend.files'] }))
    const files = within(await portal.findByRole('dialog', { name: ja['repoBackend.files'] }))
    await userEvent.type(files.getByRole('searchbox', { name: ja['repoBackend.searchFiles'] }), 'getting-started')
    await expect(files.queryByRole('button', { name: 'README.md' })).not.toBeInTheDocument()
    await userEvent.click(files.getByRole('button', { name: 'docs/getting-started.md' }))
    await expect(await page.findByRole('heading', { name: 'getting-started' })).toBeVisible()
    await expect(page.getByRole('heading', { name: '開発環境のセットアップ' })).toBeVisible()
    await userEvent.click(page.getByRole('button', { name: ja['repoBackend.commitHistory'] }))
    const history = within(await portal.findByRole('dialog', { name: ja['repoBackend.commitHistory'] }))
    await waitFor(() => expect(history.getByText('Add the team handbook')).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await expect(await page.findByRole('heading', { name: 'getting-started' })).toBeVisible()
  },
}

export const ArtifactsEditing: Story = {
  name: 'Library Git Server のビジュアル編集と自動保存',
  play: async ({ canvasElement }) => {
    const page = await openMarkdown(canvasElement)
    await appendToMarkdown(page, ' 初日に確認してください。')
    await expect(await page.findByText(ja['repoBackend.saved'])).toBeVisible()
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
    await appendToMarkdown(page, ' unsaved draft')
    await expect(await page.findByRole('alert')).toHaveTextContent(ja['repoBackend.conflict'])
    await expect(page.getByText(/unsaved draft/)).toBeVisible()
    await expect(page.queryByRole('searchbox', { name: ja['repoBackend.searchFiles'] })).not.toBeInTheDocument()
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
