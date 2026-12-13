import { describe, expect, it } from 'vitest'
import { filterSuggestionItems } from '@blocknote/core'
import { SUPPORTED_LOCALES } from '../../i18n/locales'
import { bodyDictionary } from './dictionary'

describe('localized writing controls', () => {
  it('matches Japanese, the English command and the short command for the same heading', () => {
    const { slash_menu, placeholders } = bodyDictionary('ja', '入力')
    for (const query of ['見出し', 'heading', 'h1']) {
      expect(filterSuggestionItems(Object.values(slash_menu), query)).toContain(slash_menu.heading)
    }
    expect(placeholders.default).toBe('入力')
    expect(slash_menu.heading.title).toContain('見出し')
  })

  it.each(SUPPORTED_LOCALES)('creates a menu for %s without affecting other languages', (locale) => {
    const { slash_menu } = bodyDictionary(locale, 'hint')
    expect(slash_menu.heading.aliases).toContain('h1')
    expect(slash_menu.heading.title.length).toBeGreaterThan(0)
    for (const query of ['todo', 'task', 'checkbox']) {
      expect(filterSuggestionItems(Object.values(slash_menu), query)).toContain(slash_menu.check_list)
    }
  })
})
