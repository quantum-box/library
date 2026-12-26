/**
 * True for a key that belongs to an IME conversion, such as the Escape that
 * cancels it. WebKit ends the composition before the keydown, so there only
 * keyCode 229 marks the key as the IME's.
 */
export function isImeKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}
