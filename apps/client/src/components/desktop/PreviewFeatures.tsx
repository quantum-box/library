import {
  Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, Switch,
} from '@tachyon-sdk/native-ui'
import { CheckCircle2, Loader2, Terminal } from 'lucide-react'
import { useEffect, useState } from 'react'
import { appKitConfig } from '../../app/kitConfig'
import { useI18n, type MessageKey } from '../../i18n'
import {
  autoConnectJupyter, connectJupyter, disconnectJupyter, jupyterError, setJupyterEnabled,
  useJupyterPreview, watchJupyterPreview,
} from '../../lib/desktop/jupyter'

export function PreviewFeatures() {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<MessageKey>()
  const { enabled, connection, port, source, pending, error: connectionError } = useJupyterPreview()
  const connecting = pending === 'setup' || pending === 'auto'

  useEffect(() => {
    const unwatch = watchJupyterPreview()
    const show = () => { setError(undefined); setOpen(true) }
    window.addEventListener('library-open-preview-features', show)
    return () => {
      unwatch()
      window.removeEventListener('library-open-preview-features', show)
    }
  }, [])

  async function update(action: () => Promise<void>) {
    setError(undefined)
    setBusy(true)
    try {
      await action()
    } catch (reason) {
      setError(jupyterError(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('preview.title')}</DialogTitle>
          <DialogDescription>{t('preview.description')}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
          <label htmlFor="jupyter-preview" className="flex items-center gap-2 text-sm font-medium">
            <Terminal className="size-4 text-muted-foreground" aria-hidden="true" />
            {t('jupyter.title')}
          </label>
          <Switch id="jupyter-preview" checked={enabled} disabled={busy}
            onCheckedChange={(next) => void update(() => setJupyterEnabled(next))} />
        </div>
        <p className="text-sm leading-5 text-muted-foreground">{t('jupyter.description')}</p>
        {enabled && (connection ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3">
            <div role="status" className="grid gap-1 text-sm">
              <span className="flex items-center gap-2">
                <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
                {t('jupyter.connected', { port: String(port) })}
              </span>
              {source !== 'manual' && (
                <span className="pl-6 text-xs text-muted-foreground">
                  {t(source === 'managed' ? 'jupyter.managed' : 'jupyter.detected')}
                </span>
              )}
            </div>
            <Button onClick={() => void disconnectJupyter()} disabled={busy}>
              {t('jupyter.disconnect')}
            </Button>
          </div>
        ) : connecting || pending === 'disconnect' ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-border p-3">
            <span role="status" className="flex items-center gap-2 text-sm">
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
              {t(pending === 'disconnect' ? 'jupyter.disconnecting'
                : pending === 'setup' ? 'jupyter.preparing' : 'jupyter.connecting')}
            </span>
            {connecting && <Button onClick={() => void disconnectJupyter()}>{t('common.cancel')}</Button>}
          </div>
        ) : (
          <>
            {connectionError && (
              <p role="alert" className={connectionError === 'jupyter.setupRequired'
                ? 'text-sm' : 'text-sm text-destructive'}>{t(connectionError)}</p>
            )}
            <div className="flex flex-wrap gap-2">
              {connectionError === 'jupyter.setupRequired' && (
                <Button variant="primary" onClick={() => void autoConnectJupyter(true)}>
                  {t('jupyter.setup')}
                </Button>
              )}
              <Button variant={connectionError === 'jupyter.setupRequired' ? 'secondary' : 'primary'}
                disabled={!!pending || busy} onClick={() => void autoConnectJupyter()}>
                {t('jupyter.auto')}
              </Button>
            </div>
            <ManualConnection busy={busy || !!pending} />
          </>
        ))}
        {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      </DialogContent>
    </Dialog>
  )
}

function ManualConnection({ busy }: { busy: boolean }) {
  const { t } = useI18n()
  return (
    <details className="border-t border-border pt-3">
      <summary className="cursor-pointer text-sm font-medium">{t('jupyter.manual')}</summary>
      <form className="mt-3 grid gap-3" autoComplete="off" onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        const data = new FormData(form)
        const token = String(data.get('token') ?? '').trim()
        form.querySelector<HTMLInputElement>('[name="token"]')!.value = ''
        void connectJupyter(Number(data.get('port')), token)
      }}>
        <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3">
          <label className="grid gap-1.5 text-xs font-medium">
            {t('jupyter.port')}
            <Input name="port" type="number" defaultValue={appKitConfig.desktop.jupyterPort}
              min={1} max={65535} required disabled={busy} />
          </label>
          <label className="grid gap-1.5 text-xs font-medium">
            {t('jupyter.token')}
            <Input name="token" type="password" autoComplete="off" maxLength={4096} required disabled={busy} />
          </label>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{t('jupyter.hint')}</p>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
            {t('jupyter.connect')}
          </Button>
        </div>
      </form>
    </details>
  )
}
