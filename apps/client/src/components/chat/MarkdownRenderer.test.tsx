import { fireEvent, render, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ThemeProvider } from '../../contexts/ThemeContext'
import { MarkdownRenderer } from './MarkdownRenderer'

function preview(content: string, allowDetails = true) {
  return render(
    <ThemeProvider>
      <MarkdownRenderer content={content} allowImages={false} allowDetails={allowDetails} />
    </ThemeProvider>,
  ).container
}

it('groups disclosure blocks independently and retains Markdown formatting, nesting and open', () => {
  const root = preview([
    '  <details open>', '', '  <summary><b>Notes</b> on <code>sum</code></summary>', '',
    '1. **Read** this', '2. Try `sum(x)`', '',
    '<details><summary>Hint</summary>Check **both** terms.</details>', '  </details>',
    '<details><summary>Answer</summary>', '- Two', '- Three', '</details>',
    'After the notes',
  ].join('\r\n'))
  const [notes, hint, answer] = root.querySelectorAll('details')
  expect(notes.open).toBe(true)
  expect(notes.querySelector('summary strong')).toHaveTextContent('Notes')
  expect(notes.querySelector('summary code')).toHaveTextContent('sum')
  expect(notes.querySelectorAll('ol li')).toHaveLength(2)
  expect(notes).toContainElement(hint)
  expect(hint.open).toBe(false)
  fireEvent.click(within(hint).getByText('Hint'))
  expect(hint.querySelector('strong')).toHaveTextContent('both')
  expect(hint.open).toBe(true)
  expect(notes).not.toContainElement(answer)
  expect(answer.open).toBe(false)
  expect(answer.querySelectorAll('li')).toHaveLength(2)
  expect(within(root).getByText('After the notes').closest('details')).toBeNull()
})

it('keeps adjacent compact blocks separate, including inside quotes', () => {
  const root = preview('> <details><summary>Q</summary>**Question**</details><details open><summary>A</summary>Answer</details>')
  const [question, answer] = root.querySelectorAll<HTMLDetailsElement>('blockquote > details')
  expect(question.querySelector('strong')).toHaveTextContent('Question')
  expect(question.open).toBe(false)
  expect(answer).toHaveTextContent('Answer')
  expect(answer.open).toBe(true)
})

it('resolves references outside a compact disclosure and preserves the cell attachment policy', () => {
  const content = [
    '[plot]: attachment:plot.png', '',
    '<details open><summary>See also</summary>',
    'Read [lesson][Target]. ![Chart][plot] ![Remote][other]',
    '</details>', '',
    '[target]: lesson.ipynb#cell-id=example',
    '[other]: https://example.org/pixel',
  ].join('\n')
  const { container } = render(
    <ThemeProvider>
      <MarkdownRenderer content={content} allowDetails allowImages={{ 'plot.png': { kind: 'png', value: 'AA==' } }} />
    </ThemeProvider>,
  )
  const details = container.querySelector('details')!
  expect(within(details).getByRole('link', { name: 'lesson' })).toHaveAttribute('href', 'lesson.ipynb#cell-id=example')
  expect(within(details).getByRole('img', { name: 'Chart' })).toHaveAttribute('src', 'data:image/png;base64,AA==')
  expect(container.querySelectorAll('img')).toHaveLength(1)
  expect(container).not.toHaveTextContent('[target]')
})

it('keeps HTML, attributes, remote images and unsafe URLs inert inside disclosures', () => {
  const root = preview([
    '<details><summary><img src="bad"> Title</summary>',
    '<script>ignored()</script>',
    '<iframe src="https://example.org"></iframe>',
    '![tracking](https://example.org/pixel) [invalid](javascript:alert)',
    '<img src="bad" onerror="ignored()">\n</details>',
    '<details open ontoggle="ignored()"><summary>Unsupported</summary>Body</details>',
    '<details><summary onclick="ignored()">Unsupported</summary>Body</details>',
  ].join('\n\n'))
  expect(root.querySelectorAll('details')).toHaveLength(1)
  expect(root.querySelector('script,iframe,img,[onerror],[ontoggle],[onclick],[href^="javascript:"]')).toBeNull()
  expect(root.querySelector('summary')).toHaveTextContent('<img src="bad"> Title')
  expect(root).toHaveTextContent('<script>ignored()</script>')
  expect(root.querySelector('details')).toHaveTextContent('<img src="bad" onerror="ignored()">')
})

it('leaves code, escaped examples, incomplete pairs and chat HTML as text', () => {
  const sample = '<details><summary>More</summary>Body</details>'
  const root = preview([
    '`' + sample + '`', '~~~html\n' + sample + '\n~~~', '    ' + sample,
    '\\<details>\\<summary>Escaped\\</summary>\\</details>',
    '<details><summary>Incomplete\n</details>\n' + sample,
    '</details>', '<details><summary>Unfinished</summary>', 'Keep reading.',
  ].join('\n\n'))
  expect(root.querySelector('details,summary')).toBeNull()
  expect(root).toHaveTextContent(sample)
  expect(root).toHaveTextContent('<details><summary>Unfinished</summary>')
  expect(within(root).getByText('Keep reading.')).toBeVisible()
  expect(preview(sample, false).querySelector('details')).toBeNull()
})

it('does not mistake closing tags in code examples for the end of a disclosure', () => {
  const root = preview([
    '<details><summary>Examples</summary>',
    '    </details>', '',
    '~~~html', '<details><summary>Nested</summary></details>', '~~~', '',
    'Follow `</details>` with a newline.',
    '</details>',
  ].join('\n'))
  expect(root.querySelectorAll('details')).toHaveLength(1)
  expect(root.querySelector('details pre')).toHaveTextContent('</details>')
  expect(root.querySelector('details p')).toHaveTextContent('Follow </details> with a newline.')
})
