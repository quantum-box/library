import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { expect, userEvent, within } from 'storybook/test'
import { ja } from '../i18n/messages/ja'
import type { RepositoryMetadataUpdate, RepositorySettingsData } from '../lib/repositorySettingsApi'
import { RepositorySettingsView } from './RepositorySettingsView'

const organization = 'quantumbox'
const repository = 'fielduserguide'
const settings: RepositorySettingsData = {
  repository: {
    id: 'repo_fielduserguide_demo',
    username: repository,
    name: repository,
    description: 'TACHYON Field の基本操作と使い方をまとめたガイドです。',
    isPublic: true,
  },
  properties: [{ id: 'prop-body', name: 'body', displayName: '本文', typ: 'RICH_TEXT' }],
  policies: [],
}

function mockRepository(git = false) {
  const originalFetch = window.fetch
  let profile = { ...settings.repository, isPublic: !git }

  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, window.location.href)
    if (url.pathname === `/v1beta/repos/${organization}/${repository}`) {
      return Response.json({ ...profile, is_public: profile.isPublic, org_username: organization })
    }
    if (git && url.pathname.endsWith('/git/transfer/preview')) {
      return Response.json({ head: '5fc3a7ef'.repeat(5), markdown_count: 3, notebook_count: 12 })
    }
    if (git && url.pathname.endsWith('/git/transfer')) {
      const { transfer } = JSON.parse(String(init?.body))
      return Response.json({
        id: transfer.operation === 'move' ? profile.id : 'repo_demo_fork',
        name: profile.name, username: transfer.username, org_username: transfer.destination_org,
        organization_id: transfer.destination_org_id, backend_kind: 'cloudflare_artifacts', is_public: false,
      })
    }
    if (url.pathname !== '/v1/graphql') return originalFetch(input, init)

    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string
      variables?: { input?: RepositoryMetadataUpdate }
    }
    if (query.includes('LibraryClientRepositorySettings(')) {
      return Response.json({ data: { repo: { ...profile, policies: settings.policies }, properties: settings.properties } })
    }
    if (query.includes('LibraryClientUpdateRepository(')) {
      const { name, description, isPublic } = variables?.input ?? {}
      profile = {
        ...profile,
        name: name ?? profile.name,
        description: description ?? null,
        isPublic: isPublic ?? profile.isPublic,
      }
      return Response.json({ data: { updateRepo: profile } })
    }
    if (query.includes('LibraryClientRepositoryMembers(')) {
      return Response.json({ data: { repo: { id: profile.id, members: [] } } })
    }
    if (query.includes('LibraryClientRichTextTemplates(')) {
      return Response.json({ data: { richTextTemplates: [] } })
    }
    if (query.includes('query ExternalSyncBindings(')) {
      return Response.json({ data: { externalSyncBindings: [] } })
    }
    return new Response(null, { status: 501 })
  }

  return () => { window.fetch = originalFetch }
}

function SettingsPreview({ git = false }: { git?: boolean }) {
  const [router] = useState(() => {
    const root = createRootRoute()
    const route = createRoute({
      getParentRoute: () => root,
      path: '/$organization/$repository/settings',
      component: () => (
        <RepositorySettingsView
          organization={organization}
          repository={repository}
          operatorId={git ? 'org_demo' : undefined}
          externalRepository={git}
          gitTransfer={git ? {
            organizations: [
              { id: 'org_demo', label: organization, platformTenantId: 'platform' },
              { id: 'org_lab', label: 'research-lab', platformTenantId: 'platform' },
            ],
            onTransferred: () => {},
          } : undefined}
          onDeleteRepository={async () => {}}
        />
      ),
    })
    return createRouter({
      routeTree: root.addChildren([route]),
      history: createMemoryHistory({ initialEntries: [`/${organization}/${repository}/settings`] }),
    })
  })

  return <div className="flex h-[calc(100dvh-3rem)] min-h-96"><RouterProvider router={router} /></div>
}

const meta = {
  title: 'Library/Repository settings',
  component: SettingsPreview,
  globals: { locale: 'ja' },
  parameters: { layout: 'fullscreen' },
  beforeEach: ({ args }) => mockRepository(args.git),
} satisfies Meta<typeof SettingsPreview>

export default meta
type Story = StoryObj<typeof meta>

export const RepositoryName: Story = {
  name: 'リポジトリ名の設定',
}

export const GitTransfer: Story = {
  name: '非公開 Git リポジトリの移動と Fork',
  args: { git: true },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement)
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(await page.findByRole('button', { name: ja['gitTransfer.move'] }))
    const dialog = within(await body.findByRole('dialog'))
    await userEvent.click(dialog.getByRole('combobox'))
    await userEvent.click(await body.findByRole('option', { name: 'research-lab' }))
    await userEvent.click(dialog.getByRole('button', { name: ja['gitTransfer.review'] }))
    await expect(await dialog.findByText('research-lab/fielduserguide')).toBeVisible()
    await expect(dialog.getByText(ja['gitTransfer.privacy'])).toBeVisible()
  },
}
