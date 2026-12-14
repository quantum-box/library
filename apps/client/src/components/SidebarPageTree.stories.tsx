import { useEffect, useState } from 'react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  RouterProvider,
  useNavigate,
  useParams,
} from '@tanstack/react-router'
import {
  Sidebar,
  SidebarHeader,
  SidebarItem,
  SidebarItemLabel,
  SidebarSection,
  SidebarSectionLabel,
} from '@tachyon-sdk/native-ui'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { FolderGit2 } from 'lucide-react'
import { expect, userEvent, within } from 'storybook/test'
import logoDark from '../assets/brand/library-logo/library-logo-appbar-dark.png'
import logo from '../assets/brand/library-logo/library-logo-appbar.png'
import { useI18n } from '../i18n'
import { fetchLibraryDataDetail } from '../lib/recordsApi'
import { updateLibraryData } from '../lib/libraryTable/libraryDataCrud'
import { RecordBodyEditor } from './RecordBodyEditor'
import { SidebarRepositoryTree } from './SidebarPageTree'

const repository = { organization: 'demo', repository: 'handbook' }
const path = `${repository.organization}/${repository.repository}`
const target = { org: repository.organization, repo: repository.repository }
const bodyProperty = { id: 'body', name: 'Body', typ: 'RichText' as const }

const pages = [
  { id: 'guide', name: '利用ガイド', description: 'Library の使い方と、作業を始めるときに必要な情報をまとめています。' },
  { id: 'intro', parent: 'guide', name: 'はじめに', description: 'チームのページを探し、必要な情報をブックマークします。' },
  { id: 'setup', parent: 'guide', name: '環境セットアップ', description: '開発環境を用意して、ローカルで動作を確認します。' },
  { id: 'development', parent: 'setup', name: '開発環境', description: '依存パッケージをインストールし、開発サーバーを起動します。' },
  { id: 'verification', parent: 'setup', name: '動作確認', description: '変更した画面を開き、必要な操作を一通り確認します。' },
  { id: 'release', name: 'リリースノート', description: 'バージョンごとの変更点と、公開に向けた確認項目です。' },
  { id: 'checklist', parent: 'release', name: '公開前チェック', description: '公開前にリリースノート、動作確認、告知の準備を確認します。' },
  { id: 'data_00000000000000000000000001', name: 'チームルール', description: 'チーム内でのレビューと情報共有の進め方です。' },
]

function stubTreeApi() {
  const original = window.fetch
  let sharedOrder: Record<string, string[]> = {}
  const records = pages.map((page) => ({
    ...page, version: 1, body: JSON.stringify([
      { type: 'paragraph', content: [{ type: 'text', text: page.description, styles: {} }] },
    ]),
  }))
  const parentProperty = { id: 'parent', name: 'parent', displayName: '親ページ', typ: 'PARENT' }
  const data = (page: typeof records[number]) => ({
    id: page.id,
    name: page.name,
    recordVersion: String(page.version),
    propertyData: [
      { propertyId: bodyProperty.id, value: { richText: page.body } },
      ...(page.parent ? [{ propertyId: parentProperty.id, value: { dataIds: [page.parent] } }] : []),
    ],
  })
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, window.location.href)
    if (url.pathname === '/v1/graphql') {
      const { query, variables } = JSON.parse(String(init?.body)) as {
        query: string
        variables: { dataId?: string; orderJson?: string; input?: {
          dataId: string
          propertyData: Array<{ propertyId: string; value: { relation?: string[]; richText?: string } }>
        } }
      }
      const properties = [parentProperty, { ...bodyProperty, typ: 'RICH_TEXT' }]
      if (query.includes('LibraryClientSidebarPageOrder')) {
        return Response.json({ data: { repo: { sidebarPageOrder: JSON.stringify(sharedOrder) } } })
      }
      if (query.includes('LibraryClientUpdateSidebarPageOrder')) {
        sharedOrder = JSON.parse(variables.orderJson ?? '{}') as Record<string, string[]>
        return Response.json({ data: { updateRepoSidebarPageOrder: { id: 'demo-repo', sidebarPageOrder: JSON.stringify(sharedOrder) } } })
      }
      if (query.includes('LibraryClientProperties')) return Response.json({ data: { properties } })
      if (query.includes('LibraryClientDataDetail')) {
        const page = records.find((record) => record.id === variables.dataId)
        return Response.json({ data: { data: page ? data(page) : null, properties } })
      }
      if (query.includes('LibraryClientDataRelations')) {
        const page = records.find((record) => record.id === variables.dataId)
        return Response.json({ data: { data: page ? data(page) : null } })
      }
      if (query.includes('LibraryClientUpdateData')) {
        const page = records.find((record) => record.id === variables.input?.dataId)
        if (page) {
          for (const { propertyId, value } of variables.input?.propertyData ?? []) {
            if (propertyId === parentProperty.id) page.parent = value.relation?.[0]
            if (propertyId === bodyProperty.id && value.richText !== undefined) page.body = value.richText
          }
          page.version++
        }
        return Response.json({ data: { updateData: page ? data(page) : null } })
      }
    }
    const checkpoint = url.pathname.match(/^\/v1beta\/repos\/demo\/handbook\/data\/([^/]+)\/live\/checkpoint$/)
    if (checkpoint) {
      const page = records.find((record) => record.id === checkpoint[1])
      if (!page) return new Response(null, { status: 404 })
      const request = JSON.parse(String(init?.body)) as { body: string; expected_record_version: string }
      if (request.expected_record_version !== String(page.version)) return new Response(null, { status: 409 })
      page.body = request.body
      page.version++
      return Response.json({ record_version: String(page.version) })
    }
    if (url.pathname !== `/v1beta/repos/${path}/data-tree`) return original(input, init)

    const parent = url.searchParams.get('parent_id') ?? undefined
    await new Promise((resolve) => setTimeout(resolve, 450))
    init?.signal?.throwIfAborted()
    return Response.json({
      items: records.filter((page) => page.parent === parent).map(({ id, name }, index) => ({
        id,
        name,
        createdAt: new Date(Date.UTC(2025, 0, index + 1)).toISOString(),
        hasChildren: records.some((page) => page.parent === id),
      })),
      paginator: { total_pages: 1 },
    })
  }
  return () => { window.fetch = original }
}

function SidebarTreePreview() {
  const { t } = useI18n()
  const { recordId } = useParams({ strict: false })
  const navigate = useNavigate()
  const page = pages.find((entry) => entry.id === recordId)
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof fetchLibraryDataDetail>>>()
  useEffect(() => {
    let current = true
    if (recordId) void fetchLibraryDataDetail(recordId, target).then((next) => {
      if (current) setDetail(next)
    })
    return () => { current = false }
  }, [recordId])
  return (
    <div className="flex h-[min(70vh,36rem)] min-h-80 w-full max-w-5xl overflow-hidden rounded-lg border border-border bg-background">
      <Sidebar className="gap-0 p-1.5" aria-label={t('sidebar.navigationLabel')}>
        <SidebarHeader className="h-7 px-1.5">
          <img src={logo} alt="Library" className="h-5 w-auto dark:hidden" />
          <img src={logoDark} alt="Library" className="hidden h-5 w-auto dark:block" />
        </SidebarHeader>
        <SidebarSection className="gap-0 [&:not(:first-child)]:mt-2">
          <SidebarSectionLabel className="h-5 px-1.5 text-2xs">
            {t('sidebar.repositories.heading')}
          </SidebarSectionLabel>
          <SidebarRepositoryTree
            org={repository.organization}
            repo={repository.repository}
            name={path}
            currentPageId={recordId}
            visible
          >
            <SidebarItem asChild className="h-7 px-1.5 text-xs [&_svg]:size-3.5">
              <Link to="/$organization/$repository" params={repository} title={path} aria-label={path} activeOptions={{ exact: true }}>
                <FolderGit2 aria-hidden="true" />
                <SidebarItemLabel>{repository.repository}</SidebarItemLabel>
              </Link>
            </SidebarItem>
          </SidebarRepositoryTree>
        </SidebarSection>
      </Sidebar>
      <main className="min-w-0 flex-1 overflow-auto p-6 sm:p-10" onClickCapture={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          !(event.target instanceof Element)) return
        const anchor = event.target.closest('.library-child-page-link')
        const href = anchor?.getAttribute('href')
        const prefix = `/${path}/data/`
        if (!href?.startsWith(prefix)) return
        event.preventDefault()
        event.stopPropagation()
        void navigate({
          to: '/$organization/$repository/data/$recordId',
          params: { ...repository, recordId: href.slice(prefix.length) },
        })
      }}>
        <p className="mb-3 text-xs text-muted-foreground">{path}</p>
        <h1 className="text-2xl font-semibold">{page?.name ?? 'チームハンドブック'}</h1>
        {page && detail?.item.id === page.id && (
          <RecordBodyEditor
            key={page.id}
            format="richText"
            surface="page"
            value={detail.item.propertyData.find((entry) => entry.propertyId === bodyProperty.id)?.value.richText ?? ''}
            childPageLinkTarget={{ ...target, dataId: page.id }}
            onCommit={async (richText) => {
              await updateLibraryData(target, [bodyProperty], {
                ...detail.item, propertyData: [{ propertyId: bodyProperty.id, value: { richText } }],
              })
              return true
            }}
          />
        )}
      </main>
    </div>
  )
}

function RoutedPreview() {
  const [router] = useState(() => {
    const root = createRootRoute({ component: SidebarTreePreview })
    const repo = createRoute({ getParentRoute: () => root, path: '/$organization/$repository' })
    const page = createRoute({ getParentRoute: () => root, path: '/$organization/$repository/data/$recordId' })
    return createRouter({
      routeTree: root.addChildren([repo, page]),
      history: createMemoryHistory({ initialEntries: [`/${path}`] }),
    })
  })
  return <RouterProvider router={router} />
}

const meta = {
  title: 'Library/Sidebar Page Tree',
  component: RoutedPreview,
  globals: { locale: 'ja' },
  beforeEach: stubTreeApi,
} satisfies Meta<typeof RoutedPreview>

export default meta
type Story = StoryObj<typeof meta>

async function expandBranch(button: HTMLElement) {
  if (button.getAttribute('aria-expanded') === 'false') await userEvent.click(button)
}

export const Expanded: Story = {
  name: 'ページツリー',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expandBranch(await canvas.findByRole('button', { name: `${path} の子ページ` }))
    await expandBranch(await canvas.findByRole('button', { name: '利用ガイド の子ページ' }))
    await expandBranch(await canvas.findByRole('button', { name: '環境セットアップ の子ページ' }))
    const page = await canvas.findByRole('link', { name: '開発環境' })
    await userEvent.click(page)
    await expect(canvas.getByRole('heading', { name: '開発環境' })).toBeVisible()
    await expect(page).toHaveAttribute('aria-current', 'page')
  },
}

export const LazyLoading: Story = {
  name: '遅延読み込み',
}

export const MovePages: Story = {
  name: 'ページ移動',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expandBranch(await canvas.findByRole('button', { name: `${path} の子ページ` }))
    await expect(await canvas.findByRole('link', { name: 'チームルール' })).toBeVisible()
    await userEvent.click(canvas.getByRole('link', { name: 'リリースノート' }))
    await expect(canvas.getByRole('heading', { name: 'リリースノート' })).toBeVisible()
    await expect(await canvas.findByText('バージョンごとの変更点と、公開に向けた確認項目です。')).toBeVisible()
  },
}
