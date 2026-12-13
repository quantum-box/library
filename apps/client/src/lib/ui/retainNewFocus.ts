// Radix restores focus on unmount, which can run after another input has
// taken focus. Only return to the trigger if focus still belongs to this
// overlay or has fallen back to the document body.
export function retainNewFocus(event: Event) {
  const focused = document.activeElement
  if (focused && focused !== document.body && event.target instanceof Element && !event.target.contains(focused)) {
    event.preventDefault()
  }
}
