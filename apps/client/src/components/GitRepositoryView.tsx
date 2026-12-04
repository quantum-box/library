import { Link, useBlocker } from '@tanstack/react-router'
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger, Input, Label } from '@tachyon-sdk/native-ui'
import { Braces, CodeXml, FileText, FolderOpen, GitBranch, History, Plus, RefreshCw, Settings2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import {
  DataEditorPage,
  EditorPageHeader,
  EditorPageLocation,
  EditorPageProperty,
  EditorSaveStatus,
  type DataEditorDocument,
} from './DataEditorPage'
import { supportsVisualMarkdown } from './blocknote/markdownCompatibility'
import { MarkdownRenderer } from './chat/MarkdownRenderer'
import { RepositoryDataHeader } from './RepositoryDataHeader'
import { useDocumentTitle } from '../lib/ui/useDocumentTitle'
import { notifyDataTreeChanged } from '../lib/ui/workspaceEvents'
import { repositoryBackendError } from './repositoryBackendError'

type OpenFile = RepositoryMarkdownFile & { path: string }

export interface GitFileNavigation {
  initialPath?: string
  onFileChange?: (path: string | undefined) => void
  createRequested?: boolean
  onCreateRequestHandled?: () => void
}

export function GitRepositoryView({
  target, initialPath, onFileChange, createRequested, onCreateRequestHandled,
}: GitFileNavigation & { target: LibraryRepoTarget }) {
  const { t } = useI18n()
  const [listing, setListing] = useState<RepositoryMarkdownTree | null>(null)
  const [query, setQuery] = useState('')
  const [file, setFile] = useState<OpenFile | null>(null)
  const [editorVersion, setEditorVersion] = useState(0)
  const [draft, setDraft] = useState<string | null>(null)
  const [queued, setQueued] = useState<string | null>(null)
  const [useSource, setUseSource] = useState(false)
  const [newPath, setNewPath] = useState<string | null>(null)
  const [filesOpen, setFilesOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [listingFailure, setListingFailure] = useState<unknown>(null)
  const [opening, setOpening] = useState(Boolean(initialPath))
  const [creating, setCreating] = useState(false)
  const [createdPath, setCreatedPath] = useState<string>()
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
      .then((tree) => {
        if (request.signal.aborted) return
        setListing(tree)
        setListingFailure(null)
      })
      .catch((error: unknown) => { if (!request.signal.aborted) setListingFailure(error) })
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

  const showFile = useCallback((next: OpenFile | null) => {
    setFile(next)
    setDraft(null)
    setQueued(null)
    setSaved(false)
    setSaveFailure(null)
    setCopyState(null)
    setUseSource(Boolean(next && !target.anonymous && !supportsVisualMarkdown(next.markdown)))
    setEditorVersion((version) => version + 1)
  }, [target.anonymous])

  useEffect(() => {
    if (!initialPath) return
    const request = new AbortController()
    setOpening(true)
    setFailure(null)
    void readRepositoryMarkdown(target, initialPath, request.signal)
      .then((content) => { if (!request.signal.aborted) showFile({ ...content, path: initialPath }) })
      .catch((error: unknown) => { if (!request.signal.aborted) setFailure(error) })
      .finally(() => { if (!request.signal.aborted) setOpening(false) })
    return () => request.abort()
  }, [initialPath, showFile, target])

  useEffect(() => {
    if (creating || !createdPath || !onFileChange) return
    // Wait for creation to settle so normal navigation runs through the blocker.
    setCreatedPath(undefined)
    onFileChange(createdPath)
  }, [createdPath, creating, onFileChange])

  async function open(path: string) {
    setFilesOpen(false)
    setOpening(true)
    setFailure(null)
    try {
      const content = await readRepositoryMarkdown(target, path)
      showFile({ ...content, path })
    } catch (error) {
      setFailure(error)
    } finally {
      setOpening(false)
    }
  }

  function reloadFiles() {
    setListingFailure(null)
    setLoading(true)
    setRefresh((current) => current + 1)
  }

  function reload() {
    reloadFiles()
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
      showFile({ ...result, path })
      // A search for a different file should not hide the one just created.
      setQuery('')
      setNewPath(null)
      setSaved(true)
      if (onFileChange) setCreatedPath(path)
      setListing({ head: result.head, paths: [...listing.paths, path].sort() })
      notifyDataTreeChanged(target)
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

  const params = { organization: target.org, repository: target.repo }
  const filename = file?.path.split('/').at(-1)
  const title = filename?.replace(/\.md$/i, '') || filename || target.repo
  useDocumentTitle(onFileChange ? title : undefined)
  const workspaceList = Boolean(onFileChange && !initialPath && !file && newPath === null)
  const canCreate = !target.anonymous && Boolean(listing) && !loading && !busy && !dirty
  const startCreating = useCallback(() => {
    setFilesOpen(false)
    setFailure(null)
    setNewPath('')
  }, [])

  useEffect(() => {
    if (!createRequested || !workspaceList || loading) return
    if (canCreate) startCreating()
    onCreateRequestHandled?.()
  }, [canCreate, createRequested, loading, onCreateRequestHandled, startCreating, workspaceList])

  const modeLabel = t(useSource ? 'repoBackend.visualEditor' : 'repoBackend.markdownSource')

  const fileList = (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex shrink-0 items-center gap-2">
        <Input type="search" data-testid={workspaceList ? 'git-file-filter' : undefined} aria-label={t('repoBackend.searchFiles')} placeholder={t('repoBackend.searchFiles')}
          className="min-w-0 flex-1" value={query} onChange={(event) => setQuery(event.target.value)} />
        <Button type="button" size="icon" variant="ghost" onClick={reloadFiles} disabled={loading || busy || dirty}
          aria-label={t('repoBackend.reload')} title={t('repoBackend.reload')}>
          <RefreshCw className="size-4" aria-hidden="true" />
        </Button>
      </div>
      {!target.anonymous && !workspaceList && <Button type="button" size="sm" variant="secondary" className="shrink-0 self-start"
        disabled={!canCreate} onClick={startCreating}>
        <Plus className="size-4" aria-hidden="true" />
        {t('repoBackend.newFile')}
      </Button>}
      {loading && <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p>}
      {listingFailure != null && <p role="alert" className="text-sm text-destructive">{repositoryBackendError(listingFailure, t)}</p>}
      {!loading && listing?.paths.length === 0 && <p className="text-sm text-muted-foreground">{t('repoBackend.noFiles')}</p>}
      {!loading && Boolean(listing?.paths.length) && shownPaths?.length === 0 && <p role="status" className="text-sm text-muted-foreground">{t('repoBackend.noMatchingFiles')}</p>}
      {shownPaths && shownPaths.length > 0 && (
        <ul className="min-h-0 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {shownPaths.map((path) => (
            <li key={path}>
              <Button type="button" variant="ghost" disabled={busy || dirty}
                aria-current={file?.path === path ? 'true' : undefined}
                className="h-auto w-full justify-start whitespace-normal break-all px-3 py-2 text-left aria-[current=true]:bg-surface-hover"
                onClick={() => {
                  if (file?.path === path) setFilesOpen(false)
                  else if (onFileChange) onFileChange(path)
                  else void open(path)
                }}>
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                {path}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )

  const historyAction = !target.anonymous && (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-7"
          aria-label={t('repoBackend.commitHistory')} title={t('repoBackend.commitHistory')}>
          <History className="size-4" aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('repoBackend.commitHistory')}</DialogTitle>
        </DialogHeader>
        <CommitHistory key={listing?.head ?? ''} target={target} />
      </DialogContent>
    </Dialog>
  )

  if (workspaceList) {
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <RepositoryDataHeader title={target.repo} organization={target.org} repository={target.repo} backendKind="CLOUDFLARE_ARTIFACTS">
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {historyAction}
            <Button type="button" size="sm" variant="primary" disabled={!canCreate} onClick={startCreating}>
              <Plus aria-hidden="true" />
              {t('repoBackend.newFile')}
            </Button>
          </div>
        </RepositoryDataHeader>
        <section aria-label={t('repoBackend.files')} className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
          {fileList}
        </section>
      </main>
    )
  }

  const header = (
    <EditorPageHeader
      organization={target.anonymous ? target.org : <Link to="/organizations/$organization" params={params}>{target.org}</Link>}
      repository={target.repo}
      location={file ? <EditorPageLocation title={filename ?? file.path} /> : undefined}
      icon={GitBranch}
      badge={t('repoBackend.CLOUDFLARE_ARTIFACTS')}
      back={file || (onFileChange && initialPath) ? { label: t('common.back'), disabled: busy || dirty || newPath !== null, onClick: () => {
        setFailure(null)
        if (onFileChange) onFileChange(undefined)
        else showFile(null)
      } } : undefined}
    >
      {file && newPath === null && (
        <Dialog open={filesOpen} onOpenChange={setFilesOpen}>
          <DialogTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="size-7"
              aria-label={t('repoBackend.files')} title={t('repoBackend.files')}>
              <FolderOpen className="size-4" aria-hidden="true" />
            </Button>
          </DialogTrigger>
          <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('repoBackend.files')}</DialogTitle>
              <DialogDescription className="sr-only">{t('repoBackend.selectFile')}</DialogDescription>
            </DialogHeader>
            {fileList}
          </DialogContent>
        </Dialog>
      )}
      {!target.anonymous && <>
        {historyAction}
        {file && newPath === null && (
          <>
            <EditorSaveStatus
              state={saveFailure != null ? 'failed' : dirty || saving ? 'saving' : saved ? 'saved' : 'idle'}
              savedLabel={t('repoBackend.saved')}
            />
            {canSwitchToVisual && <Button type="button" variant="ghost" size="icon" className="size-7"
              aria-label={modeLabel} title={modeLabel} aria-pressed={useSource} disabled={busy || dirty}
              onClick={() => setUseSource(!useSource)}>
              <CodeXml className="size-4" aria-hidden="true" />
            </Button>}
          </>
        )}
        <Button asChild variant="ghost" size="icon" className="size-7">
          <Link to="/$organization/$repository/api" params={params} aria-label={t('apiKeys.title')} title={t('apiKeys.title')}>
            <Braces className="size-4" aria-hidden="true" />
          </Link>
        </Button>
        <Button asChild variant="ghost" size="icon" className="size-7">
          <Link to="/$organization/$repository/settings" params={params} aria-label={t('common.settings')} title={t('common.settings')}>
            <Settings2 className="size-4" aria-hidden="true" />
          </Link>
        </Button>
      </>}
    </EditorPageHeader>
  )

  let document: DataEditorDocument
  if (newPath !== null) {
    document = {
      title: { value: t('repoBackend.newFile') },
      body: {
        content: (
          <form className="space-y-3" onSubmit={(event) => void createFile(event)}>
            <Label htmlFor="repo-markdown-path">{t('repoBackend.path')}</Label>
            <Input id="repo-markdown-path" value={newPath} placeholder="docs/guide.md" autoFocus
              onChange={(event) => setNewPath(event.target.value)} disabled={creating} required />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={creating} onClick={() => { setNewPath(null); setFailure(null) }}>{t('common.cancel')}</Button>
              <Button type="submit" variant="primary" disabled={creating || !newPath.trim()}>{t(creating ? 'common.saving' : 'common.create')}</Button>
            </div>
          </form>
        ),
      },
    }
  } else if (file) {
    const body: DataEditorDocument['body'] = !target.anonymous && !useSource ? {
      editorKey: String(editorVersion),
      editor: {
        value: file.markdown,
        format: 'markdown',
        markdownOnly: true,
        onDraftChange: changeDraft,
        onCommit: setQueued,
      },
    } : {
      content: target.anonymous ? <MarkdownRenderer content={file.markdown} /> : (
        <textarea aria-label={t('repoBackend.markdownSource')} value={draft ?? file.markdown} onChange={(event) => changeDraft(event.target.value)}
          spellCheck={false} className="min-h-72 w-full resize-y rounded-md border border-border bg-background p-3 font-mono text-sm" />
      ),
    }
    document = {
      title: { value: title },
      properties: (
        <EditorPageProperty label={t('repoBackend.path')}>
          <code className="break-all pt-0.5 text-sm">{file.path}</code>
        </EditorPageProperty>
      ),
      body,
      bodyInert: opening,
      beforeBody: (
        <>
          {saveFailure != null && (
            <div className="mb-4 space-y-2 rounded-md border border-border p-3">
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
        </>
      ),
    }
  } else {
    document = {
      title: { value: target.repo },
      body: { content: initialPath && onFileChange ? null : fileList },
    }
  }

  return (
    <DataEditorPage
      header={header}
      document={{
        ...document,
        beforeTitle: (
          <>
            {failure != null && <p role="alert" className="mb-3 text-sm text-destructive">{repositoryBackendError(failure, t)}</p>}
            {opening && <p role="status" className="mb-3 text-sm text-muted-foreground">{t('common.loading')}</p>}
          </>
        ),
      }}
    />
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
    <div className="min-h-0 overflow-y-auto">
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
