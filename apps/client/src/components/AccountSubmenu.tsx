import {
  cn,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@tachyon-sdk/native-ui'
import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { collisionPaddingFor, type SafeAreaInsets } from '../lib/ui/safeAreaInsets'

export interface AccountSubmenuLayout {
  safeArea?: SafeAreaInsets
  mobile?: boolean
}

interface AccountSubmenuProps extends AccountSubmenuLayout {
  icon: LucideIcon
  label: string
  children: ReactNode
}

export function AccountSubmenu({ icon: Icon, label, safeArea, mobile, children }: AccountSubmenuProps) {
  return (
    <DropdownMenuSub>
      {/* The phone menu covers its trigger. Ignore hover and leave so it stays open on click. */}
      <DropdownMenuSubTrigger
        onPointerMove={mobile ? (event) => event.preventDefault() : undefined}
        onPointerLeave={mobile ? (event) => event.preventDefault() : undefined}
      >
        <Icon aria-hidden="true" />
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          collisionPadding={safeArea && collisionPaddingFor(safeArea)}
          className={cn(
            'max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto overscroll-contain',
            mobile
              ? 'relative w-[var(--radix-dropdown-menu-trigger-width)] data-[side=left]:left-full data-[side=right]:right-full'
              : 'min-w-56',
          )}
        >
          {children}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}
