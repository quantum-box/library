import { BlockNoteEditor } from '@blocknote/core'
import { expect, it } from 'vitest'
import { localMarkdownSchema, markdownWriter, parseLocalMarkdown } from './localMarkdownBlocks'

function edit(value: string) {
  const initial = parseLocalMarkdown(value)
  const editor = BlockNoteEditor.create({
    schema: localMarkdownSchema,
    initialContent: initial.blocks.length ? initial.blocks : undefined,
  })
  const read = markdownWriter(editor, initial)
  return { editor, read }
}

const fixture = [
  '---', 'title: Local study', '---', '', '## Before', '',
  '* [x] one', '* [ ] two', '', '1.  first', '2.  second', '', '',
  '| left | right |', '| :--- | ---: |', '| 5 | 7 |', '',
  '![attachment](attachment:plot.png)', '',
  '<img src="https://example.org/pixel">', '', '$x^2 + y^2$', '',
  '```python', 'print(2 + 3)', '```', '', '[link]: /target', '',
].join('\r\n')

it.each(['', '    ', '# Heading', '\n\n# Heading\n\n', '\uFEFF' + fixture, '日本語の段落\n次の行\n', '---\n\n# Page\n'])(
  'keeps Markdown unchanged when opening and closing BlockNote (%#)', (source) => {
    expect(edit(source).read()).toBe(source)
  },
)

it('edits one rich block while keeping untouched source, line endings, metadata and media references', () => {
  const text = '\uFEFF' + fixture
  const { editor, read } = edit(text)
  const heading = editor.document.find((block) => block.type === 'heading')!
  expect(heading).toBeDefined()
  editor.updateBlock(heading, { content: [{ type: 'text', text: '変更後', styles: { bold: true } }] })
  expect(read()).toBe(text.replace('## Before', '## **変更後**'))
  expect(editor.document.some((block) => block.type === 'table')).toBe(true)
  // YAML, image, HTML, math, Python and reference definition.
  expect(editor.document.filter((block) => block.type === 'codeBlock')).toHaveLength(6)
  editor.updateBlock(heading, { content: 'Before' })
  expect(read()).toBe(text)
})

it('preserves the disclosure tags when editing a paragraph inside them in BlockNote', () => {
  const source = [
    '<details open>', '<summary>Hint</summary>', '', 'Original', '',
    '[Example](#cell-id=demo)', '', '</details>', '',
  ].join('\r\n')
  const { editor, read } = edit(source)
  const paragraph = editor.document.find(block => block.type === 'paragraph')!
  editor.updateBlock(paragraph, { content: 'Revised' })
  expect(read()).toBe(source.replace('Original', 'Revised'))
})

it('writes a new Markdown cell, adds a block between two others and handles deleting it', () => {
  const { editor, read } = edit('')
  editor.updateBlock(editor.document[0], { type: 'heading', props: { level: 2 }, content: 'Result' })
  expect(read()).toBe('## Result')
  const [paragraph] = editor.insertBlocks([{ type: 'paragraph', content: 'Answer' }], editor.document[0], 'after')
  expect(read()).toBe('## Result\n\nAnswer')
  editor.removeBlocks([paragraph])
  expect(read()).toBe('## Result')
})

it('edits inert markup literally and keeps relative links and trailing newlines', () => {
  const { editor, read } = edit('[see](./notes.md)\n\n![a](attachment:x)\n')
  editor.updateBlock(editor.document[1], { content: '![chart](attachment:x)' })
  expect(read()).toBe('[see](./notes.md)\n\n![chart](attachment:x)\n')
})

it('retains Python fences in a .md file so the edited code can run again in the preview', () => {
  const value = '# 分析\n\n```python\nprint(1)\n```\n\n[Info](file.md)\n'
  const { editor, read } = edit(value)
  const python = editor.document[1]
  expect(python.type).toBe('codeBlock')
  editor.updateBlock(python, { content: 'if True:\n    print("分析")' })
  expect(read()).toBe(value.replace('print(1)', 'if True:\n    print("分析")'))
})

it('keeps the original text around a reordered or deleted block', () => {
  const { editor, read } = edit('\n# First\n\nSecond\n\n*unchanged*\n')
  const [first, second] = editor.document
  editor.removeBlocks([second])
  editor.insertBlocks([{ type: 'paragraph', content: 'New' }], first, 'after')
  expect(read()).toBe('\n# First\n\nNew\n\n*unchanged*\n')
  editor.removeBlocks([first])
  expect(read()).toBe('\nNew\n\n*unchanged*\n')
})
