import { useBlocker } from '@tanstack/react-router'
import { Button, Input, Label } from '@tachyon-sdk/native-ui'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import {
  listRepositoryMarkdown,
  listRepositoryMarkdownCommits,
  readRepositoryMarkdown,
  RecordApiError,
  saveRepositoryMarkdown,
  type LibraryRepoTarget,
  type RepositoryMarkdownFile,
  type RepositoryMarkdownHistory,
  type RepositoryMarkdownTree,
} from '../lib/recordsApi'
import { RecordBodyEditor } from './RecordBodyEditor'
import { supportsVisualMarkdown } from './blocknote/markdownCompatibility'
import { MarkdownRenderer } from './chat/MarkdownRenderer'
import { repositoryBackendError } from './repositoryBackendError'

type OpenFile = RepositoryMarkdownFile & { path: string }

export function GitRepositoryView({ target }: { target: LibraryRepoTarget }) {
  const { t } = useI18n()
  const [listing, setListing] = useState<RepositoryMarkdownTree | null>(null)
  const [query, setQuery] = useState('')
  const [file, setFile] = useState<OpenFile | null>(null)
  const [editorVersion, setEditorVersion] = useState(0)
  const [draft, setDraft] = useState<string | null>(null)
  const [queued, setQueued] = useState<string | null>(null)
  const [useSource, setUseSource] = useState(false)
  const [newPath, setNewPath] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [saveFailure, setSaveFailure] = useState<unknown>(null)
  const [copyState, setCopyState] = useState<'copied' | 'failed' | null>(null)
  const [refresh, setRefresh] = useState(0)
  const saveInFlight = useRef(false)

  const dirty = draft !== null && draft !== file?.markdown
  const busy = opening || creating || saving
  const conflict = saveFailure instanceof RecordApiError && saveFailure.status === 409
  const search = query.trim().toLowerCase()
  const shownPaths = listing?.paths.filter((path) => path.toLowerCase().includes(search))
  const canSwitchToVisual = useMemo(() => !useSource || !file || supportsVisualMarkdown(file.markdown), [file, useSource])

  useBlocker({
    disabled: target.anonymous,
    enableBeforeUnload: dirty || saving || creating,
    shouldBlockFn: () => creating || ((dirty || saving) && !window.confirm(t('repoBackend.leaveDraft'))),
  })

  useEffect(() => {
    const request = new AbortController()
    void listRepositoryMarkdown(target, request.signal)
      .then((tree) => { if (!request.signal.aborted) setListing(tree) })
      .catch((error: unknown) => { if (!request.signal.aborted) setFailure(error) })
      .finally(() => { if (!request.signal.aborted) setLoading(false) })
    return () => request.abort()
  }, [target, refresh])

  useEffect(() => {
    if (!useSource || draft === null || !dirty) return
    const timer = window.setTimeout(() => setQueued(draft), 500)
    return () => window.clearTimeout(timer)
  }, [draft, dirty, useSource])

  useEffect(() => {
    // Only send the latest confirmed edit. A second save waits for the first
    // response so its expected_head comes from the acknowledged Git commit.
    if (!file || queued === null || !dirty || queued !== draft || saveFailure || saving || saveInFlight.current) return
    saveInFlight.current = true
    setSaving(true)
    void saveRepositoryMarkdown(target, {
      path: file.path,
      markdown: queued,
      expected_head: file.head,
      create: false,
    }).then((result) => {
      setFile({ ...result, path: file.path })
      setListing((current) => current && { ...current, head: result.head })
      setSaved(true)
    }).catch(setSaveFailure).finally(() => {
      saveInFlight.current = false
      setSaving(false)
    })
  }, [target, file, dirty, draft, queued, saveFailure, saving])

  function showFile(path: string, content: RepositoryMarkdownFile) {
    setFile({ ...content, path })
    setDraft(null)
    setQueued(null)
    setSaved(false)
    setSaveFailure(null)
    setCopyState(null)
    setUseSource(!target.anonymous && !supportsVisualMarkdown(content.markdown))
    setEditorVersion((version) => version + 1)
  }

  async function open(path: string) {
    setOpening(true)
    setFailure(null)
    try {
      showFile(path, await readRepositoryMarkdown(target, path))
    } catch (error) {
      setFailure(error)
    } finally {
      setOpening(false)
    }
  }

  function reload() {
    setFailure(null)
    setLoading(true)
    setRefresh((current) => current + 1)
    if (file) void open(file.path)
  }

  async function createFile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const path = newPath?.trim()
    if (!path || !listing || creating) return
    setCreating(true)
    setFailure(null)
    try {
      const result = await saveRepositoryMarkdown(target, {
        path, markdown: '', expected_head: listing.head, create: true,
      })
      showFile(path, result)
      // A search for a different file should not hide the one just created.
      setQuery('')
      setNewPath(null)
      setSaved(true)
      setListing({ head: result.head, paths: [...listing.paths, path].sort() })
      setRefresh((current) => current + 1)
    } catch (error) {
      setFailure(error)
      if (error instanceof RecordApiError && error.status === 409) {
        setRefresh((current) => current + 1)
      }
    } finally {
      setCreating(false)
    }
  }

  async function copyDraft() {
    if (draft === null) return
    try {
      await navigator.clipboard.writeText(draft)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  function changeDraft(markdown: string) {
    setDraft(markdown)
    setCopyState(null)
  }

  return (
    <section className="grid min-w-0 items-start gap-5 md:grid-cols-[16rem_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-4">
        <div className="rounded-lg border border-border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3">
            <h2 className="font-medium">{t('repoBackend.files')}</h2>
            <Button type="button" size="icon" variant="ghost" onClick={reload} disabled={loading || busy || dirty || newPath !== null}
              aria-label={t('repoBackend.reload')} title={t('repoBackend.reload')}>
              <RefreshCw className="size-4" aria-hidden="true" />
            </Button>
          </div>
          <div className="space-y-2 p-2">
            <Input type="search" aria-label={t('repoBackend.searchFiles')} placeholder={t('repoBackend.searchFiles')}
              value={query} onChange={(event) => setQuery(event.target.value)} />
            {!target.anonymous && <Button type="button" size="sm" className="w-full" disabled={!listing || loading || busy || dirty || newPath !== null} onClick={() => {
              setFailure(null)
              setNewPath('')
            }}>
              {t('repoBackend.newFile')}
            </Button>}
            {loading && <p role="status" className="p-2 text-sm text-muted-foreground">{t('common.loading')}</p>}
            {!loading && listing?.paths.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t('repoBackend.noFiles')}</p>}
            {!loading && Boolean(listing?.paths.length) && shownPaths?.length === 0 && <p role="status" className="p-2 text-sm text-muted-foreground">{t('repoBackend.noMatchingFiles')}</p>}
            <ul className="max-h-80 space-y-1 overflow-auto md:max-h-[60vh]">
              {shownPaths?.map((path) => (
                <li key={path}>
                  <Button type="button" variant="ghost" disabled={busy || dirty || newPath !== null}
                    aria-current={file?.path === path ? 'true' : undefined}
                    className="h-auto w-full justify-start whitespace-normal break-all px-2 py-1.5 text-left aria-[current=true]:bg-surface-hover"
                    onClick={() => { if (file?.path !== path) void open(path) }}>
                    {path}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        {!target.anonymous && <section className="rounded-lg border border-border" aria-label={t('repoBackend.commitHistory')}>
          <Button type="button" variant="ghost" className="w-full justify-between" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
            {t('repoBackend.commitHistory')}
            <ChevronDown className={historyOpen ? 'size-4 rotate-180' : 'size-4'} aria-hidden="true" />
          </Button>
          {historyOpen && <CommitHistory key={listing?.head ?? ''} target={target} />}
        </section>}
      </aside>
      <div className="min-w-0 rounded-lg border border-border p-4 sm:p-6">
        {failure != null && <p role="alert" className="mb-3 text-sm text-destructive">{repositoryBackendError(failure, t)}</p>}
        {opening && <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p>}
        {newPath !== null ? (
          <form className="space-y-3" onSubmit={(event) => void createFile(event)}>
            <Label htmlFor="repo-markdown-path">{t('repoBackend.path')}</Label>
            <Input id="repo-markdown-path" value={newPath} placeholder="docs/guide.md" autoFocus
              onChange={(event) => setNewPath(event.target.value)} disabled={creating} required />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={creating} onClick={() => { setNewPath(null); setFailure(null) }}>{t('common.cancel')}</Button>
              <Button type="submit" variant="primary" disabled={creating || !newPath.trim()}>{t(creating ? 'common.saving' : 'common.create')}</Button>
            </div>
          </form>
        ) : file && !opening ? (
          <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <h2 className="break-all font-mono text-sm font-medium">{file.path}</h2>
              {!target.anonymous && <div className="flex items-center gap-2">
                {saveFailure == null && (dirty || saving || saved) && (
                  <span role="status" className="text-xs text-muted-foreground">{t(dirty || saving ? 'common.saving' : 'repoBackend.saved')}</span>
                )}
                {canSwitchToVisual && <Button type="button" variant="ghost" size="sm" disabled={busy || dirty}
                  onClick={() => setUseSource(!useSource)}>{t(useSource ? 'repoBackend.visualEditor' : 'repoBackend.markdownSource')}</Button>}
              </div>}
            </div>
            {saveFailure != null && (
              <div className="mb-3 space-y-2 rounded-md border border-border p-3">
                <p role="alert" className="text-sm text-destructive">{repositoryBackendError(saveFailure, t)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  {dirty && <Button type="button" size="sm" variant="secondary" onClick={() => void copyDraft()}>{t(copyState === 'copied' ? 'common.copied' : 'repoBackend.copyDraft')}</Button>}
                  {!conflict && <Button type="button" size="sm" variant="secondary" onClick={() => setSaveFailure(null)}>{t('common.retry')}</Button>}
                  <Button type="button" size="sm" variant="ghost" disabled={opening} onClick={() => {
                    if (!dirty || window.confirm(t('repoBackend.leaveDraft'))) reload()
                  }}>{t('repoBackend.reload')}</Button>
                </div>
                {copyState === 'failed' && <textarea readOnly className="w-full rounded-md border border-border p-2 font-mono text-sm" aria-label={t('repoBackend.markdownSource')} value={draft ?? ''} />}
              </div>
            )}
            {!canSwitchToVisual && <p className="mb-2 text-xs text-muted-foreground">{t('repoBackend.preserveSource')}</p>}
            {target.anonymous ? <MarkdownRenderer content={file.markdown} /> : useSource ? (
              <textarea aria-label={t('repoBackend.markdownSource')} value={draft ?? file.markdown} onChange={(event) => changeDraft(event.target.value)}
                spellCheck={false} className="min-h-72 w-full resize-y rounded-md border border-border bg-background p-3 font-mono text-sm" />
            ) : (
              <RecordBodyEditor key={editorVersion} value={file.markdown} format="markdown" surface="page" markdownOnly
                onDraftChange={changeDraft} onCommit={setQueued} />
            )}
          </>
        ) : !opening && !loading && <p className="text-sm text-muted-foreground">{t('repoBackend.selectFile')}</p>}
      </div>
    </section>
  )
}

function CommitHistory({ target }: { target: LibraryRepoTarget }) {
  const { t, formatDate } = useI18n()
  const [history, setHistory] = useState<RepositoryMarkdownHistory | null>(null)
  const [request, setRequest] = useState<{ before?: string }>({})
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    void listRepositoryMarkdownCommits(target, request.before, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return
        setHistory((previous) => request.before && previous
          ? { ...page, commits: [...previous.commits, ...page.commits] }
          : page)
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [request, target])

  function fetchPage(before?: string) {
    setLoading(true)
    setFailed(false)
    setRequest({ before })
  }

  return (
    <div className="border-t border-border p-3">
      {loading && <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p>}
      {failed && <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-destructive">{t('repoBackend.historyUnavailable')}</p>
        <Button type="button" size="sm" variant="secondary" onClick={() => fetchPage()}>{t('repoBackend.reload')}</Button>
      </div>}
      {!loading && !failed && history?.commits.length === 0 && <p className="text-sm text-muted-foreground">{t('repoBackend.noCommits')}</p>}
      <ol className="divide-y divide-border">
        {history?.commits.map((commit) => (
          <li key={commit.sha} className="space-y-1 py-2">
            <p className="break-words text-sm font-medium">{commit.message || t('repoBackend.noCommitMessage')}</p>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <code title={commit.sha}>{commit.sha.slice(0, 8)}</code>
              {commit.author && <span>{commit.author}</span>}
              <span>{formatDate(commit.committed_at * 1000, { dateStyle: 'medium', timeStyle: 'short' })}</span>
            </div>
          </li>
        ))}
      </ol>
      {!failed && history?.next_before && <Button type="button" size="sm" variant="ghost" disabled={loading}
        onClick={() => fetchPage(history.next_before ?? undefined)}>{t('libraryTable.loadMore')}</Button>}
    </div>
  )
}
