import { RecordApiError, requestRepoBackend, type LibraryRepository } from './recordsApi'

export interface GitSource {
  org: string
  repo: string
  operatorId: string
  repoId: string
}

export type TransferOperation = 'fork' | 'move'

export interface GitTransfer {
  operation: TransferOperation
  expected_repo_id: string
  expected_org_id: string
  destination_org: string
  destination_org_id: string
  username: string
}

export interface GitRevision {
  head: string | null
  markdown_count: number
  notebook_count: number
}

export type GitDestination = LibraryRepository & { orgUsername: string, operatorId: string }

type TransferredRepo = {
  id: string
  name: string
  description?: string | null
  username: string
  org_username: string
  organization_id: string
  is_public: boolean
  backend_kind: string
}

function invalidResponse() {
  return new RecordApiError('Invalid Git transfer response', 200, 'invalid-response')
}

export async function previewGitTransfer(source: GitSource, transfer: GitTransfer, signal?: AbortSignal) {
  const result = await requestRepoBackend<GitRevision>(source, 'git/transfer/preview', {
    method: 'POST', body: JSON.stringify(transfer), cache: 'no-store', signal,
  })
  if (!result || (result.head !== null && !/^[0-9a-f]{40}$/.test(result.head))
    || ![result.markdown_count, result.notebook_count].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw invalidResponse()
  }
  return result
}

export async function commitGitTransfer(
  source: GitSource,
  transfer: GitTransfer,
  revision: GitRevision,
): Promise<GitDestination> {
  const result = await requestRepoBackend<TransferredRepo>(source, 'git/transfer', {
    method: 'POST', cache: 'no-store',
    body: JSON.stringify({ transfer, expected_head: revision.head }),
  })
  if (!result || result.is_public !== false || result.backend_kind !== 'cloudflare_artifacts'
    || result.org_username !== transfer.destination_org || result.organization_id !== transfer.destination_org_id
    || result.username !== transfer.username || !result.id
    || (result.id === source.repoId) !== (transfer.operation === 'move')) {
    throw invalidResponse()
  }
  return {
    id: result.id,
    name: result.name,
    description: result.description,
    username: result.username,
    orgUsername: result.org_username,
    operatorId: result.organization_id,
    backendKind: 'CLOUDFLARE_ARTIFACTS',
  }
}
