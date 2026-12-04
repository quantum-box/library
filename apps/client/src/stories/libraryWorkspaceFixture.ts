import { authStorageKey, setAuthTokenStorage, type AuthTokens } from '../lib/auth'
import { configuredPlatformId } from '../lib/libraryGraphql'
import type { LibraryRepository } from '../lib/recordsApi'
import { initialPages, parentId, properties, stubRepository } from './databasePageFixtures'
import { artifactsRepo, dataRepo, organization, stubBackend } from './repositoryBackendFixtures'

export const databaseRepo = 'release-notes'
export const databaseDataPath = `/${organization}/${databaseRepo}/data/`
const workspace = { id: 'storybook-team', operatorName: organization, platformTenantId: configuredPlatformId() }
const repositories = [
  { id: 'storybook-git', username: artifactsRepo, name: 'チームハンドブック', backendKind: 'CLOUDFLARE_ARTIFACTS' },
  { id: 'storybook-dataset', username: dataRepo, name: '商品カタログ', backendKind: 'DATA_PLATFORM' },
  { id: 'storybook-db', username: databaseRepo, name: 'リリースノート', backendKind: 'DATABASE' },
] satisfies LibraryRepository[]

const session = {
  accessToken: 'storybook-library-session',
  refreshToken: '',
  expiresAt: 4_102_444_800,
  userId: 'storybook-editor',
  email: 'editor@example.test',
  username: 'storybook-editor',
} satisfies AuthTokens

/** Seed the signed-in UI in memory and keep preview requests inside Storybook. */
export function stubLibraryWorkspace(backendOptions?: Parameters<typeof stubBackend>[0]) {
  return () => {
    const tokens = new Map([[authStorageKey, JSON.stringify(session)]])
    setAuthTokenStorage({
      getItem: (key) => tokens.get(key) ?? null,
      setItem: (key, value) => { tokens.set(key, value) },
      removeItem: (key) => { tokens.delete(key) },
    })

    const originalFetch = window.fetch
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, window.location.href)
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      // Let Vite and the bundled local database load their static resources.
      if (url.origin === window.location.origin && method === 'GET' &&
        !/^\/(?:api|v1|v1beta)(?:\/|$)/.test(url.pathname)) {
        return originalFetch(input, init)
      }
      return Response.json({ message: 'Endpoint is unavailable in this preview' }, { status: 404 })
    }

    const pages = initialPages(databaseDataPath)
    const restoreDatabase = stubRepository(pages, databaseDataPath)
    const restoreBackends = stubBackend(backendOptions)()
    const repositoryFetch = window.fetch

    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, window.location.href)
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      init?.signal?.throwIfAborted()
      if (url.pathname === '/v1beta/repos' && method === 'GET') return Response.json([])
      if (url.pathname === `/v1beta/repos/${organization}/${databaseRepo}/data-tree` && method === 'GET') {
        const parent = url.searchParams.get('parent_id')
        const items = pages.filter((page) => {
          const parentIds = page.propertyData.find((entry) => entry.propertyId === 'parent')?.value.dataIds
          return parent ? parentIds?.includes(parent) : !parentIds?.length
        }).map(({ id, name }) => ({ id, name, hasChildren: id === parentId }))
        return Response.json({ items, paginator: { total_pages: 1 } })
      }
      if (url.pathname === '/v1/graphql' && method === 'POST') {
        const { query, variables } = JSON.parse(String(init?.body)) as {
          query: string
          variables: { org?: string; repo?: string }
        }
        if (query.includes('LibraryClientMeOrganizations')) {
          return Response.json({ data: { me: { id: session.userId, email: session.email, organizations: [workspace] } } })
        }
        if (query.includes('LibraryClientOrganizationRepos')) {
          return Response.json({ data: { organization: { ...workspace, repos: repositories } } })
        }
        if (query.includes('LibraryClientRepoData')) {
          const repo = variables.org === organization && repositories.find(({ username }) => username === variables.repo)
          return Response.json({ data: { repo: repo ? {
            ...repo,
            dataList: { items: repo.username === databaseRepo ? pages : [] },
            properties: repo.username === databaseRepo ? properties : [],
          } : null } })
        }
        if (query.includes('ClientApiKeys')) {
          return Response.json({ data: { apiKeys: [] } })
        }
      }
      return repositoryFetch(input, init)
    }

    return () => {
      restoreBackends()
      restoreDatabase()
      window.fetch = originalFetch
      setAuthTokenStorage()
    }
  }
}
