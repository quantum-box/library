import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { snapshot, upload } from './import-notebooks.mjs'

const content = '\ufeff{"nbformat":4,"metadata":{"name":"計算"},"cells":[]}\r\n'
const head = 'f'.repeat(40)
const files = [{ path: 'notes/計算.ipynb', oid: 'b'.repeat(40), content }]
const plan = { commit: 'a'.repeat(40), files }
const repo = { id: 'rp_study', org_username: 'me', username: 'study', is_public: false, organization_id: 'tn_sample', backend_kind: 'cloudflare_artifacts' }
const destination = ['me/study', 'tn_sample', 'test-only']
const ok = data => ({ ok: true, json: async () => data })

test('only exact regular Git blobs are read, including the BOM and trailing newline', t => {
  const dir = mkdtempSync(join(tmpdir(), 'library-import-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args]).toString().trim()
  git('init', '-q')
  mkdirSync(join(dir, 'notes'))
  writeFileSync(join(dir, files[0].path), content)
  writeFileSync(join(dir, 'ignore.md'), 'do not send')
  git('add', '.')
  git('commit', '-qm', 'source')
  const commit = git('rev-parse', 'HEAD')
  const oid = git('rev-parse', 'HEAD:' + files[0].path)
  writeFileSync(join(dir, files[0].path), 'uncommitted')
  writeFileSync(join(dir, 'untracked.ipynb'), 'untracked')
  assert.deepEqual(snapshot(dir, commit), { commit, files: [{ ...files[0], oid }] })
  symlinkSync('ignore.md', join(dir, 'alias.ipynb'))
  git('add', 'alias.ipynb')
  git('commit', '-qm', 'symlink')
  assert.throws(() => snapshot(dir, 'HEAD'), /regular file/)
})

test('checks destination and revision and verifies every ID after a single import', async () => {
  let posts = 0
  const request = async (url, init) => {
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers['x-operator-id'], 'tn_sample')
    if (url.endsWith('/me/study')) return ok(repo)
    if (url.endsWith('/markdown?include_notebooks=true')) return ok({ head: null, paths: [] })
    assert.ok(url.endsWith('/me/study/notebooks/import'))
    assert.equal(init.method, 'POST')
    const payload = JSON.parse(init.body)
    assert.equal(payload.expected_head, null)
    assert.equal(payload.expected_repo_id, repo.id)
    assert.deepEqual(payload.files, [{ path: files[0].path, content }])
    assert.ok(payload.message.includes(plan.commit))
    posts++
    return ok({ head, files: { [files[0].path]: files[0].oid } })
  }
  assert.deepEqual(await upload(plan, ...destination, request), { head, verified: 1 })
  assert.equal(posts, 1)
})

test('never sends contents to public, non-Git, mismatched or occupied destinations', async () => {
  for (const change of [{ is_public: true }, { backend_kind: 'database' }, { organization_id: 'tn_other' }, { username: 'other' }, {}]) {
    let sent = false
    await assert.rejects(upload(plan, ...destination, async (url, init) => {
      if (init.body) sent = true
      return ok(url.endsWith('/study') ? { ...repo, ...change } : { head, notebooks: [files[0].path] })
    }), /Destination|already exists/)
    assert.equal(sent, false)
  }
})

test('does not retry conflicts or accept a receipt with a different blob', async () => {
  for (const response of [{ ok: false, status: 409 }, ok({ head, files: { [files[0].path]: head } })]) {
    let posts = 0
    await assert.rejects(upload(plan, ...destination, async (url, init) => {
      if (init.method === 'GET') return ok(url.endsWith('/study') ? repo : { head, notebooks: [] })
      posts++
      assert.equal(JSON.parse(init.body).expected_head, head)
      return response
    }), /409|receipt/)
    assert.equal(posts, 1)
  }
})
