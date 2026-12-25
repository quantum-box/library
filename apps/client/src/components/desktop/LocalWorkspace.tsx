import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { ArrowLeft, FileText, FlaskConical, FolderOpen, Plus, Search } from 'lucide-react'
import { lazy, Suspense, useEffect, useEffectEvent, useState } from 'react'
import { useI18n, type MessageKey } from '../../i18n'
import { openPreviewFeatures, supportsJupyter } from '../../lib/desktop/jupyter'
import {
  chooseLocalFolder, chooseLocalNote, clearLocalHistory, localWorkspaceError, previewLocalFile,
  readLocalNote, reopenLocalWorkspace, restoreLocalWorkspace, returnToLocalNote,
  type LocalFolder, type LocalLocation, type LocalNote, type LocalPreview, type LocalRoot, type LocalSelection,
} from '../../lib/desktop/localWorkspace'
import { LocalCopyButton } from './LocalCopyButton'
import { LocalExplorer } from './LocalExplorer'
import { LocalRecents } from './LocalRecents'
import { NewLocalDocument } from './NewLocalDocument'
import { useLocalDocument } from './useLocalDocument'
import { WindowTabStrip } from './WindowTabStrip'
import { WorkspaceModeSwitch } from './WorkspaceModeSwitch'

// Browsing folders shouldn't require the Markdown parser or syntax grammars.
const LocalFilePreview = lazy(() => import('./LocalFilePreview'))

export function LocalWorkspace() {
  const { t } = useI18n()
  const [folder, setFolder] = useState<LocalFolder | null>(null)
  const [root, setRoot] = useState<LocalRoot>('files')
  const [creating, setCreating] = useState(false)
  const [preview, setPreview] = useState<LocalPreview | null>(null)
  const [loading, setBusy] = useState(false)
  const { note, open, editor, protect, pending, leave } = useLocalDocument(loading, !!preview)
  const busy = loading || !!editor?.saving
  const [restoring, setRestoring] = useState(true)
  const [reveal, setReveal] = useState(0)
  const [error, setError] = useState<MessageKey | null>(null)

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (reason) {
      setError(localWorkspaceError(reason))
    } finally {
      setBusy(false)
    }
  }

  async function loadPath(from: LocalFolder, { path, root }: LocalSelection) {
    if (root === 'files' && !/\.(md|ipynb)$/i.test(path)) {
      setPreview(await previewLocalFile(from, path))
      return
    }
    const next = await readLocalNote(from, path, root)
    setPreview(null)
    open({ ...next, root })
  }

  async function showLocation(location: Promise<LocalLocation | null>) {
    const next = await location
    if (!next) return
    setPreview(null)
    if (!('id' in next)) {
      setFolder(null)
      open({ ...next, root: 'notes' })
      return
    }
    setFolder(next)
    setRoot(next.last?.root ?? 'files')
    open(null)
    // Keep the tree usable if a remembered file was removed or renamed.
    if (next.last) await loadPath(next, next.last)
  }

  const restore = useEffectEvent(() => {
    void run(() => showLocation(restoreLocalWorkspace())).finally(() => setRestoring(false))
  })
  useEffect(() => {
    // Restoring issues a new native grant. Avoid replacing it during
    // StrictMode's initial effect cleanup and remount.
    let active = true
    queueMicrotask(() => { if (active) restore() })
    return () => { active = false }
  }, [])

  function selectFile(target: LocalSelection, action: () => Promise<void>) {
    // Text previews leave the editor mounted. Selecting a different note
    // or reloading it would replace the draft and needs a decision first.
    if (target.root === 'files' && !/\.(md|ipynb)$/i.test(target.path)) void run(action)
    else protect(() => void run(action))
  }

  function openPath(path: string, root: LocalRoot) {
    if (preview && note?.path === path && note.root === root) return backToNote()
    if (folder) selectFile({ path, root }, () => loadPath(folder, { path, root }))
  }

  function reopenFile(target: LocalSelection) {
    if (!folder) return
    selectFile(target, async () => {
      await loadPath(folder, target)
      setRoot(target.root)
      setFolder({ ...folder, last: target })
      setReveal((n) => n + 1)
    })
  }

  function created(file: LocalNote) {
    setCreating(false)
    setError(null)
    setPreview(null)
    if (folder) {
      setFolder({ ...folder, last: { root, path: file.path } })
      setReveal((n) => n + 1)
    }
    open({ ...file, root: folder ? root : 'notes', created: true })
  }

  function backToNote() {
    if (!folder || !note) return
    setPreview(null)
    void run(() => returnToLocalNote(folder, note))
  }

  const current = preview ? { root: 'files' as const, path: preview.path } : note ?? undefined
  const hasSelection = folder !== null || note !== null
  const openActions = (
    <>
      <Button size="sm" variant="primary" onClick={() => protect(() => setCreating(true))} disabled={busy}>
        <Plus aria-hidden="true" />{t('local.newFile')}
      </Button>
      <Button size="sm" variant={hasSelection ? 'ghost' : 'secondary'} onClick={() => protect(() => void run(() => showLocation(chooseLocalFolder())))} disabled={busy}>
        <FolderOpen aria-hidden="true" />{t('local.openFolder')}
      </Button>
      <Button size="sm" variant="secondary" title={t('notebook.fileTypes')}
        onClick={() => protect(() => void run(() => showLocation(chooseLocalNote())))} disabled={busy}>
        <FileText aria-hidden="true" />{t('local.openFile')}
      </Button>
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <WindowTabStrip pathname="/local" beforeNavigate={protect} />
      <main className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <FolderOpen className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <h1 className="shrink-0 font-semibold">{t('local.title')}</h1>
            <LocalRecents folder={folder} current={current} busy={busy || restoring}
              onReopen={(id) => protect(() => void run(() => showLocation(reopenLocalWorkspace(id))))}
              onFile={reopenFile} onClear={() => void run(clearLocalHistory)} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasSelection && openActions}
            {supportsJupyter() && (
              <Button size="sm" variant="ghost" onClick={openPreviewFeatures}>
                <FlaskConical aria-hidden="true" />{t('preview.title')}
              </Button>
            )}
            <WorkspaceModeSwitch current="local" className="w-48" beforeSwitch={editor?.dirty ? protect : undefined} />
          </div>
        </header>

        {error && <p role="alert" className="border-b border-border px-5 py-2 text-sm text-destructive">{t(error)}</p>}
        {editor?.error && <p role="alert" className="border-b border-border px-5 py-2 text-sm text-destructive">{t(editor.error)}</p>}
        {restoring && !hasSelection ? (
          <p role="status" className="m-auto text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : !hasSelection ? (
          <div className="grid flex-1 place-items-center p-6">
            <div className="w-full max-w-lg rounded-lg border border-border bg-surface p-6">
              <FolderOpen className="mb-4 size-7 text-primary" aria-hidden="true" />
              <h2 className="text-lg font-semibold">{t('local.openTitle')}</h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">{t('local.openHint')}</p>
              <div className="mt-5 flex flex-wrap gap-2">{openActions}</div>
            </div>
          </div>
        ) : (
          <div className={folder
            ? 'grid min-h-0 flex-1 grid-cols-[clamp(240px,24vw,336px)_minmax(0,1fr)]'
            : 'flex min-h-0 flex-1'}>
            {folder && (
              <LocalExplorer key={folder.id + ':' + reveal} folder={folder} busy={busy} current={current} onOpen={openPath}
                root={root} onRootChange={setRoot}
                onRefresh={() => { if (current) openPath(current.path, current.root) }} />
            )}
            <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-busy={busy}>
              {current ? (
                <div className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border px-4 py-1.5">
                  {preview && note && (
                    <Button size="sm" variant="ghost" className="max-w-[35%] shrink-0 text-xs" title={note.path}
                      disabled={busy} onClick={backToNote}>
                      <ArrowLeft aria-hidden="true" /><span className="truncate">{note.path.split('/').pop()}</span>
                    </Button>
                  )}
                  {preview && editor?.dirty && (
                    <span className="shrink-0 text-xs text-muted-foreground">{t('notebook.unsaved')}</span>
                  )}
                  <h2 className="min-w-0 flex-1 select-text truncate font-mono text-sm font-medium" title={current.path} dir="ltr">
                    {current.path}
                  </h2>
                  {folder && <LocalCopyButton key={current.path} value={current.path} path />}
                </div>
              ) : (
                <div className="m-auto grid justify-items-center gap-3 p-6 text-center text-sm text-muted-foreground">
                  <Search className="size-6" aria-hidden="true" />
                  <p>{t('local.selectFile')}</p>
                </div>
              )}
              {current && (
                <Suspense fallback={<p role="status" className="m-auto text-sm text-muted-foreground">{t('common.loading')}</p>}>
                  <LocalFilePreview preview={preview} note={note} editor={editor} />
                </Suspense>
              )}
            </section>
          </div>
        )}
      </main>
      {creating && (
        <NewLocalDocument folder={folder} root={root} current={current} onCreated={created} onCancel={() => setCreating(false)} />
      )}
      <Dialog open={pending} onOpenChange={(next) => { if (!next) void leave('cancel') }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t(note && 'markdown' in note ? 'notebook.fileLeaveTitle' : 'notebook.leaveTitle')}</DialogTitle>
            <DialogDescription className="break-words">{t('notebook.leaveHint', { name: note?.path ?? '' })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" onClick={() => void leave('cancel')}>{t('common.cancel')}</Button>
            <Button type="button" variant="ghost" className="text-destructive" onClick={() => void leave('discard')}>{t('notebook.discard')}</Button>
            <Button type="button" variant="primary" disabled={editor?.locked} onClick={() => void leave('save')}>{t('common.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
