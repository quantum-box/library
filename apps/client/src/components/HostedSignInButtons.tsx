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
      <Button type="button" variant="secondary" className="w-full" disabled={disabled} onClick={() => start('google')}>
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
    </div>
  )
}
