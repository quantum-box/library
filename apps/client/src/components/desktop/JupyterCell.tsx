import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { Check, CircleAlert, Loader2, Play, Plug, Square, X } from 'lucide-react'
import { useState } from 'react'
import { useI18n, type MessageKey } from '../../i18n'
import {
  executePython, jupyterDocument, jupyterError, openPreviewFeatures,
  releaseKernel, useJupyterPreview,
} from '../../lib/desktop/jupyter'
import { hasOutput, type Execution } from '../../lib/notebook'
import { NotebookOutput } from '../notebook/NotebookOutput'

interface CellProps {
  owner: object
  source: string
  editable?: boolean
  saved?: Execution
  notebook?: {
    live?: Execution
    disabled: boolean
    onResult: (value?: Execution) => void
  }
}

export function JupyterCell({ owner, source, editable, saved, notebook }: CellProps) {
  const { t } = useI18n()
  const { enabled, connection, pending, reconnected } = useJupyterPreview()
  const document = jupyterDocument(owner)
  const offline = notebook?.live ? (
    <>
      <div className="flex items-center gap-2 border-t border-border bg-surface px-3 py-1 text-xs text-muted-foreground">
        {t('jupyter.finished')}
        <Button type="button" variant="ghost" size="icon" className="ml-auto size-6"
          aria-label={t(saved && hasOutput(saved) ? 'notebook.restoreOutput' : 'jupyter.clear')}
          disabled={notebook.disabled} onClick={() => notebook.onResult()}><X aria-hidden="true" /></Button>
      </div>
      <NotebookOutput result={notebook.live} />
    </>
  ) : saved ? <NotebookOutput saved result={saved} /> : null
  if (!enabled || !document) return offline

  return (
    <div contentEditable={false} className="overflow-hidden rounded-b-md border-t border-border bg-surface text-foreground">
      {reconnected && (
        <p role="status" className="px-3 pt-2 text-xs whitespace-normal text-muted-foreground">
          {t('jupyter.reconnected')}
        </p>
      )}
      {connection ? (
        <ConnectedCell key={connection + ':' + document} owner={owner} source={source} editable={editable} saved={saved}
          connection={connection} document={document} notebook={notebook} />
      ) : (
        <div className="flex items-center px-2 py-1.5">
          <Button type="button" variant="ghost" size="sm" onClick={openPreviewFeatures}>
            {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plug aria-hidden="true" />}
            {t(pending === 'disconnect' ? 'jupyter.disconnecting' : pending === 'setup'
              ? 'jupyter.preparing' : pending ? 'jupyter.connecting' : 'jupyter.connect')}
          </Button>
        </div>
      )}
      {!connection && offline}
    </div>
  )
}

function ConnectedCell({ owner, source, editable, saved, notebook, connection, document }: CellProps & {
  connection: string
  document: string
}) {
  const { t } = useI18n()
  const { running } = useJupyterPreview()
  const [review, setReview] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ source: string; value?: Execution; error?: MessageKey }>()
  const local = result?.source === source ? result : undefined
  const current = local ?? (notebook?.live ? { value: notebook.live, error: undefined } : undefined)

  async function run(code: string) {
    if (running || code !== source || notebook?.disabled) return
    setReview(undefined)
    setResult(undefined)
    setBusy(true)
    try {
      const value = await executePython(owner, connection, code)
      if (notebook) notebook.onResult(value)
      else setResult({ source: code, value })
    } catch (error) {
      setResult({ source: code, error: jupyterError(error) })
    } finally {
      setBusy(false)
    }
  }

  const failed = current?.error || current?.value?.failed
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"
        data-jupyter-controls={editable ? '' : undefined}>
        {busy ? (
          <Button type="button" variant="ghost" size="sm"
            onClick={() => void releaseKernel(document).catch(() => setResult({ source, error: 'jupyter.unavailable' }))}>
            <Square aria-hidden="true" />{t('jupyter.stop')}
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" disabled={!!running || !source.trim() || notebook?.disabled}
            data-jupyter-run={editable ? '' : undefined}
            aria-keyshortcuts={editable ? 'Shift+Enter' : undefined}
            onClick={() => current?.value ? void run(source) : setReview(source)}>
            <Play aria-hidden="true" />{t('jupyter.run')}
          </Button>
        )}
        {busy ? (
          <span role="status" className="flex items-center gap-1.5">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />{t('jupyter.running')}
          </span>
        ) : current ? (
          <>
            <span role="status" className="flex min-w-0 items-center gap-1.5 whitespace-normal">
              {failed ? <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
                : <Check className="size-3.5" aria-hidden="true" />}
              {t(current.error ?? (failed ? 'jupyter.failed' : 'jupyter.finished'))}
            </span>
            <Button type="button" variant="ghost" size="icon" className="ml-auto size-6"
              aria-label={t(saved && hasOutput(saved) ? 'notebook.restoreOutput' : 'jupyter.clear')}
              disabled={notebook?.disabled} onClick={() => {
                setResult(undefined)
                if (!local?.error) notebook?.onResult()
              }}><X aria-hidden="true" /></Button>
          </>
        ) : editable && <kbd className="ml-auto pr-2 font-sans text-2xs">{t('jupyter.shortcut')}</kbd>}
      </div>
      {!busy && current?.value && <NotebookOutput result={current.value} />}
      {!current && !busy && saved && <NotebookOutput saved result={saved} />}
      <Dialog open={review !== undefined && review === source}
        onOpenChange={(open) => { if (!open) setReview(undefined) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('jupyter.review')}</DialogTitle>
            <DialogDescription>{t('jupyter.warning')}</DialogDescription>
          </DialogHeader>
          <pre dir="ltr" className="max-h-[45vh] overflow-auto rounded-md bg-muted p-3 font-mono text-sm">{review}</pre>
          <DialogFooter>
            <Button type="button" onClick={() => setReview(undefined)}>{t('common.cancel')}</Button>
            <Button type="button" variant="primary" disabled={!!running || review !== source}
              onClick={() => { if (review !== undefined) void run(review) }}>
              <Play aria-hidden="true" />{t('jupyter.run')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
