import { Button } from '@tachyon-sdk/native-ui'
import { KeyRound } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { useI18n } from '../i18n'
import {
  hostedSignInFailure,
  hostedUiDomain,
  startHostedSignIn,
  type HostedSignInKind,
} from '../lib/hostedSignIn'
import { isTauriRuntime } from '../lib/desktop/windowTabs'

/** Google's mark, in the four colours its sign-in branding requires. */
function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" className="size-[18px]" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

export function HostedSignInButtons({ disabled }: { disabled: boolean }) {
  const { t } = useI18n()
  const failure = useSyncExternalStore(hostedSignInFailure.subscribe, hostedSignInFailure.get)

  if (!hostedUiDomain()) return null

  // The buttons stay enabled afterwards: the native app cannot tell that the
  // user closed the browser, and must let them try again.
  const start = (kind: HostedSignInKind) => {
    hostedSignInFailure.set(null)
    startHostedSignIn(kind).catch((error: unknown) => {
      hostedSignInFailure.set(error instanceof Error ? error.message : String(error))
    })
  }

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="secondary"
        className="h-10 w-full gap-2.5 border border-[#747775] bg-white font-medium text-[#1f1f1f] hover:bg-[#f2f2f2] dark:border-[#8e918f] dark:bg-[#131314] dark:text-[#e3e3e3] dark:hover:bg-[#1f1f20]"
        disabled={disabled}
        onClick={() => start('google')}
      >
        <GoogleLogo />
        {t('auth.continueWithGoogle')}
      </Button>
      {/* The web app signs in with a passkey itself, without leaving the page. */}
      {isTauriRuntime() && (
        <Button type="button" variant="secondary" className="w-full" disabled={disabled} onClick={() => start('passkey')}>
          <KeyRound aria-hidden="true" />
          {t('auth.continueWithPasskey')}
        </Button>
      )}
      {failure && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive"
          role="alert"
        >
          {failure}
        </div>
      )}
      <div className="flex items-center gap-3 pt-2 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        {t('auth.or')}
        <span className="h-px flex-1 bg-border" />
      </div>
    </div>
  )
}
