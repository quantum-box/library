import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('./auth')>(),
  getValidAuthTokens: vi.fn(async () => null),
}))

import { workloadSetupSnippet, type WorkloadConnection } from './workloadConnectionsApi'

const github: WorkloadConnection = {
  id: 'library-wif-reader-1',
  tenantId: 'tn_acme',
  environment: 'library',
  role: 'READER',
  enabled: true,
  issuer: 'https://token.actions.githubusercontent.com',
  audience: 'tachyon-api/workload-identity',
  subject: 'repo:*',
  githubRepository: 'acme/website',
  githubBranch: 'main',
  createdAt: '2026-12-26T00:00:00Z',
}

describe('workloadSetupSnippet', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('gives a GitHub job the token permission and the connection it uses', () => {
    vi.stubEnv('VITE_LIBRARY_API_BASE_URL', 'https://library-api.txcloud.app')
    expect(workloadSetupSnippet(github, 'acme')).toBe(`permissions:
  contents: read
  id-token: write
env:
  TACHYON_TENANT_ID: tn_acme
  TACHYON_WORKLOAD_IDENTITY_APP_ID: library-wif-reader-1
  TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT: library
steps:
  - run: library --json repo list acme`)
  })

  it('tells any other workload where to put its token', () => {
    vi.stubEnv('VITE_LIBRARY_API_BASE_URL', 'http://localhost:50055')
    const snippet = workloadSetupSnippet(
      { ...github, issuer: 'https://gitlab.com', githubRepository: null, githubBranch: null },
      'acme',
    )
    expect(snippet).toContain('export TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_FILE=')
    expect(snippet).toContain('export LIBRARY_API_BASE_URL=http://localhost:50055')
    expect(snippet).not.toContain('id-token')
  })
})
