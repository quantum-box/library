import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DropdownMenuItem,
  DropdownMenuLabel,
} from '@tachyon-sdk/native-ui'
import { Check, UserPlus } from 'lucide-react'
import { addAuthAccount, type AuthAccount } from '../lib/auth'
import { accountDisplayName, reloadPage } from '../lib/accountSwitching'
import { useI18n } from '../i18n'
import { SignInForm } from './SignInForm'

interface AccountSwitchItemsProps {
  accounts: AuthAccount[]
  onSwitch: (userId: string) => void
  onAdd: () => void
}

/** The account menu's list of signed-in accounts and its "Add account" item. */
export function AccountSwitchItems({ accounts, onSwitch, onAdd }: AccountSwitchItemsProps) {
  const { t } = useI18n()

  return (
    <>
      <DropdownMenuLabel>{t('account.accounts')}</DropdownMenuLabel>
      {accounts.map((account) => (
        <DropdownMenuItem
          key={account.userId}
          data-testid="account-switch-item"
          aria-current={account.active ? 'true' : undefined}
          onSelect={() => {
            if (!account.active) onSwitch(account.userId)
          }}
        >
          <span className="flex size-4 items-center justify-center" aria-hidden="true">
            {account.active && <Check />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate">{accountDisplayName(account)}</span>
            {account.email && account.username !== account.email && (
              <span className="block truncate text-2xs text-muted-foreground">{account.username}</span>
            )}
          </span>
          {!account.active && <span className="sr-only">{t('account.switchTo')}</span>}
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem data-testid="account-add" onSelect={onAdd}>
        <UserPlus aria-hidden="true" />
        {t('account.addAccount')}
      </DropdownMenuItem>
    </>
  )
}

interface AddAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Receives the new session; by default it is stored and the page reloads. */
  onSignedIn?: Parameters<typeof SignInForm>[0]['onSignedIn']
}

/**
 * Signs in to one more account without signing the current one out. The new
 * account becomes active after the reload.
 */
export function AddAccountDialog({ open, onOpenChange, onSignedIn }: AddAccountDialogProps) {
  const { t } = useI18n()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('account.addAccountTitle')}</DialogTitle>
          <DialogDescription>{t('account.addAccountDescription')}</DialogDescription>
        </DialogHeader>
        {open && (
          <SignInForm
            idPrefix="library-add-account"
            autoFocus
            onSignedIn={
              onSignedIn ??
              ((tokens) => {
                addAuthAccount(tokens)
                reloadPage()
              })
            }
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
