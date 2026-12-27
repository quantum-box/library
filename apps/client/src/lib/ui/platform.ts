export const isMacPlatform = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)

/**
 * Whether the platform's shortcut modifier is held: ⌘ on Apple platforms, Ctrl
 * elsewhere. A Mac gives Ctrl+letter to text editing (Ctrl+F moves the caret
 * forward, Ctrl+B back), so Ctrl never stands in for ⌘ there.
 */
export const hasShortcutModifier = (event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>) =>
  isMacPlatform() ? event.metaKey && !event.ctrlKey : event.metaKey || event.ctrlKey
