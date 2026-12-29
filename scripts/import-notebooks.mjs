#!/usr/bin/env node
// Read only committed .ipynb blobs. A dry run never contacts Library or reads credentials.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const MiB = 1024 * 1024
const fullSha = /^[a-f0-9]{40}$/
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function snapshot(source, ref) {
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '-C', source, ...args],
    { maxBuffer: 16 * MiB, stdio: ['ignore', 'pipe', 'pipe'] })
  const commit = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim()
  if (!fullSha.test(commit)) throw new Error('Expected a SHA-1 Git repository')
  const files = []
  let bytes = 0
  for (const line of utf8.decode(git('ls-tree', '-rz', '--full-tree', commit)).split('\0')) {
    const tab = line.indexOf('\t')
    const path = line.slice(tab + 1)
    if (!/\.ipynb$/i.test(path)) continue
    const [mode, type, oid] = line.slice(0, tab).split(' ')
    if (!['100644', '100755'].includes(mode) || type !== 'blob') throw new Error('Not a regular file: ' + path)
    const blob = git('cat-file', 'blob', oid)
    bytes += blob.length
    if (blob.length > 4 * MiB || bytes > 5 * MiB || files.length >= 64) throw new Error('Notebook import exceeds batch limits')
    const content = utf8.decode(blob)
    files.push({ path, oid, content })
  }
  if (!files.length) throw new Error('No tracked notebooks at the requested commit')
  return { commit, files }
}

export async function upload(plan, target, operator, token, request = fetch) {
  if (!/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(target) || !/^tn_[a-z0-9]+$/.test(operator) || !token) {
    throw new Error('Expected --target ORG/REPO, --operator tn_… and a signed-in user token on stdin')
  }
  const call = async (path, body) => {
    const response = await request('https://library-api.txcloud.app/v1beta/repos/' + target + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', body,
      headers: {
        'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
        'x-operator-id': operator, 'x-platform-id': 'tn_01j91h09tpj5ehwbwfwfxpak2b',
      },
    })
    if (!response.ok) throw new Error('Library request failed (' + response.status + ') at ' + target + path)
    return response.json()
  }
  const repo = await call('')
  if (!repo.id || repo.is_public !== false || repo.backend_kind !== 'cloudflare_artifacts' ||
      repo.organization_id !== operator || repo.org_username + '/' + repo.username !== target) {
    throw new Error('Destination must be the specified private Library Git Server repository')
  }
  const { head, notebooks } = await call('/markdown?include_notebooks=true')
  if (head !== null && !fullSha.test(head)) throw new Error('Cannot determine main revision')
  if (plan.files.some(file => notebooks?.includes(file.path))) throw new Error('A notebook path already exists')
  const body = JSON.stringify({
    expected_repo_id: repo.id,
    expected_head: head,
    message: 'Import Jupyter notebooks from ' + plan.commit,
    files: plan.files.map(({ path, content }) => ({ path, content })),
  })
  if (Buffer.byteLength(body) > 5 * MiB) throw new Error('Serialized import exceeds 5 MiB')
  const receipt = await call('/notebooks/import', body)
  if (!fullSha.test(receipt.head) || Object.keys(receipt.files ?? {}).length !== plan.files.length ||
      plan.files.some(file => receipt.files[file.path] !== file.oid)) {
    throw new Error('Unexpected import receipt. Inspect the destination before retrying.')
  }
  return { head: receipt.head, verified: plan.files.length }
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, ref: { type: 'string', default: 'HEAD' },
    target: { type: 'string' }, operator: { type: 'string' }, apply: { type: 'boolean' },
  } })
  if (!values.source) throw new Error('Pass --source /path/to/git/repository [--ref revision]')
  const plan = snapshot(values.source, values.ref)
  if (!values.apply) {
    console.log(JSON.stringify({ commit: plan.commit, files: plan.files.map(({ path, oid }) => ({ path, oid })) }, null, 2))
    return
  }
  if (values.ref !== plan.commit) throw new Error('Pass the full commit SHA from the dry run as --ref')
  if (process.stdin.isTTY) throw new Error('Pipe the signed-in user token to stdin')
  console.log(JSON.stringify(await upload(plan, values.target, values.operator, readFileSync(0, 'utf8').trim())))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
