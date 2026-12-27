import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('./auth')>(),
  getValidAuthTokens: vi.fn(async () => null),
}))

import {
  isCloudflareWorker,
  WORKER_IDENTITY_SNIPPET,
  workerCodeSnippet,
  workerManifestSnippet,
  workloadSetupSnippet,
  type WorkloadConnection,
} from './workloadConnectionsApi'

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

const issuer = 'https://oidc.cloudflare.com/accounts/0123456789abcdef0123456789abcdef'
const worker: WorkloadConnection = {
  ...github,
  issuer,
  subject: 'worker:fedcba98',
  githubRepository: null,
  githubBranch: null,
}

describe('isCloudflareWorker', () => {
  it('knows a Worker by its issuer and subject', () => {
    expect(isCloudflareWorker(worker)).toBe(true)
    expect(isCloudflareWorker(github)).toBe(false)
    expect(isCloudflareWorker({ ...worker, issuer: `${issuer}/federated` })).toBe(false)
    expect(isCloudflareWorker({ ...worker, issuer: null, subject: null })).toBe(false)
  })
})

/** Runs a snippet as its reader would, with `return` handing back the result. */
function run(code: string, names: Record<string, unknown>) {
  const body = `return (async () => { ${code} })()`
  return new Function(...Object.keys(names), body)(...Object.values(names)) as Promise<unknown>
}

describe('Worker snippets', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('asks for a token with the audience the connection accepts', () => {
    expect(workerManifestSnippet()).toContain('audience: "tachyon-api/workload-identity"')
    expect(workerManifestSnippet('https://api.example.com')).toContain(
      'audience: "https://api.example.com"',
    )
  })

  it('logs only the two claims the form asks for', async () => {
    const claims = { iss: issuer, sub: 'worker:fedcba98', aud: 'x', jti: '???>>>' }
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
    const log = vi.fn()
    await run(WORKER_IDENTITY_SNIPPET, {
      env: { TACHYON_WIF: { getToken: async () => `h.${payload}.s` } },
      console: { log },
    })
    expect(log.mock.calls).toEqual([[{ iss: issuer, sub: 'worker:fedcba98' }]])
  })

  it('exchanges the Worker token once and calls Library with the result', async () => {
    vi.stubEnv('VITE_LIBRARY_API_BASE_URL', 'https://library-api.txcloud.app')
    const getToken = vi.fn(async () => 'worker-jwt')
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async (url) =>
      Response.json(url.includes('/token/exchange') ? { accessToken: 'short', expiresIn: 300 } : {}))
    await run(
      `${workerCodeSnippet(worker, 'acme')}
      await libraryFetch(env, '/v1beta/orgs/acme')
      await libraryFetch(env, '/v1beta/orgs/acme', { headers: { Accept: 'application/json' } })`,
      { env: { TACHYON_WIF: { getToken } }, fetch },
    )

    expect(getToken).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.n1.tachy.one/v1/auth/workload-identities/token/exchange',
      'https://library-api.txcloud.app/v1beta/orgs/acme',
      'https://library-api.txcloud.app/v1beta/orgs/acme',
    ])
    expect(JSON.parse(fetch.mock.calls[0][1].body as string)).toEqual({
      appId: worker.id,
      operatorId: 'tn_acme',
      environment: 'library',
      subjectToken: 'worker-jwt',
    })
    expect(Object.fromEntries(fetch.mock.calls[2][1].headers as Headers)).toEqual({
      accept: 'application/json',
      authorization: 'Bearer short',
      'x-operator-id': 'tn_acme',
    })
  })

  it('stops when Tachyon refuses the Worker', async () => {
    const fetch = vi.fn(async () => new Response('', { status: 401 }))
    await expect(
      run(`${workerCodeSnippet(worker, 'acme')}
      await libraryFetch(env, '/v1beta/orgs/acme')`, {
        env: { TACHYON_WIF: { getToken: async () => 'worker-jwt' } },
        fetch,
      }),
    ).rejects.toThrow('Tachyon returned 401')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
