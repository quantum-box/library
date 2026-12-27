// Menus are the app's own sheets: the page sends the labels and keeps what
// each one does until the app sends back the chosen key.
export interface Action {
  label: string
  run: () => void
  danger?: boolean
  checked?: boolean
}

export type ColorProp = 'textColor' | 'backgroundColor'

export interface SheetSpec {
  title: string
  actions: Action[]
  /** What the block can turn into. */
  kinds?: Action[]
  pickColor?: (prop: ColorProp, color: string) => void
}

let open: SheetSpec | null = null

const labels = (actions: Action[], name: string) =>
  actions.map(({ label, danger, checked }, index) => ({ key: `${name}:${index}`, label, danger, checked }))

export function showSheet(spec: SheetSpec) {
  ;(document.activeElement as HTMLElement | null)?.blur()
  open = spec
  window.webkit?.messageHandlers.library.postMessage({
    type: 'sheet',
    title: spec.title,
    actions: labels(spec.actions, 'actions'),
    kinds: labels(spec.kinds ?? [], 'kinds'),
    colors: Boolean(spec.pickColor),
  })
}

export function choose(key: string) {
  const [name, value] = key.split(':')
  const spec = open
  open = null
  if (name === 'actions' || name === 'kinds') spec?.[name]?.[Number(value)]?.run()
  else spec?.pickColor?.(name as ColorProp, value)
}
