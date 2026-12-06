import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { ESLint } from 'eslint'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ruleId = 'library/external-blank-target'

function messages(result) {
  return result.messages.filter((message) => message.ruleId === ruleId)
}

async function lint(code, filename) {
  const eslint = new ESLint({ cwd: root })
  const [result] = await eslint.lintText(code, { filePath: path.join(root, filename) })
  return result
}

const historicalAnchor = `
export function SourceLink({ href }: { href: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">Open source</a>
}
`

const directHandler = `
import { handleExternalLinkClick } from './openExternalUrl'
export function SourceLink({ href }: { href: string }) {
  return <a href={href} target="_blank" rel="noreferrer" onClick={handleExternalLinkClick}>Open source</a>
}
`

const wrappedHandler = `
import { handleExternalLinkClick } from './openExternalUrl'
export function SourceLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        event.stopPropagation()
        handleExternalLinkClick(event)
      }}
    >
      Open source
    </a>
  )
}
`

describe('library/external-blank-target', () => {
  it('flags the target="_blank" anchor added in 308a424 (#423)', async () => {
    const result = await lint(historicalAnchor, 'src/components/HistoricalSourceLink.tsx')
    const found = messages(result)
    assert.equal(found.length, 1)
    assert.match(found[0].message, /handleExternalLinkClick from src\/lib\/desktop\/openExternalUrl\.ts/)
  })

  it('accepts onClick={handleExternalLinkClick}', async () => {
    const result = await lint(directHandler, 'src/components/DirectSourceLink.tsx')
    assert.deepEqual(messages(result), [])
  })

  it('accepts a click wrapper that calls handleExternalLinkClick', async () => {
    const result = await lint(wrappedHandler, 'src/components/WrappedSourceLink.tsx')
    assert.deepEqual(messages(result), [])
  })

  it('keeps RepositoryStrategyView on the desktop opener', async () => {
    const eslint = new ESLint({ cwd: root })
    const [result] = await eslint.lintFiles(['src/components/RepositoryStrategyView.tsx'])
    assert.deepEqual(messages(result), [])
  })
})
