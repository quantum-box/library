import { useRef } from 'react'
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@tachyon-sdk/native-ui'
import { GitBranch, History, MoreHorizontal, Network, Trash2 } from 'lucide-react'
import { useI18n } from '../i18n'
import { retainNewFocus } from '../lib/ui/retainNewFocus'

/** The record's less frequent actions. A missing `onDelete` means the reader may not delete. */
export function DataEditorMenu({
  version, disabled, branchDisabled, deleteDisabled, onBranches, onRelations, onHistory, onDelete,
}: {
  version?: string
  disabled: boolean
  branchDisabled: boolean
  deleteDisabled: boolean
  onBranches: () => void
  onRelations: () => void
  onHistory: () => void
  onDelete?: () => void
}) {
  const { t } = useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const next = useRef<(() => void) | null>(null)
  const open = (action: () => void) => () => { next.current = action }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} type="button" variant="ghost" size="icon" data-testid="data-editor-menu"
          className="size-7 text-muted-foreground" aria-label={t('common.more')} title={t('common.more')}>
          <MoreHorizontal className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 data-[state=closed]:animate-none!"
        onCloseAutoFocus={(event) => {
          const action = next.current
          if (!action) return retainNewFocus(event)
          // The dialog returns focus to whatever held it on opening. The menu
          // item is gone by then, so hand it the menu's button.
          next.current = null
          event.preventDefault()
          trigger.current?.focus()
          action()
        }}>
        <DropdownMenuItem disabled={branchDisabled} onSelect={open(onBranches)}>
          <GitBranch className="size-4" aria-hidden />{t('branch.branches')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={disabled} onSelect={open(onRelations)}>
          <Network className="size-4" aria-hidden />{t('recordContext.relations')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={disabled} onSelect={open(onHistory)}>
          <History className="size-4" aria-hidden />{t('recordContext.history')}
          {version && (
            <span className="ml-auto font-mono text-xs text-muted-foreground" aria-hidden>
              {t('recordContext.version', { version })}
            </span>
          )}
        </DropdownMenuItem>
        {onDelete && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={deleteDisabled} className="text-destructive focus:text-destructive [&_svg]:text-destructive"
            onSelect={open(onDelete)}>
            <Trash2 className="size-4" aria-hidden />{t('dataEditor.deleteData')}
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
