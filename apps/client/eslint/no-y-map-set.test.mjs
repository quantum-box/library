import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { ESLint } from 'eslint'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixtureDir = path.join(root, 'src/lib/yjs')
const ruleId = 'library/no-y-map-set'

function messages(result) {
  return result.messages.filter((message) => message.ruleId === ruleId)
}

async function lintFixture(code, basename) {
  if (!/^[\w.-]+\.ts$/.test(basename)) {
    throw new Error(`Fixture name must be a single .ts file, got ${basename}`)
  }
  const filePath = path.join(fixtureDir, basename)
  writeFileSync(filePath, code)
  try {
    const eslint = new ESLint({ cwd: root })
    const [result] = await eslint.lintFiles([path.relative(root, filePath)])
    return result
  } finally {
    rmSync(filePath)
  }
}

const historicalRecordWrite = `
import * as Y from 'yjs'

interface DatabaseRecord {
  id: string
  title: string
}

function writeRecordToYMap(ymap: Y.Map<string>, record: DatabaseRecord) {
  ymap.set('id', record.id)
  ymap.set('title', record.title)
}
`

const fixedRecordWrite = `
import * as Y from 'yjs'
import { setIfChanged } from './setIfChanged'

interface DatabaseRecord {
  id: string
  title: string
}

function writeRecordToYMap(ymap: Y.Map<string>, record: DatabaseRecord) {
  setIfChanged(ymap, 'id', record.id)
  setIfChanged(ymap, 'title', record.title)
}
`

describe('library/no-y-map-set', () => {
  it('flags ymap.set the way RecordsContext did before 8670fea (#401)', async () => {
    const result = await lintFixture(historicalRecordWrite, 'historicalRecordWrite.ts')
    const found = messages(result)
    assert.equal(found.length, 2)
    assert.match(found[0].message, /setIfChanged from src\/lib\/yjs\/setIfChanged\.ts/)
  })

  it('accepts setIfChanged', async () => {
    const result = await lintFixture(fixedRecordWrite, 'fixedRecordWrite.ts')
    assert.deepEqual(messages(result), [])
  })

  it('accepts the raw write inside setIfChanged.ts', async () => {
    const eslint = new ESLint({ cwd: root })
    const [result] = await eslint.lintFiles(['src/lib/yjs/setIfChanged.ts'])
    assert.deepEqual(messages(result), [])
  })

  it('keeps the shared-room writers on setIfChanged', async () => {
    const eslint = new ESLint({ cwd: root })
    const results = await eslint.lintFiles([
      'src/lib/attachments/useWorkspaceAttachments.tsx',
      'src/lib/workflows/workflowSync.ts',
      'src/contexts/DatabaseViewsContext.tsx',
      'src/contexts/RecordsContext.tsx',
      'src/lib/databaseViews/databaseViews.ts',
    ])
    const found = results.flatMap(messages)
    assert.deepEqual(found, [])
  })
})
