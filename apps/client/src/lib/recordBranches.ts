import { requestRepoBackend } from './recordsApi'
import { forgetData } from './libraryReadCache'
import { notifyDataTreeChanged } from './ui/workspaceEvents'
import { shareableUrl } from './shareUrl'
import type { LibraryRepoTarget } from './libraryTable/libraryDataCrud'

export type BranchStatus = 'draft' | 'open' | 'changes_requested' | 'approved' | 'merged' | 'closed'
export type ProposalAction = 'submit' | 'comment' | 'request_changes' | 'approve' | 'merge' | 'close'

export interface BranchSummary {
  id: string
  name: string
  authorId: string
  isAuthor: boolean
  revision: string
  status: BranchStatus
  title: string | null
  description: string | null
  recordCount: number
  createdAt: string
  updatedAt: string
}

export interface BranchField {
  propertyId: string
  key: string
  label: string
  typeKey: string
  relationDatabaseId: string | null
  base: unknown
  main: unknown
  proposed: unknown
  changed: boolean
  conflict: boolean
  editable: boolean
}

export interface BranchRecord {
  repo: string
  repoId: string
  repoName: string
  databaseId: string
  dataId: string
  baseVersion: string | null
  mainVersion: string | null
  mergedVersion: string | null
  name: string
  baseName: string | null
  mainName: string | null
  nameChanged: boolean
  nameConflict: boolean
  fields: BranchField[]
  issue: 'record_replaced' | 'record_deleted' | 'history_missing' | 'schema_changed' | 'relation_sync' | 'relation_missing' | null
}

export interface BranchDetail {
  branch: BranchSummary
  records: BranchRecord[]
  reviews: Array<{
    revision: string
    actorId: string
    action: ProposalAction | 'edit'
    message: string | null
    createdAt: string
  }>
  hasChanges: boolean
  hasConflicts: boolean
  relationNames: Record<string, Record<string, string>>
}

export interface BranchPage {
  items: BranchSummary[]
  nextPage: number | null
}

export interface BranchSource {
  dataId: string
  name: string
  baseVersion?: string
}

export type Choice = 'main' | 'branch'
export type RecordEdit = { repo: string } & (
  | { operation: 'edit'; dataId?: string; baseVersion?: string; name?: string; values?: Array<{ propertyId: string; value: unknown }> }
  | { operation: 'resolve'; dataId: string; expectedMainVersion: string; nameChoice?: Choice; choices: Record<string, Choice> }
  | { operation: 'remove'; dataId: string }
)

export interface ProposalInput {
  action: ProposalAction
  message?: string
  title?: string
  description?: string
}

export function branchUrl({ org, repo }: LibraryRepoTarget, id: string) {
  const address = new URL(shareableUrl(window.location.href))
  address.pathname = `/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/data`
  address.search = new URLSearchParams({ branch: id }).toString()
  address.hash = ''
  return address.toString()
}

export function listBranches(target: LibraryRepoTarget, page: number, signal?: AbortSignal) {
  return requestRepoBackend<BranchPage>(target, `branches?page=${page}`, { signal })
}

export function fetchBranch(target: LibraryRepoTarget, id: string, signal?: AbortSignal) {
  return requestRepoBackend<BranchDetail>(target, `branches/${encodeURIComponent(id)}`, { signal })
}

function post(target: LibraryRepoTarget, path: string, payload: unknown) {
  return requestRepoBackend<BranchDetail>(target, path, { method: 'POST', body: JSON.stringify(payload) })
}

export function createBranch(target: LibraryRepoTarget, name: string, source?: BranchSource) {
  return post(target, 'branches', { name, dataId: source?.dataId, baseVersion: source?.baseVersion })
}

export function editBranch(target: LibraryRepoTarget, branch: BranchSummary, input: RecordEdit) {
  return post(target, `branches/${encodeURIComponent(branch.id)}/records`, { ...input, expectedRevision: branch.revision })
}

export async function reviewBranch(target: LibraryRepoTarget, branch: BranchSummary, input: ProposalInput) {
  const result = await post(target, `branches/${encodeURIComponent(branch.id)}/actions`, { ...input, expectedRevision: branch.revision })
  if (input.action === 'merge' && result.branch.status === 'merged') {
    // A merge may change more than the current detail and more than one
    // listing. No draft value belongs in the device's main read cache.
    const repos = new Set<string>()
    await Promise.allSettled(result.records.map(({ dataId, repoId, repo }) => {
      repos.add(repo)
      return forgetData({ org: target.org, repo, databaseId: repoId }, dataId)
    }))
    for (const repo of repos) notifyDataTreeChanged({ org: target.org, repo })
  }
  return result
}
