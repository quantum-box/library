import { useI18n } from '../../i18n'
import { hasOutput, type Execution } from '../../lib/notebook'

// IPython emits terminal colours in tracebacks. Keep every result inert,
// including text that looks like HTML and untrusted rich display bundles.
const terminalStyle = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g')

export function NotebookOutput({ result, saved }: { result: Execution; saved?: boolean }) {
  const { t } = useI18n()
  if (!hasOutput(result)) return null
  return (
    <div className="max-h-96 select-text overflow-auto border-t border-border bg-background px-4 py-3">
      {saved && <p className="mb-2 text-xs text-muted-foreground">{t('notebook.savedOutput')}</p>}
      {result.outputs.map(({ kind, value }, index) => kind === 'png' || kind === 'jpeg'
        ? <img key={index} alt={t(saved ? 'notebook.image' : 'jupyter.image')} loading="lazy"
          className="max-w-full" src={`data:image/${kind};base64,${value}`} />
        : <pre key={index} dir="ltr" className={`m-0 whitespace-pre-wrap break-words font-mono text-sm ${kind === 'stderr' ? 'text-destructive' : ''}`}>
          {value.replace(terminalStyle, '')}
        </pre>)}
      {result.truncated && <p className="mt-2 text-xs text-muted-foreground">{t('jupyter.truncated')}</p>}
      {result.unsupported && <p className="text-xs text-muted-foreground">{t('notebook.unsupportedOutput')}</p>}
    </div>
  )
}
