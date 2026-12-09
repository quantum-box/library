import { Button, Input, Label } from '@tachyon-sdk/native-ui'
import { LoaderCircle } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { signInWithCredentials, type AuthTokens } from '../lib/auth'
import { useI18n } from '../i18n'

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

/** Email-or-username and password sign-in, shared by AuthGate and "Add account". */
export function SignInForm({ onSignedIn, idPrefix = 'library', autoFocus = false }: SignInFormProps) {
  const { t } = useI18n()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!username.trim() || !password) return

    setBusy(true)
    setError(null)
    try {
      const tokens = await signInWithCredentials(username.trim(), password)
      setPassword('')
      onSignedIn(tokens)
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : t('auth.signInFailed'))
      setBusy(false)
    }
  }

  return (
    <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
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
        disabled={busy || !username.trim() || !password}
      >
        {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
        {busy ? t('auth.signingIn') : t('auth.signIn')}
      </Button>
    </form>
  )
}
