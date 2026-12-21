import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@tachyon-sdk/native-ui'
import { FileText, NotebookText } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useI18n, type MessageKey } from '../../i18n'
import {
  createLocalDocument, localWorkspaceError, type LocalDocumentKind, type LocalFolder, type LocalNote,
  type LocalRoot, type LocalSelection,
} from '../../lib/desktop/localWorkspace'

interface Props {
  folder: LocalFolder | null
  root: LocalRoot
  current?: LocalSelection
  onCreated: (file: LocalNote) => void
  onCancel: () => void
}

const types = {
  markdown: { label: 'notebook.markdown', extension: '.md', icon: FileText },
  notebook: { label: 'notebook.title', extension: '.ipynb', icon: NotebookText },
} as const

const suffix = /\.(md|ipynb)$/i

export function NewLocalDocument({ folder, root, current, onCreated, onCancel }: Props) {
  const { t } = useI18n()
  const [kind, setKind] = useState<LocalDocumentKind>('markdown')
  const [name, setName] = useState(() => {
    const path = current?.root === root ? current.path : ''
    return path.slice(0, path.lastIndexOf('/') + 1)
  })
  const [error, setError] = useState<MessageKey>()
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const submitted = useRef(false)
  const labelId = useId()
  const hintId = useId()
  const extension = types[kind].extension
  const entered = name.trim()
  const path = suffix.test(entered) ? entered : entered + extension
  const valid = !folder || !!path.split('/').pop()?.replace(suffix, '').trim()

  useEffect(() => {
    if (!error || !input.current) return
    const field = input.current
    field.focus()
    field.setSelectionRange(field.value.lastIndexOf('/') + 1, field.value.replace(suffix, '').length)
  }, [error])

  function select(next: LocalDocumentKind) {
    setKind(next)
    setName((value) => value.trimEnd().replace(suffix, types[next].extension))
    setError(undefined)
    input.current?.focus()
  }

  async function create() {
    if (submitted.current || !valid) return
    submitted.current = true
    setBusy(true)
    setError(undefined)
    try {
      const file = await createLocalDocument(kind, folder ? { folder: folder.id, root, path } : undefined)
      if (file) return onCreated(file)
      submitted.current = false
      onCancel()
    } catch (reason) {
      submitted.current = false
      setError(localWorkspaceError(reason))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
      <DialogContent className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          if (input.current) {
            event.preventDefault()
            input.current.focus()
          }
        }}
        onCloseAutoFocus={(event) => { if (submitted.current) event.preventDefault() }}>
        <DialogHeader>
          <DialogTitle>{t('local.newFile')}</DialogTitle>
          <DialogDescription className="break-words">
            {folder ? t('local.createIn', { folder: folder.name, section: t(root === 'files' ? 'local.files' : 'local.notes') })
              : t('local.chooseDestination')}
          </DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={(event) => { event.preventDefault(); void create() }}>
          <div className="grid grid-cols-2 gap-2">
            {(['markdown', 'notebook'] as const).map((id) => {
              const { icon: Icon, label, extension } = types[id]
              return (
                <button key={id} type="button" disabled={busy} aria-pressed={kind === id} onClick={() => select(id)}
                  className="flex items-center gap-2 rounded-lg border border-border px-3 py-3 text-left text-sm hover:bg-muted focus-visible:outline-primary aria-pressed:border-primary aria-pressed:bg-primary/5">
                  <Icon className="size-5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="font-medium">{t(label)}<span className="block font-mono text-xs font-normal text-muted-foreground">{extension}</span></span>
                </button>
              )
            })}
          </div>
          {folder && (
            <div className="grid gap-1.5 text-sm font-medium">
              <label htmlFor={labelId}>{t('repoBackend.path')}</label>
              <Input id={labelId} ref={input} value={name} aria-describedby={hintId} placeholder={t('common.untitled') + extension} spellCheck={false}
                autoCapitalize="off" autoCorrect="off" dir="ltr" className="font-mono font-normal" disabled={busy}
                onChange={(event) => {
                  const next = event.target.value
                  setName(next)
                  setError(undefined)
                  if (suffix.test(next.trim())) setKind(/\.md$/i.test(next.trim()) ? 'markdown' : 'notebook')
                }} />
              <span id={hintId} className="break-all text-xs font-normal text-muted-foreground" dir="ltr">
                {valid ? path : t('local.relativePath')}
              </span>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={busy || !valid}>
              {t(folder ? 'common.create' : 'local.chooseLocation')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
