import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, within } from 'storybook/test'
import { ja } from '../../i18n/messages/ja'
import { PublicDocsView } from './PublicDocsView'
import { PublicShell } from './PublicShell'

const organization = 'quantumbox'
const repository = 'fielduserguide'

const articles = [
  '開発クレジットで、Field の改善を頼む',
  'ドッグランの受付 ― 事前受付、店頭端末、会員ナンバー',
  '店頭の会計を記録し、営業日を締める',
  '注文を受けてお渡しまで進める',
  'メニューを登録する ― 写真からの追加、売切れ、期間限定',
].map((name, index) => ({ id: `data_${index + 1}`, name, propertyData: [] }))

type Backend = {
  /** Profile read: answered, never answered, or refused as private. */
  profile?: 'ready' | 'pending' | 'private'
  /** Article listing: answered, or never answered. */
  articles?: 'ready' | 'pending'
}

/**
 * Answers the reader's two anonymous reads — the repository profile over
 * REST and the article listing over GraphQL — without a library-api.
 */
function stubBackend({ profile = 'ready', articles: listing = 'ready' }: Backend = {}) {
  return () => {
    const original = window.fetch
    const never = () => new Promise<Response>(() => {})
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, window.location.href)
      if (url.pathname === `/v1beta/repos/${organization}/${repository}`) {
        if (profile === 'pending') return never()
        if (profile === 'private') return Response.json({ message: 'Forbidden' }, { status: 403 })
        return Response.json({
          id: 'repo_fielduserguide',
          name: 'TACHYON Field ユーザーガイド',
          username: repository,
          description: 'TACHYON Fieldのユーザーガイド',
          is_public: true,
          organization_id: 'org_quantumbox',
          org_username: organization,
        })
      }
      if (url.pathname === '/v1/graphql') {
        if (listing === 'pending') return never()
        return Response.json({
          data: {
            repo: {
              id: 'repo_fielduserguide',
              databases: [],
              name: 'TACHYON Field ユーザーガイド',
              dataList: {
                items: articles,
                paginator: {
                  currentPage: 1,
                  itemsPerPage: 100,
                  totalItems: articles.length,
                  totalPages: 1,
                },
              },
              properties: [],
            },
          },
        })
      }
      return original(input, init)
    }
    return () => { window.fetch = original }
  }
}

function RoutedReader() {
  const [router] = useState(() => {
    const root = createRootRoute({
      component: () => (
        <div className="h-[min(48rem,90vh)]">
          <PublicShell>
            <Outlet />
          </PublicShell>
        </div>
      ),
    })
    const index = createRoute({
      getParentRoute: () => root,
      path: '/public/$organization/$repository',
      component: () => <PublicDocsView organization={organization} repository={repository} />,
    })
    const article = createRoute({
      getParentRoute: () => root,
      path: '/public/$organization/$repository/$dataId',
      component: () => <PublicDocsView organization={organization} repository={repository} />,
    })
    const home = createRoute({ getParentRoute: () => root, path: '/home' })
    return createRouter({
      routeTree: root.addChildren([index, article, home]),
      history: createMemoryHistory({
        initialEntries: [`/public/${organization}/${repository}`],
      }),
    })
  })
  return <RouterProvider router={router} />
}

const meta = {
  title: 'Library/Public/Docs reader',
  component: PublicDocsView,
  render: () => <RoutedReader />,
  globals: { locale: 'ja' },
  parameters: { layout: 'fullscreen', controls: { disable: true } },
  beforeEach: stubBackend(),
  args: { organization, repository },
} satisfies Meta<typeof PublicDocsView>

export default meta
type Story = StoryObj<typeof meta>

export const Ready: Story = {
  name: '記事一覧まで読み込み済み',
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    const main = within(await page.findByRole('main'))
    await expect(await main.findByRole('link', { name: articles[0].name })).toBeVisible()
  },
}

export const LoadingArticles: Story = {
  name: '記事一覧を読み込み中',
  beforeEach: stubBackend({ articles: 'pending' }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    const main = within(await page.findByRole('main'))
    await expect(await main.findByText(ja['common.loading'])).toBeVisible()
  },
}

export const LoadingRepository: Story = {
  name: 'リポジトリを読み込み中',
  beforeEach: stubBackend({ profile: 'pending' }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    await expect(await page.findByText(ja['public.openingRepository'])).toBeVisible()
  },
}

export const Private: Story = {
  name: '非公開のリポジトリ',
  beforeEach: stubBackend({ profile: 'private' }),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    await expect(await page.findByText(ja['public.private.title'])).toBeVisible()
  },
}
