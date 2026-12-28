import { useBlocker } from '@tanstack/react-router'
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label } from '@tachyon-sdk/native-ui'
import { GitCommitHorizontal } from 'lucide-react'
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { useI18n, type MessageKey } from '../../i18n'
import { RecordApiError, type RepositoryNotebookCommit, type RepositoryNotebookFile } from '../../lib/recordsApi'
import { cellEdit, clearsResults, hasCellChanges, initialCells, type DraftCell } from './draft'
import { NotebookCells } from './NotebookCells'
import { hasShortcutModifier } from '../../lib/ui/platform'

interface Props {
  file: RepositoryNotebookFile & { path: string }
  onCommit: (change: RepositoryNotebookCommit) => Promise<void>
  onCancel: (reload: boolean) => void
}

const blockNavigation = () => true

export default function RepositoryNotebookEditor({ file, onCommit, onCancel }: Props) {
  const { t } = useI18n()
  const [cells, setCells] = useState(() => initialCells(file.notebook))
  const [message, setMessage] = useState(() => t('repoBackend.defaultCommit', { file: file.path.split('/').pop()! }).slice(0, 256))
  const [dialog, setDialog] = useState<'commit' | 'discard'>()
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [failure, setFailure] = useState<MessageKey>()
  const submitting = useRef(false)
  const messageId = useId()
  const dirty = hasCellChanges(cells, file.notebook.cells.length)
  const canCommit = dirty && !saving && !conflict
  const valid = !!message.trim() && !/\p{Cc}/u.test(message)
  const blocker = useBlocker({ shouldBlockFn: blockNavigation, disabled: !dirty, withResolver: true, enableBeforeUnload: true })
  const leaving = blocker.status === 'blocked'

  // Cmd/Ctrl+S opens the same review step as the button. Only form
  // submission is allowed to create a commit on the shared branch.
  function review() {
    if (!canCommit) return
    setFailure(undefined)
    setDialog('commit')
  }
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || !hasShortcutModifier(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return
    event.preventDefault()
    if (!document.querySelector('[role="dialog"]')) review()
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcut(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  async function commit() {
    if (!canCommit || !valid || submitting.current) return
    submitting.current = true
    setSaving(true)
    setFailure(undefined)
    try {
      await onCommit({ path: file.path, expected_head: file.head, message: message.trim(), cells: cells.map(cellEdit) })
    } catch (error) {
      const status = error instanceof RecordApiError ? error.status : undefined
      if (status === 409 || status === 404) {
        setConflict(true)
        setDialog(undefined)
      } else {
        setFailure(status === 400 || status === 413 || status === 422 ? 'repoBackend.invalidEdits' : 'repoBackend.unavailable')
      }
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  function closeDiscard() {
    if (leaving) blocker.reset()
    else setDialog(undefined)
  }

  return (
    <>
      <NotebookCells hasFileHeader notebook={file.notebook} editor={{ cells, update: setCells, locked: saving }} actions={(
        <>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
            <Button type="button" variant="ghost" size="sm" disabled={saving}
              onClick={() => dirty ? setDialog('discard') : onCancel(conflict)}>
              {t(conflict ? 'repoBackend.reload' : 'common.cancel')}
            </Button>
            <Button type="button" variant={dirty ? 'primary' : 'secondary'} size="sm"
              aria-keyshortcuts="Meta+S Control+S" disabled={!canCommit} onClick={review}>
              <GitCommitHorizontal aria-hidden="true" />{t(saving ? 'common.saving' : 'repoBackend.commit')}
            </Button>
          </div>
          {conflict && <p role="alert" className="w-full py-1 text-sm text-destructive">{t('repoBackend.commitConflict')}</p>}
        </>
      )} />
      <Dialog open={dialog === 'commit' && !leaving} onOpenChange={(open) => { if (!open && !saving) setDialog(undefined) }}>
        <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('repoBackend.commitMain')}</DialogTitle>
            <DialogDescription className="break-all font-mono text-xs" dir="ltr">
              {file.path} · {file.head.slice(0, 8)}
            </DialogDescription>
          </DialogHeader>
          <ChangeSummary cells={cells} originalCount={file.notebook.cells.length} />
          <form className="grid min-w-0 gap-4" onSubmit={(event) => { event.preventDefault(); void commit() }}>
            <div className="space-y-1.5">
              <Label htmlFor={messageId}>{t('repoBackend.commitMessage')}</Label>
              <Input id={messageId} value={message} maxLength={256} required disabled={saving} dir="auto"
                onChange={(event) => { setMessage(event.currentTarget.value); setFailure(undefined) }} />
            </div>
            {failure && <p role="alert" className="text-sm text-destructive">{t(failure)}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={saving} onClick={() => setDialog(undefined)}>{t('common.cancel')}</Button>
              <Button type="submit" variant="primary" disabled={!canCommit || !valid}>
                <GitCommitHorizontal aria-hidden="true" />{t(saving ? 'common.saving' : 'repoBackend.commitMain')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === 'discard' || leaving} onOpenChange={(open) => { if (!open) closeDiscard() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('branch.discard')}</DialogTitle>
            <DialogDescription className="break-words">{t('notebook.leaveHint', { name: file.path })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={closeDiscard}>{t('common.cancel')}</Button>
            <Button type="button" variant="destructive" disabled={saving} onClick={() => leaving ? blocker.proceed() : onCancel(conflict)}>
              {t('viewTabs.discard')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ChangeSummary({ cells, originalCount }: { cells: DraftCell[]; originalCount: number }) {
  const { t, formatCount } = useI18n()
  let added = 0
  let edited = 0
  let cleared = 0
  let reordered = false
  let last = -1
  for (const cell of cells) {
    const { index, original, source } = cell
    if (index === undefined) {
      added++
      continue
    }
    if (source !== original.source) edited++
    if (clearsResults(cell)) cleared++
    if (index < last) reordered = true
    last = index
  }
  const removed = originalCount + added - cells.length
  return (
    <div className="rounded-md bg-muted px-3 py-2 text-sm">
      <p>{t('repoBackend.cellChanges', { added: formatCount(added), edited: formatCount(edited), removed: formatCount(removed) })}</p>
      {reordered && <p>{t('repoBackend.reordered')}</p>}
      {cleared > 0 && <p className="mt-1 text-xs">{t('repoBackend.clearResults', { count: formatCount(cleared) })}</p>}
    </div>
  )
}
