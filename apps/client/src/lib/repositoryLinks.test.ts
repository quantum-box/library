import { describe, expect, it } from 'vitest'
import { documentHash, readDocumentHash, resolveDocumentLink } from './repositoryLinks'

const from = 'topics/algebra/index.ipynb'
const lesson = 'notes/lesson.ipynb'
const sibling = 'topics/algebra/lesson.ipynb'
const unicode = 'notes/図と表 + #1 & 50%.IPYNB'
const files = new Set([from, lesson, sibling, unicode, 'README.md'])
const resolve = (href: string) => resolveDocumentLink(from, href, files)

describe('links in Git-backed documents', () => {
  it('uses the source folder, with case-sensitive Git paths and Jupyter cell anchors', () => {
    expect(resolve('lesson.ipynb')?.path).toBe(sibling)
    expect(resolve('./lesson.ipynb?download=1#cell-id=Step_1')).toEqual({ path: sibling, cellId: 'Step_1' })
    expect(resolve('../../notes/lesson.ipynb#cell-id=step-2')).toEqual({ path: lesson, cellId: 'step-2' })
    expect(resolve('#cell-id=examples')).toEqual({ path: from, cellId: 'examples' })
    expect(resolve('../../README.md')?.path).toBe('README.md')
    expect(resolveDocumentLink('README.md', 'notes/lesson.ipynb', files)?.path).toBe(lesson)
    expect(resolve('LESSON.ipynb')).toBeNull()
    expect(resolve('index.ipynb#cell-id=bad%2Fid')?.cellId).toBeUndefined()
  })

  it('round trips a filename with URL delimiters exactly once', () => {
    const next = resolve('../../notes/図と表%20+%20%231%20%26%2050%25.IPYNB#cell-id=chart')!
    expect(next).toEqual({ path: unicode, cellId: 'chart' })
    expect(readDocumentHash('/team/books?x=1#' + documentHash(next))).toEqual(next)
    expect(readDocumentHash('/team/books?file=private.ipynb')).toBeUndefined()
    expect(readDocumentHash('/team/books#not-a-file')).toBeUndefined()
  })

  it('cannot escape the repo or request unlisted documents', () => {
    for (const href of [
      'missing.ipynb', '../../../notes/lesson.ipynb', '../../%2e%2e/notes/lesson.ipynb',
      '/notes/lesson.ipynb', '..\\..\\notes\\lesson.ipynb', '../../notes%2flesson.ipynb',
      'x%5cy.ipynb', '%ZZ.ipynb', 'bad%0Aname.ipynb',
    ]) expect(resolve(href), href).toBeNull()
    expect(resolveDocumentLink(from, '#cell-id=secret', new Set())).toBeNull()
  })

  it('leaves external links and unrelated references with the Markdown renderer', () => {
    for (const href of [
      'https://example.org/lesson.ipynb', '//example.org/lesson.ipynb', 'mailto:hi@example.org',
      'attachment:chart.png', 'file:/notes/lesson.ipynb', 'example.py', '#section',
    ]) expect(resolve(href), href).toBeUndefined()
  })
})
