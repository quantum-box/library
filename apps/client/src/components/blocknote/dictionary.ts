import { de, en, es, fr, it, ja, ko, pt, ru, zh, zhTW } from '@blocknote/core/locales'
import type { Locale } from '../../i18n'

const dictionaries = {
  de, en, es, fr, it, ja, ko, 'pt-BR': pt, ru, 'zh-Hans': zh, 'zh-Hant': zhTW,
} satisfies Record<Locale, typeof en>

const shortcuts: Partial<Record<keyof typeof en.slash_menu, string[]>> = {
  check_list: ['todo', 'to-do', 'task'],
  bullet_list: ['bullets'],
  toggle_list: ['toggle'],
  code_block: ['snippet'],
}

/** Preserve familiar English commands alongside translated names and aliases. */
export function bodyDictionary(locale: Locale, placeholder: string) {
  const dictionary = dictionaries[locale]
  const slash_menu = { ...dictionary.slash_menu }
  for (const key of Object.keys(slash_menu) as (keyof typeof slash_menu)[]) {
    const item = slash_menu[key]
    const english = en.slash_menu[key]
    slash_menu[key] = {
      ...item,
      aliases: [...new Set([...item.aliases, english.title, ...english.aliases, ...shortcuts[key] ?? []])],
    }
  }
  return {
    ...dictionary,
    slash_menu,
    placeholders: { ...dictionary.placeholders, default: placeholder },
  }
}
