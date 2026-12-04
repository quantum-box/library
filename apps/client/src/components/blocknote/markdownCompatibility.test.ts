import { describe, expect, it } from 'vitest'
import { supportsVisualMarkdown } from './markdownCompatibility'

describe('Git Markdown editor compatibility', () => {
  it.each([
    '',
    '# Handbook\n\nA **bold** introduction.\n\n- First item\n- Second item\n',
    '# Team\n\nRead the [guide](docs/guide.md).\n\n1. Install dependencies\n2. Run checks\n',
  ])('opens ordinary Markdown in the visual editor (%j)', (markdown) => {
    expect(supportsVisualMarkdown(markdown)).toBe(true)
  })

  it.each([
    '---\ntitle: Handbook\n---\n\n# Handbook',
    '# Handbook\n\n<!-- Keep this Git metadata -->\n',
    'One footnote.[^note]\n\n[^note]: Keep this reference.\n',
  ])('keeps Markdown that would lose content in source mode (%j)', (markdown) => {
    expect(supportsVisualMarkdown(markdown)).toBe(false)
  })
})
