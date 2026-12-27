import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@tachyon-sdk/native-ui'
import { KeyRound, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { useI18n } from '../i18n'
import { registerPasskey } from '../lib/auth'
import { isPasskeyPromptDismissed } from '../lib/passkey'

interface AddPasskeyDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AddPasskeyDialog({ open, onOpenChange }: AddPasskeyDialogProps) {
  const { t } = useI18n()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('account.addPasskey')}</DialogTitle>
          <DialogDescription>{t('account.addPasskeyDescription')}</DialogDescription>
        </DialogHeader>
        {open && <AddPasskeyForm />}
      </DialogContent>
    </Dialog>
  )
}

/** A button of its own, because browsers want a click right before the prompt. */
function AddPasskeyForm() {
  const { t } = useI18n()
  const [status, setStatus] = useState<'idle' | 'busy' | 'added'>('idle')
  const [error, setError] = useState<string | null>(null)

  const add = async () => {
    setStatus('busy')
    setError(null)
    try {
      await registerPasskey()
      setStatus('added')
    } catch (registerError) {
      setError(
        isPasskeyPromptDismissed(registerError)
          ? t('auth.passkeyCancelled')
          : registerError instanceof Error
            ? registerError.message
            : String(registerError),
      )
      setStatus('idle')
    }
  }

  if (status === 'added') {
    return (
      <p className="text-sm" role="status">
        {t('account.passkeyAdded')}
      </p>
    )
  }

  return (
    <div className="space-y-3">
      {error && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive"
          role="alert"
        >
          {error}
        </div>
      )}
      <Button
        type="button"
        variant="primary"
        className="w-full"
        disabled={status === 'busy'}
        onClick={() => void add()}
      >
        {status === 'busy' ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <KeyRound aria-hidden="true" />
        )}
        {t('account.addPasskey')}
      </Button>
    </div>
  )
}
