import { Button, Input, Label } from '@tachyon-sdk/native-ui'
import { KeyRound, LoaderCircle } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import {
  completeMfaSignIn,
  MfaRequiredError,
  PasskeyUnavailableError,
  signInWithCredentials,
  signInWithPasskey,
  type AuthTokens,
  type MfaChallenge,
} from '../lib/auth'
import { useI18n } from '../i18n'
import { signInErrorMessage } from '../lib/signInErrorMessage'
import {
  inAppPasskeyEnabled,
  isPasskeyPromptDismissed,
  lastSignInUsername,
  rememberSignInUsername,
} from '../lib/passkey'
import { HostedSignInButtons } from './HostedSignInButtons'
import { PasswordResetForm } from './PasswordResetForm'

interface SignInFormProps {
  /**
   * Receives the new session. It stores the tokens and reloads the page, so
   * the form stays busy afterwards instead of flashing back to editable.
   */
  onSignedIn: (tokens: AuthTokens) => void
  /** Keeps label ids unique when a second form is on the page. */
  idPrefix?: string
  autoFocus?: boolean
  /** Starts with the last username, so a passkey takes one click. Not for "Add account". */
  prefillUsername?: boolean
}

/** Password (with the MFA code step), passkey, and Google sign-in, shared by AuthGate and "Add account". */
export function SignInForm({
  onSignedIn,
  idPrefix = 'library',
  autoFocus = false,
  prefillUsername = false,
}: SignInFormProps) {
  const { t } = useI18n()
  const [username, setUsername] = useState(() =>
    prefillUsername && inAppPasskeyEnabled() ? lastSignInUsername() : '',
  )
  const [password, setPassword] = useState('')
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resetting, setResetting] = useState(false)
  const [passwordChanged, setPasswordChanged] = useState(false)

  const canSubmit = challenge ? code.length === 6 : Boolean(username.trim() && password)

  const restart = () => {
    setChallenge(null)
    setCode('')
    setPassword('')
  }

  // Kept only where the passkey button can use it.
  const remember = () => {
    if (inAppPasskeyEnabled()) rememberSignInUsername(username.trim())
  }

  const handlePasskey = async () => {
    if (!username.trim()) {
      setError(t('auth.passkeyNeedsUsername'))
      return
    }

    setBusy(true)
    setError(null)
    try {
      const tokens = await signInWithPasskey(username.trim())
      remember()
      onSignedIn(tokens)
    } catch (passkeyError) {
      if (passkeyError instanceof PasskeyUnavailableError) {
        setError(t('auth.passkeyUnavailable'))
      } else if (isPasskeyPromptDismissed(passkeyError)) {
        setError(t('auth.passkeyCancelled'))
      } else {
        setError(signInErrorMessage(passkeyError, t('auth.signInFailed')))
      }
      setBusy(false)
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return

    setBusy(true)
    setError(null)
    try {
      const tokens = challenge
        ? await completeMfaSignIn(challenge, code)
        : await signInWithCredentials(username.trim(), password)
      setPassword('')
      remember()
      onSignedIn(tokens)
    } catch (signInError) {
      if (signInError instanceof MfaRequiredError) {
        setChallenge(signInError.challenge)
        setPassword('')
      } else {
        setError(signInErrorMessage(signInError, t('auth.signInFailed')))
        // Cognito ends the session after a few minutes; only the password
        // step can start another.
        if (challenge && signInError instanceof Error && signInError.name === 'NotAuthorizedException') {
          restart()
        }
      }
      setBusy(false)
    }
  }

  if (resetting) {
    return (
      <PasswordResetForm
        initialUsername={username}
        idPrefix={idPrefix}
        onBack={() => setResetting(false)}
        onDone={(name) => {
          setUsername(name)
          setPassword('')
          setPasswordChanged(true)
          setResetting(false)
        }}
      />
    )
  }

  return (
    <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
      {!challenge && <HostedSignInButtons disabled={busy} />}
      {passwordChanged && (
        <div className="rounded-md border border-border bg-surface px-3 py-2 text-xs leading-5" role="status">
          {t('auth.passwordChanged')}
        </div>
      )}
      {challenge ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-code`}>{t('auth.mfaCodeLabel')}</Label>
          <Input
            id={`${idPrefix}-code`}
            className="h-10"
            autoComplete="one-time-code"
            inputMode="numeric"
            autoFocus
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            disabled={busy}
          />
        </div>
      ) : (
        <>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-username`}>{t('auth.usernameLabel')}</Label>
          <Input
            id={`${idPrefix}-username`}
            className="h-10"
            autoComplete="username"
            autoCapitalize="none"
            autoFocus={autoFocus}
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            disabled={busy}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-password`}>{t('auth.passwordLabel')}</Label>
          <Input
            id={`${idPrefix}-password`}
            className="h-10"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
          />
          <div className="flex justify-end">
            <button
              type="button"
              className="rounded-sm text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              disabled={busy}
              onClick={() => {
                setError(null)
                setPasswordChanged(false)
                setResetting(true)
              }}
            >
              {t('auth.forgotPassword')}
            </button>
          </div>
        </div>
        </>
      )}

      {error && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive"
          role="alert"
        >
          {error}
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        size="lg"
        className="h-10 w-full"
        disabled={busy || !canSubmit}
      >
        {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
        {busy ? t('auth.signingIn') : t('auth.signIn')}
      </Button>

      {challenge && (
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          disabled={busy}
          onClick={() => {
            restart()
            setError(null)
          }}
        >
          {t('auth.mfaBack')}
        </Button>
      )}

      {!challenge && inAppPasskeyEnabled() && (
        <Button
          type="button"
          variant="secondary"
          className="w-full"
          disabled={busy}
          onClick={() => void handlePasskey()}
        >
          <KeyRound aria-hidden="true" />
          {t('auth.continueWithPasskey')}
        </Button>
      )}
    </form>
  )
}
