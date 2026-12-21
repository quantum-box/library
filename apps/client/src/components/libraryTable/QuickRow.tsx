import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Check, Plus, RefreshCw, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { RepositorySession } from '../../lib/libraryTable/repositorySession'

/** Add just a title without leaving the table. Only an explicit confirmation
 * submits. In particular, blurring the input never creates an empty row. */
export function QuickRow({ busy, session, view, onCreate }: {
  busy: boolean
  session: RepositorySession
  view: string
  onCreate: (name: string) => Promise<boolean>
}) {
  const { t } = useI18n()
  const name = useSyncExternalStore(session.subscribeToDrafts, () => session.draft(view))
  const setName = (value: string | null) => session.setDraft(view, value)
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  // The create promise can settle before React re-enables the controls.
  // Keep focus pending until the intended element is mounted and enabled.
  const pendingFocus = useRef<'input' | 'trigger' | null>(null)
  const restoreFocus = () => {
    const target = pendingFocus.current
    if (!target) return
    const node = target === 'input' ? input.current : trigger.current
    if (!node || node.disabled) return
    pendingFocus.current = null
    node.focus({ preventScroll: target === 'trigger' })
  }
  useLayoutEffect(restoreFocus)

  const close = () => {
    pendingFocus.current = 'trigger'
    setName(null)
  }
  const button = 'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-50'
  if (name === null) {
    return <button type="button" ref={trigger} data-testid="quick-add-row" disabled={busy} onClick={() => {
      pendingFocus.current = 'input'
      setName('')
    }}
      className="sticky left-0 flex h-11 items-center gap-2 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <Plus className="size-4" aria-hidden />{t('libraryTable.quickAdd')}
    </button>
  }
  return (
    <form className="sticky left-0 flex h-12 w-full max-w-lg items-center gap-1 px-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!name.trim() || busy) return
        void onCreate(name.trim()).then((ok) => {
          if (ok && session.draft(view) === name) close()
          else {
            pendingFocus.current = 'input'
            restoreFocus()
          }
        })
      }}>
      <input ref={input} value={name} onChange={(event) => setName(event.target.value)}
        data-testid="quick-row-name" disabled={busy} aria-label={t('apiKeys.nameLabel')} placeholder={t('apiKeys.nameLabel')}
        className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/20"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            if (event.key === 'Enter') event.preventDefault()
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }} />
      <button type="submit" disabled={busy || !name.trim()} aria-label={t('common.create')} className={button}>
        {busy ? <RefreshCw className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Check className="size-4" aria-hidden />}
      </button>
      <button type="button" disabled={busy} onClick={close} aria-label={t('common.cancel')} className={button}>
        <X className="size-4" aria-hidden />
      </button>
    </form>
  )
}
