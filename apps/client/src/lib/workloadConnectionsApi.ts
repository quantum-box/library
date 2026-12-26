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

const DEFAULT_API_BASE_URL = 'https://library-api.txcloud.app'
const DEFAULT_AUDIENCE = 'tachyon-api/workload-identity'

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
