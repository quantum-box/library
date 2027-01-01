import { Popover, PopoverAnchor, PopoverContent } from '@tachyon-sdk/native-ui'
import type { ReactNode } from 'react'
import { retainNewFocus } from '../../lib/ui/retainNewFocus'

export interface CellPopoverProps {
  anchor: HTMLElement
  label: string
  onCancel: () => void
}

/** Only the active cell mounts a portal. Keep its value in the grid as the
 * anchor, so an editor never changes the size of a virtualized row. */
export function CellPopover({
  anchor, label, onCancel, onDismiss = onCancel, children, className,
}: CellPopoverProps & {
  onDismiss?: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <Popover open onOpenChange={(open) => { if (!open) onDismiss() }}>
      <PopoverAnchor virtualRef={{ current: anchor }} />
      <PopoverContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        aria-label={label}
        className={`max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-1rem)] overflow-y-auto p-0 shadow-lg ${className ?? ''}`}
        onClick={(event) => event.stopPropagation()}
        // This portal is outside a dialog it opens from, and the dialog cancels
        // every scroll outside itself that reaches the document.
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          if (!event.isComposing && event.keyCode !== 229) onCancel()
        }}
        onCloseAutoFocus={(event) => {
          retainNewFocus(event)
          if (!event.defaultPrevented) anchor.focus({ preventScroll: true })
          event.preventDefault()
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}
