import { useRef, type ComponentProps, type RefObject } from 'react'
import { DialogClose, DialogContent } from '@tachyon-sdk/native-ui'
import { X } from 'lucide-react'
import { retainNewFocus } from '../lib/ui/retainNewFocus'

/**
 * The shared dialog, for one no trigger element opened.
 *
 * Native UI names its close button "Close" in every language, so that one is
 * hidden and a translated one takes its place. It also returns focus to a
 * trigger only, so what held focus on opening is remembered here instead.
 */
export function ModalContent({ closeLabel, busy = false, initialFocusRef, className = '', children, ...props }:
  Omit<ComponentProps<typeof DialogContent>, 'onOpenAutoFocus' | 'onCloseAutoFocus'> & {
    /** Accessible name of the corner close button. Without one there is none. */
    closeLabel?: string
    /** Announces work in progress. The caller ignores `onOpenChange` meanwhile. */
    busy?: boolean
    initialFocusRef?: RefObject<HTMLElement | null>
  }) {
  const opener = useRef<HTMLElement | null>(null)
  return (
    <DialogContent
      {...props}
      aria-busy={busy}
      className={`[&>button:last-child]:hidden ${className}`}
      onOpenAutoFocus={(event) => {
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        if (!initialFocusRef?.current) return
        event.preventDefault()
        initialFocusRef.current.focus()
      }}
      onCloseAutoFocus={(event) => {
        retainNewFocus(event)
        if (event.defaultPrevented) return
        event.preventDefault()
        if (opener.current?.isConnected) opener.current.focus()
      }}
    >
      {children}
      {closeLabel && (
        <DialogClose
          aria-label={closeLabel}
          disabled={busy}
          className="absolute right-3 top-3 flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none"
        >
          <X className="size-4" aria-hidden="true" />
        </DialogClose>
      )}
    </DialogContent>
  )
}
