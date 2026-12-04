import { useState } from 'react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { AttachmentsProvider } from '../lib/attachments/useWorkspaceAttachments'
import { childId, longTitleId, parentId, stubRepository } from '../stories/databasePageFixtures'
import { DatabaseEditorPage } from './DatabaseEditorPage'

function PageStory({ initialId }: { initialId: string }) {
  const [dataId, setDataId] = useState(initialId)
  return (
    <AttachmentsProvider>
      <TooltipProvider>
        <div className="flex h-[calc(100vh-3rem)] min-h-[600px] w-full overflow-hidden rounded-lg border border-border bg-background">
          <DatabaseEditorPage
            dataId={dataId}
            org="acme"
            repo="handbook"
            repoLabel="Handbook"
            onBack={() => setDataId(parentId)}
            onOpenData={setDataId}
          />
        </div>
      </TooltipProvider>
    </AttachmentsProvider>
  )
}

function RoutedPageStory({ initialId }: { initialId: string }) {
  const [router] = useState(() => {
    const rootRoute = createRootRoute({ component: () => <PageStory initialId={initialId} /> })
    return createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) })
  })
  return <RouterProvider router={router} />
}

const meta = {
  title: 'Library/DataEditorPage',
  component: RoutedPageStory,
  globals: { locale: 'ja' },
  parameters: { layout: 'fullscreen' },
  beforeEach: () => stubRepository(),
} satisfies Meta<typeof RoutedPageStory>

export default meta
type Story = StoryObj<typeof meta>

export const ParentPage: Story = {
  name: 'データ画面と子ページ',
  args: { initialId: parentId },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const link = await canvas.findByRole('link', { name: /^公開前チェック$/ }, { timeout: 15_000 })
    await expect(canvas.getByTestId('data-editor-title')).toHaveTextContent('リリースノート')
    await expect(within(canvasElement.querySelector('header')!).getByText('リリースノート')).toBeVisible()
    await userEvent.click(link)
    await expect(await canvas.findByRole('navigation', { name: 'ページの階層' }, { timeout: 15_000 })).toBeVisible()
    await expect(canvas.getByTestId('data-editor-title')).toHaveTextContent('公開前チェック')
    await userEvent.click(canvas.getByRole('link', { name: /^リリースノート$/ }))
    await expect(canvas.getByTestId('data-editor-title')).toHaveTextContent('リリースノート')
  },
}

export const ChildPage: Story = {
  name: '子ページのデータ画面',
  args: { initialId: childId },
}

export const LongTitle: Story = {
  name: '長いタイトルのデータ画面',
  args: { initialId: longTitleId },
}
