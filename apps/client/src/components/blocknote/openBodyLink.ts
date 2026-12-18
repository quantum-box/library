import { openExternalUrl } from '../../lib/desktop/openExternalUrl'

/**
 * Opens a link clicked in an editable body. BlockNote's own handler runs on
 * mouseup and calls window.open, which does nothing in the desktop WebView
 * and on the web opens a second copy beside a page the caller opened.
 */
export function openBodyLink(event: MouseEvent, onOpenLink?: (href: string) => boolean): boolean {
  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
  const href = anchor?.getAttribute('href')
  if (!anchor || !href) return false
  const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
  if (!modified && onOpenLink?.(href)) return true
  if (openExternalUrl(href)) return true
  window.open((anchor as HTMLAnchorElement).href, anchor.getAttribute('target') || '_blank', 'noopener,noreferrer')
  return true
}
