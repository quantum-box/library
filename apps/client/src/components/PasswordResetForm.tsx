import { Button, Input, Label } from '@tachyon-sdk/native-ui'
import { LoaderCircle } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { confirmPasswordReset, requestPasswordReset } from '../lib/auth'
import { type MessageKey, useI18n } from '../i18n'

const failures: Record<string, MessageKey> = {
  CodeMismatchException: 'auth.resetCodeInvalid',
  ExpiredCodeException: 'auth.resetCodeExpired',
  InvalidPasswordException: 'auth.passwordInvalid',
  LimitExceededException: 'auth.tooManyAttempts',
  TooManyRequestsException: 'auth.tooManyAttempts',
  // An account without a verified email, or one that only signs in with Google.
  InvalidParameterException: 'auth.resetUnavailable',
  NotAuthorizedException: 'auth.resetUnavailable',
}

interface PasswordResetFormProps {
  initialUsername: string
  idPrefix: string
  onBack: () => void
  onDone: (username: string) => void
}

/** Emails a code, then sets the new password with it. */
export function PasswordResetForm({ initialUsername, idPrefix, onBack, onDone }: PasswordResetFormProps) {
  const { t } = useI18n()
  const [username, setUsername] = useState(initialUsername)
  const [codeSent, setCodeSent] = useState(false)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (failure) {
      const key = failure instanceof Error ? failures[failure.name] : undefined
      setError(t(key ?? 'auth.resetFailed'))
    } finally {
      setBusy(false)
    }
  }

  const sendCode = () =>
    run(async () => {
      await requestPasswordReset(username.trim())
      setCode('')
      setCodeSent(true)
    })

  const canSubmit = codeSent ? code.length === 6 && password.length >= 6 : Boolean(username.trim())

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return
    if (!codeSent) {
      void sendCode()
      return
    }
    void run(async () => {
      await confirmPasswordReset(username.trim(), code, password)
      onDone(username.trim())
    })
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit}>
      <div>
        <h2 className="text-base font-semibold">{t('auth.resetTitle')}</h2>
        <p className="mt-1.5 text-sm leading-6 text-muted-foreground" role="status">
          {t(codeSent ? 'auth.resetCodeSent' : 'auth.resetHint')}
        </p>
      </div>

      {codeSent ? (
        <>
          {/* Lets a password manager file the new password under the account. */}
          <input type="hidden" autoComplete="username" value={username} readOnly />
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-reset-code`}>{t('auth.resetCodeLabel')}</Label>
            <Input
              id={`${idPrefix}-reset-code`}
              className="h-10"
              autoComplete="one-time-code"
              inputMode="numeric"
              autoFocus
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              disabled={busy}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-new-password`}>{t('auth.newPasswordLabel')}</Label>
            <Input
              id={`${idPrefix}-new-password`}
              className="h-10"
              type="password"
              autoComplete="new-password"
              aria-describedby={`${idPrefix}-password-rule`}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />
            <p id={`${idPrefix}-password-rule`} className="text-xs text-muted-foreground">
              {t('auth.passwordRule')}
            </p>
          </div>
        </>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-reset-username`}>{t('auth.usernameLabel')}</Label>
          <Input
            id={`${idPrefix}-reset-username`}
            className="h-10"
            autoComplete="username"
            autoCapitalize="none"
            autoFocus
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            disabled={busy}
          />
        </div>
      )}

      {error && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive"
          role="alert"
        >
          {error}
        </div>
      )}

      <Button type="submit" variant="primary" size="lg" className="h-10 w-full" disabled={busy || !canSubmit}>
        {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
        {t(codeSent ? 'auth.setNewPassword' : 'auth.sendCode')}
      </Button>

      {codeSent && (
        <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={() => void sendCode()}>
          {t('auth.resendCode')}
        </Button>
      )}
      <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={onBack}>
        {t('auth.mfaBack')}
      </Button>
    </form>
  )
}
