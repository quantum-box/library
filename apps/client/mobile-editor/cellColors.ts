import { COLORS_DARK_MODE_DEFAULT, COLORS_DEFAULT } from '@blocknote/core'

const rules = (colors: typeof COLORS_DEFAULT) =>
  Object.entries(colors).map(([name, { text, background }]) => `
    .bn-editor :is(td, th)[data-text-color="${name}"] { color: ${text}; }
    .bn-editor :is(td, th)[data-background-color="${name}"] { background-color: ${background}; }`).join('')

/** BlockNote stores a color on table cells but styles it only on blocks. */
export const cellColors = () =>
  `${rules(COLORS_DEFAULT)} @media (prefers-color-scheme: dark) { ${rules(COLORS_DARK_MODE_DEFAULT)} }`
