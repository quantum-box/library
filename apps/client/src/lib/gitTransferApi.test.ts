import { afterEach, describe, expect, it, vi } from 'vitest'
import { commitGitTransfer, previewGitTransfer, type GitTransfer } from './gitTransferApi'
import { requestRepoBackend } from './recordsApi'

vi.mock('./recordsApi', async (original) => ({
  ...await original<typeof import('./recordsApi')>(),
  requestRepoBackend: vi.fn(),
}))

const source = { org: 'personal', repo: 'notes', operatorId: 'org-a', repoId: 'repo-a' }
const move: GitTransfer = {
  operation: 'move', username: 'notes', expected_org_id: 'org-a', expected_repo_id: 'repo-a',
  destination_org: 'lab', destination_org_id: 'org-b',
}
const revision = { head: 'a'.repeat(40), markdown_count: 2, notebook_count: 3 }
const dest = {
  id: 'repo-a', name: 'Notes', username: 'notes', org_username: 'lab', organization_id: 'org-b',
  is_public: false, backend_kind: 'cloudflare_artifacts',
}
const request = vi.mocked(requestRepoBackend)
afterEach(() => request.mockReset())

describe('git transfer', () => {
  it('confirms the exact revision and destination, including a null head on an empty repository', async () => {
    for (const head of [revision.head, null]) {
      const expected = { ...revision, head }
      request.mockResolvedValueOnce(expected).mockResolvedValueOnce(dest)
      const checked = await previewGitTransfer(source, move)
      expect(request).toHaveBeenLastCalledWith(source, 'git/transfer/preview', expect.objectContaining({
        method: 'POST', body: JSON.stringify(move), cache: 'no-store',
      }))
      expect(await commitGitTransfer(source, move, checked)).toMatchObject({
        id: source.repoId, operatorId: 'org-b', orgUsername: 'lab', backendKind: 'CLOUDFLARE_ARTIFACTS',
      })
      expect(request).toHaveBeenLastCalledWith(source, 'git/transfer', expect.objectContaining({
        method: 'POST', body: JSON.stringify({ transfer: move, expected_head: head }), cache: 'no-store',
      }))
    }
  })

  it.each([{ head: undefined }, { head: 'truncated' }, { notebook_count: -1 }])('rejects invalid previews %o', async (patch) => {
    request.mockResolvedValueOnce({ ...revision, ...patch })
    await expect(previewGitTransfer(source, move)).rejects.toMatchObject({ kind: 'invalid-response' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([{ id: 'new' }, { organization_id: 'other' }, { username: 'other' }, { is_public: true }])(
    'does not replace the source in the workspace on a mismatched response %o', async (patch) => {
      request.mockResolvedValueOnce({ ...dest, ...patch })
      await expect(commitGitTransfer(source, move, revision)).rejects.toMatchObject({ kind: 'invalid-response' })
    },
  )

  it('accepts a new ID only on fork', async () => {
    const fork = { ...move, operation: 'fork' } as const
    request.mockResolvedValueOnce(dest).mockResolvedValueOnce({ ...dest, id: 'new' })
    await expect(commitGitTransfer(source, fork, revision)).rejects.toMatchObject({ kind: 'invalid-response' })
    expect(await commitGitTransfer(source, fork, revision)).toMatchObject({ id: 'new' })
  })
})
