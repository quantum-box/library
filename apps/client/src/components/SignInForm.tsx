import { Button, Input, Label } from '@tachyon-sdk/native-ui'
import { LoaderCircle } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import {
  completeMfaSignIn,
  MfaRequiredError,
  signInWithCredentials,
  type AuthTokens,
  type MfaChallenge,
} from '../lib/auth'
import { useI18n } from '../i18n'
import { HostedSignInButtons } from './HostedSignInButtons'

interface SignInFormProps {
  /**
   * Receives the new session. It stores the tokens and reloads the page, so
   * the form stays busy afterwards instead of flashing back to editable.
   */
  onSignedIn: (tokens: AuthTokens) => void
  /** Keeps label ids unique when a second form is on the page. */
  idPrefix?: string
  autoFocus?: boolean
}

/** Password (with the MFA code step), Google, and passkey sign-in, shared by AuthGate and "Add account". */
export function SignInForm({ onSignedIn, idPrefix = 'library', autoFocus = false }: SignInFormProps) {
  const { t } = useI18n()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canSubmit = challenge ? code.length === 6 : Boolean(username.trim() && password)

  const restart = () => {
    setChallenge(null)
    setCode('')
    setPassword('')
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
      onSignedIn(tokens)
    } catch (signInError) {
      if (signInError instanceof MfaRequiredError) {
        setChallenge(signInError.challenge)
        setPassword('')
      } else {
        setError(signInError instanceof Error ? signInError.message : t('auth.signInFailed'))
        // Cognito ends the session after a few minutes; only the password
        // step can start another.
        if (challenge && signInError instanceof Error && signInError.name === 'NotAuthorizedException') {
          restart()
        }
      }
      setBusy(false)
    }
  }

  return (
    <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
      {challenge ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-code`}>{t('auth.mfaCodeLabel')}</Label>
          <Input
            id={`${idPrefix}-code`}
            className="h-9"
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
            className="h-9"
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
            className="h-9"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
          />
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
        className="w-full"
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

      {!challenge && <HostedSignInButtons disabled={busy} />}
    </form>
  )
}
