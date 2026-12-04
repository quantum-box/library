import { useState } from 'react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { AttachmentsProvider } from '../lib/attachments/useWorkspaceAttachments'
import type { LibraryDataItem } from '../lib/recordsApi'
import { DatabaseEditorPage } from './DatabaseEditorPage'

const parentId = 'data_01m1xy86q9c8wwnk6mtpgcd6rn'
const childId = 'data_01m1xy86stfq7bw3zfyyck3ph0'
const longTitleId = 'data_01m1xy86stfq7bw3zfyyck3ph1'
const dataPath = '/acme/handbook/data/'
const properties = [
  { id: 'body', name: 'body', displayName: '本文', typ: 'RICH_TEXT' },
  { id: 'parent', name: 'parent', displayName: '親ページ', typ: 'PARENT' },
  { id: 'status', name: 'status', displayName: 'ステータス', typ: 'STRING' },
]

function paragraph(id: string, text: string) {
  return { id, type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }
}

function initialPages(): LibraryDataItem[] {
  return [
    {
      id: parentId,
      name: 'リリースノート',
      updatedAt: '2026-11-30T08:00:00Z',
      propertyData: [
        { propertyId: 'status', value: { string: '準備中' } },
        {
          propertyId: 'body',
          value: { richText: JSON.stringify([
            paragraph('intro', '公開に向けた準備を進めます。確認事項は子ページにまとめています。'),
            {
              id: 'child-link',
              type: 'paragraph',
              props: { childPage: true },
              content: [{ type: 'link', href: `${dataPath}${childId}`, content: [{ type: 'text', text: '公開前チェック', styles: {} }] }],
            },
            paragraph('next', '必要な資料を確認し、担当者と進捗を共有してください。'),
          ]) },
        },
      ],
    },
    {
      id: childId,
      name: '公開前チェック',
      updatedAt: '2026-11-30T08:00:00Z',
      propertyData: [
        { propertyId: 'parent', value: { dataIds: [parentId] } },
        { propertyId: 'status', value: { string: '進行中' } },
        { propertyId: 'body', value: { richText: JSON.stringify([
          paragraph('child-intro', '公開前に確認する項目をここにまとめます。'),
        ]) } },
      ],
    },
    {
      id: longTitleId,
      name: '新しいサービスの公開に向けた準備と確認事項をまとめたプロジェクトの進行状況および関係者との共有資料',
      updatedAt: '2026-11-30T08:00:00Z',
      propertyData: [
        { propertyId: 'status', value: { string: '進行中' } },
        { propertyId: 'body', value: { richText: JSON.stringify([
          paragraph('long-title-intro', '公開に向けた確認事項と進行状況をここにまとめます。'),
        ]) } },
      ],
    },
  ]
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

/** The story keeps its own in-memory repository and restores fetch on exit. */
function stubRepository() {
  const original = window.fetch
  const pages = initialPages()
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const upsert = url.match(/\/v1beta\/repos\/acme\/handbook\/data\/([^/]+)\/upsert$/)
    if (upsert) {
      const payload = JSON.parse(String(init?.body)) as {
        name: string
        property_data: Array<{ property_id: string; value: { relation?: string[] } }>
      }
      const page: LibraryDataItem = {
        id: upsert[1],
        name: payload.name,
        propertyData: payload.property_data.map((entry) => ({
          propertyId: entry.property_id,
          value: { dataIds: entry.value.relation ?? [] },
        })),
      }
      pages.push(page)
      return json({
        id: page.id,
        name: page.name,
        items: payload.property_data.map((entry) => ({ ...entry, key: entry.property_id })),
      }, 201)
    }
    if (!url.includes('/v1/graphql')) return original(input, init)
    const request = JSON.parse(String(init?.body ?? '{}')) as {
      query: string
      variables: {
        dataId?: string
        input?: {
          dataId?: string
          dataName?: string
          propertyData?: Array<{ propertyId: string; value: Record<string, unknown> }>
        }
      }
    }
    const { query, variables } = request
    const page = pages.find((entry) => entry.id === variables.dataId)
    if (query.includes('LibraryClientCanDeleteData')) return json({ data: { canDeleteData: true } })
    if (query.includes('LibraryClientProperties')) return json({ data: { properties } })
    if (query.includes('LibraryClientDataName')) return json({ data: { data: page ? { name: page.name } : null } })
    if (query.includes('LibraryClientDataRelations')) return json({ data: { data: page ?? null } })
    if (query.includes('LibraryClientDataDetail')) return json({ data: { data: page ?? null, properties } })
    if (query.includes('LibraryClientUpdateData')) {
      const target = pages.find((entry) => entry.id === variables.input?.dataId)
      if (target && variables.input) {
        target.name = variables.input.dataName ?? target.name
        for (const entry of variables.input.propertyData ?? []) {
          const value = entry.value.relation
            ? { dataIds: entry.value.relation as string[] }
            : entry.value
          const index = target.propertyData.findIndex((existing) => existing.propertyId === entry.propertyId)
          const next = { propertyId: entry.propertyId, value }
          if (index < 0) target.propertyData.push(next)
          else target.propertyData[index] = next
        }
      }
      return json({ data: { updateData: target ?? null } })
    }
    if (query.includes('LibraryClientDeleteData')) {
      const index = pages.findIndex((entry) => entry.id === variables.dataId)
      if (index >= 0) pages.splice(index, 1)
      return json({ data: { deleteData: variables.dataId } })
    }
    return json({ data: {} })
  }
  return () => { window.fetch = original }
}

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
  beforeEach: stubRepository,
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
