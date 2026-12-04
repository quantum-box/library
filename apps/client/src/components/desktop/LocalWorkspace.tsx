import { Button, Input } from '@tachyon-sdk/native-ui'
import { Cloud, FileText, FolderOpen, RefreshCw, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useI18n, type MessageKey } from '../../i18n'
import {
  chooseLocalFolder,
  chooseLocalNote,
  listLocalNotes,
  readLocalNote,
  type LocalFolder,
  type LocalNote,
} from '../../lib/desktop/localWorkspace'
import { MarkdownRenderer } from '../chat/MarkdownRenderer'
import { WindowTabStrip } from './WindowTabStrip'

const errors = new Map<unknown, MessageKey>([
  ['invalid_path', 'local.invalidPath'],
  ['missing', 'local.missing'],
  ['too_large', 'local.tooLarge'],
  ['invalid_encoding', 'local.invalidEncoding'],
  ['invalid_manifest', 'local.invalidManifest'],
  ['folder_changed', 'local.folderChanged'],
])

export function LocalWorkspace() {
  const { t } = useI18n()
  const [folder, setFolder] = useState<LocalFolder | null>(null)
  const [query, setQuery] = useState('')
  const [paths, setPaths] = useState<string[]>([])
  const [listVersion, setListVersion] = useState(0)
  const [listing, setListing] = useState(false)
  const [note, setNote] = useState<LocalNote | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<MessageKey | null>(null)
  const [listError, setListError] = useState<MessageKey | null>(null)

  useEffect(() => {
    if (!folder) return
    let active = true
    const timer = window.setTimeout(() => {
      setListing(true)
      setListError(null)
      listLocalNotes(folder, query)
        .then((next) => { if (active) setPaths(next) })
        .catch((reason: unknown) => {
          if (active) setListError(errors.get(reason) ?? 'local.unavailable')
        })
        .finally(() => { if (active) setListing(false) })
    }, query ? 180 : 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [folder, query, listVersion])

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (reason) {
      setError(errors.get(reason) ?? 'local.unavailable')
    } finally {
      setBusy(false)
    }
  }

  function openFile() {
    void run(async () => {
      const next = await chooseLocalNote()
      if (!next) return
      setFolder(null)
      setNote(next)
    })
  }

  function openFolder() {
    void run(async () => {
      const next = await chooseLocalFolder()
      if (!next) return
      setPaths([])
      setListing(true)
      setQuery('')
      setFolder(next)
      setNote(null)
    })
  }

  function openNote(path: string) {
    if (folder) void run(async () => setNote(await readLocalNote(folder, path)))
  }

  function refresh() {
    setListVersion((version) => version + 1)
    if (note) openNote(note.path)
  }

  const hasSelection = folder !== null || note !== null
  const openActions = (
    <>
      <Button size="sm" variant={hasSelection ? 'secondary' : 'primary'} onClick={openFile} disabled={busy}>
        <FileText aria-hidden="true" />{t('local.openFile')}
      </Button>
      <Button size="sm" variant={hasSelection ? 'ghost' : 'secondary'} onClick={openFolder} disabled={busy}>
        <FolderOpen aria-hidden="true" />{t('local.openFolder')}
      </Button>
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <WindowTabStrip pathname="/local" />
      <main className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <FolderOpen className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <h1 className="shrink-0 font-semibold">{t('local.title')}</h1>
            {folder && (
              <span className="truncate border-l border-border pl-2 text-muted-foreground" title={folder.path}>
                {folder.name}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {hasSelection && openActions}
            <Button size="sm" variant="ghost" asChild>
              <a href="/home"><Cloud aria-hidden="true" />{t('local.cloud')}</a>
            </Button>
          </div>
        </header>

        {error && <p role="alert" className="border-b border-border px-5 py-2 text-sm text-destructive">{t(error)}</p>}
        {!hasSelection ? (
          <div className="grid flex-1 place-items-center p-6">
            <div className="w-full max-w-sm rounded-lg border border-border bg-surface p-6">
              <FileText className="mb-4 size-7 text-primary" aria-hidden="true" />
              <h2 className="text-lg font-semibold">{t('repoBackend.files')}</h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">{t('local.openHint')}</p>
              <div className="mt-5 flex flex-wrap gap-2">{openActions}</div>
            </div>
          </div>
        ) : (
          <div className={folder
            ? 'grid min-h-0 flex-1 grid-cols-[minmax(220px,280px)_minmax(0,1fr)]'
            : 'flex min-h-0 flex-1'}>
            {folder && (
              <aside className="flex min-h-0 flex-col border-r border-border bg-surface">
                <div className="flex items-center gap-2 border-b border-border p-3">
                  <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
                    <Input className="h-9 pl-8" aria-label={t('local.search')} placeholder={t('local.search')}
                      value={query} onChange={(event) => setQuery(event.target.value)} />
                  </div>
                  <Button variant="ghost" size="icon" onClick={refresh} disabled={busy} aria-label={t('repoBackend.reload')}>
                    <RefreshCw aria-hidden="true" />
                  </Button>
                </div>
                <nav aria-label={t('local.notes')} aria-busy={listing} className="min-h-0 flex-1 overflow-auto p-2">
                  {listError ? (
                    <p role="alert" className="px-2 py-3 text-sm text-destructive">{t(listError)}</p>
                  ) : paths.length === 0 ? (
                    <p className="px-2 py-3 text-sm text-muted-foreground">
                      {t(listing ? 'common.loading' : query.trim() ? 'local.noResults' : 'local.empty')}
                    </p>
                  ) : paths.map((path) => {
                    const parts = path.split('/')
                    const filename = parts.pop()
                    return (
                      <button key={path} type="button" title={path} onClick={() => openNote(path)}
                        disabled={busy} aria-current={note?.path === path ? 'page' : undefined}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted disabled:opacity-60 aria-[current=page]:bg-selected aria-[current=page]:text-primary">
                        <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block truncate">{filename}</span>
                          {parts.length > 0 && <span className="block truncate text-xs text-muted-foreground">{parts.join('/')}</span>}
                        </span>
                      </button>
                    )
                  })}
                </nav>
              </aside>
            )}
            <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-busy={busy}>
              {note ? (
                <>
                  <h2 className="shrink-0 truncate border-b border-border px-5 py-3 font-mono text-sm font-semibold" title={note.path}>
                    {note.path}
                  </h2>
                  <div className="min-h-0 flex-1 overflow-auto">
                    <div className="mx-auto max-w-4xl px-6 py-5">
                      <MarkdownRenderer content={note.markdown} allowImages={false} />
                    </div>
                  </div>
                </>
              ) : (
                <div className="m-auto p-6 text-center text-sm text-muted-foreground">
                  <FileText className="mx-auto mb-3 size-6" aria-hidden="true" />
                  {t('local.selectNote')}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  )
}
