import { requestApiKeysGraphQL, type ApiKeyTarget } from './apiKeysApi'
import { configuredLibraryApiBaseUrl } from './libraryGraphql'

export type WorkloadConnectionRole = 'READER' | 'WRITER'

/**
 * A CI job or a backend that reaches the organization by its own OIDC
 * identity (workload identity federation). Nothing here is a secret.
 */
export interface WorkloadConnection {
  id: string
  tenantId: string
  environment: string
  role: WorkloadConnectionRole
  /** False when a removal stopped it but did not finish. */
  enabled: boolean
  issuer: string | null
  audience: string | null
  subject: string | null
  githubRepository: string | null
  githubBranch: string | null
  createdAt: string
}

export type WorkloadTrust =
  | { github: { repository: string; branch?: string } }
  | { cloudflareWorker: { accountId: string; workerId: string } }
  | { oidc: { issuer: string; subject: string; audience?: string } }

const FIELDS = `
  id
  tenantId
  environment
  role
  enabled
  issuer
  audience
  subject
  githubRepository
  githubBranch
  createdAt
`

const LIST_QUERY = `
  query ClientWorkloadConnections($orgUsername: String!) {
    workloadConnections(orgUsername: $orgUsername) {${FIELDS}}
  }
`

const CREATE_MUTATION = `
  mutation ClientCreateWorkloadConnection($input: CreateWorkloadConnectionInput!) {
    createWorkloadConnection(input: $input) {${FIELDS}}
  }
`

const REMOVE_MUTATION = `
  mutation ClientRemoveWorkloadConnection($input: RemoveWorkloadConnectionInput!) {
    removeWorkloadConnection(input: $input)
  }
`

export async function fetchWorkloadConnections(
  target: ApiKeyTarget,
): Promise<WorkloadConnection[]> {
  const data = await requestApiKeysGraphQL<{ workloadConnections: WorkloadConnection[] }>(
    LIST_QUERY,
    { orgUsername: target.orgUsername },
    target,
  )
  return data.workloadConnections
}

export async function createWorkloadConnection(
  target: ApiKeyTarget,
  role: WorkloadConnectionRole,
  trust: WorkloadTrust,
): Promise<WorkloadConnection> {
  const data = await requestApiKeysGraphQL<{ createWorkloadConnection: WorkloadConnection }>(
    CREATE_MUTATION,
    { input: { organizationUsername: target.orgUsername, role, trust } },
    target,
  )
  return data.createWorkloadConnection
}

export async function removeWorkloadConnection(
  target: ApiKeyTarget,
  connectionId: string,
): Promise<void> {
  await requestApiKeysGraphQL<{ removeWorkloadConnection: boolean }>(
    REMOVE_MUTATION,
    { input: { organizationUsername: target.orgUsername, connectionId } },
    target,
  )
}

/** What the reader recognises a connection by. */
export function workloadConnectionName(connection: WorkloadConnection): string {
  return connection.githubRepository ?? connection.subject ?? connection.id
}

/** Told by the token's claims, which are what the connection was given. */
export function isCloudflareWorker(connection: WorkloadConnection): boolean {
  return (
    /^https:\/\/oidc\.cloudflare\.com\/accounts\/[0-9a-f]{32}$/.test(connection.issuer ?? '')
    && /^worker:[\w-]+$/.test(connection.subject ?? '')
  )
}

const DEFAULT_API_BASE_URL = 'https://library-api.txcloud.app'
const DEFAULT_AUDIENCE = 'tachyon-api/workload-identity'

const TOKEN_EXCHANGE_URL =
  'https://api.n1.tachy.one/v1/auth/workload-identities/token/exchange'

/** The part of `tachyon.yaml` that lets a Worker ask for its own token. */
export function workerManifestSnippet(audience: string = DEFAULT_AUDIENCE): string {
  return `worker:
  oidcTokens:
    - binding: TACHYON_WIF
      audience: ${JSON.stringify(audience)}
      alg: RS256`
}

/**
 * Answers a request with the two IDs a connection asks for; neither is secret.
 * Tachyon's build log leaves them out and its runtime log may stay empty, so
 * the response is the one place every Worker can show them.
 */
export const WORKER_IDENTITY_SNIPPET = `const token = await env.TACHYON_WIF.getToken()
const claims = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
const { iss, sub } = JSON.parse(atob(claims))
return Response.json({ iss, sub })`

/** A `fetch` for the Library API that signs in as the Worker. */
export function workerCodeSnippet(
  connection: WorkloadConnection,
  organization: string,
): string {
  return `let session = { token: '', expiresAt: 0 }

async function libraryFetch(env, path, init = {}) {
  if (Date.now() >= session.expiresAt) {
    const response = await fetch('${TOKEN_EXCHANGE_URL}', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: '${connection.id}',
        operatorId: '${connection.tenantId}',
        environment: '${connection.environment}',
        subjectToken: await env.TACHYON_WIF.getToken(),
      }),
    })
    if (!response.ok) throw new Error(\`Tachyon returned \${response.status}\`)
    const { accessToken, expiresIn } = await response.json()
    session = { token: accessToken, expiresAt: Date.now() + (expiresIn - 30) * 1000 }
  }
  const headers = new Headers(init.headers)
  headers.set('Authorization', \`Bearer \${session.token}\`)
  headers.set('x-operator-id', '${connection.tenantId}')
  return fetch('${configuredLibraryApiBaseUrl()}' + path, { ...init, headers, redirect: 'manual' })
}

// const response = await libraryFetch(env, '/v1beta/orgs/${organization}')`
}

/** Settings the `library` CLI reads, ready to paste into the workload. */
export function workloadSetupSnippet(
  connection: WorkloadConnection,
  organization: string,
): string {
  const env: [string, string][] = [
    ['TACHYON_TENANT_ID', connection.tenantId],
    ['TACHYON_WORKLOAD_IDENTITY_APP_ID', connection.id],
    ['TACHYON_WORKLOAD_IDENTITY_ENVIRONMENT', connection.environment],
  ]
  const apiBaseUrl = configuredLibraryApiBaseUrl()
  if (apiBaseUrl !== DEFAULT_API_BASE_URL) env.push(['LIBRARY_API_BASE_URL', apiBaseUrl])

  if (connection.githubRepository) {
    // Only GitHub's token is requested by the CLI, so only there does the
    // audience have to be told to it.
    if (connection.audience && connection.audience !== DEFAULT_AUDIENCE) {
      env.push(['TACHYON_WORKLOAD_IDENTITY_AUDIENCE', connection.audience])
    }
    return [
      'permissions:',
      '  contents: read',
      '  id-token: write',
      'env:',
      ...env.map(([name, value]) => `  ${name}: ${value}`),
      'steps:',
      `  - run: library --json repo list ${organization}`,
    ].join('\n')
  }

  return [
    ...env.map(([name, value]) => `export ${name}=${value}`),
    'export TACHYON_WORKLOAD_IDENTITY_SUBJECT_TOKEN_FILE=/path/to/oidc.jwt',
    `library --json repo list ${organization}`,
  ].join('\n')
}
