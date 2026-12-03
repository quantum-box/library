import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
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

function mockRepository() {
  const originalFetch = window.fetch
  let profile = { ...settings.repository }

  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, window.location.href)
    if (url.pathname === `/v1beta/repos/${organization}/${repository}`) {
      return Response.json({ ...profile, is_public: profile.isPublic, org_username: organization })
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
        description: description ?? profile.description,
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

function SettingsPreview() {
  const [router] = useState(() => {
    const root = createRootRoute()
    const route = createRoute({
      getParentRoute: () => root,
      path: '/$organization/$repository/settings',
      component: () => (
        <RepositorySettingsView
          organization={organization}
          repository={repository}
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
  beforeEach: mockRepository,
} satisfies Meta<typeof SettingsPreview>

export default meta
type Story = StoryObj<typeof meta>

export const RepositoryName: Story = {
  name: 'リポジトリ名の設定',
}
