import { Link, useBlocker, useNavigate, useRouterState } from '@tanstack/react-router'
import { Button, Input, Label } from '@tachyon-sdk/native-ui'
import { ArrowLeft, ChevronRight, FileText, FolderGit2, NotebookText, PanelLeftClose, PanelLeftOpen, Pencil } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import {
  describeRepositoryDataset,
  listRepositoryMarkdown,
  previewRepositoryDataset,
  readRepositoryMarkdown,
  readRepositoryNotebook,
  RecordApiError,
  saveRepositoryMarkdown,
  saveRepositoryNotebook,
  type RepositoryNotebookCommit,
  type LibraryRepoBackendKind,
  type RepositoryDataset,
  type RepositoryDatasetPreview,
  type RepositoryMarkdownTree,
  type RepositoryNotebookFile,
} from '../lib/recordsApi'
import { documentHash, readDocumentHash, resolveDocumentLink } from '../lib/repositoryLinks'
import { MarkdownRenderer } from './chat/MarkdownRenderer'
import { MarkdownLinkContext } from './chat/markdownLinks'
import type { NotebookRange } from './notebook/NotebookPreview'
import { RepositoryFileTree } from './RepositoryFileTree'
import { RepositoryHeader } from './RepositoryHeader'
import { UnsavedChangesGuard } from './UnsavedChangesGuard'

const NotebookPreview = lazy(() => import('./notebook/NotebookPreview'))
const RepositoryNotebookEditor = lazy(() => import('./notebook/RepositoryNotebookEditor'))
const isNotebook = (path: string) => /\.ipynb$/i.test(path)

type Target = { org: string; repo: string; operatorId?: string; anonymous?: boolean }

export function ExternalRepositoryView({ organization, repository, operatorId, kind, anonymous }: {
  organization: string
  repository: string
  operatorId?: string
  anonymous?: boolean
  kind: Exclude<LibraryRepoBackendKind, 'DATABASE'>
}) {
  const { t } = useI18n()
  const target = useMemo(() => ({ org: organization, repo: repository, operatorId, anonymous }), [organization, repository, operatorId, anonymous])
  if (kind === 'CLOUDFLARE_ARTIFACTS') {
    return (
      <main className="@container/repository flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {anonymous ? (
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 text-sm">
            <FolderGit2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate text-muted-foreground">{organization}</span>
            <span className="text-subtle-foreground">/</span>
            <h1 className="truncate font-semibold">{repository}</h1>
          </header>
        ) : (
          <RepositoryHeader organization={organization} repository={repository} active="overview" externalRepository>
            <span className="hidden text-xs text-muted-foreground @min-[48rem]/repository:inline">{t('repoBackend.CLOUDFLARE_ARTIFACTS')}</span>
          </RepositoryHeader>
        )}
        <GitRepository key={JSON.stringify([organization, repository, operatorId, anonymous])} target={target} />
      </main>
    )
  }
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {!anonymous ? (
        <RepositoryHeader organization={organization} repository={repository} active="overview" externalRepository />
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-8">
          <header className="border-b border-border pb-4">
            <div className="min-w-0">
              {anonymous ? <p className="text-sm text-muted-foreground">{organization}</p> : null}
              <h1 className="break-words text-2xl font-semibold">{repository}</h1>
              <p className="mt-1 text-sm text-muted-foreground">{t(`repoBackend.${kind}`)}</p>
            </div>
          </header>
          <DatasetRepository target={target} />
        </div>
      </div>
    </main>
  )
}

interface MarkdownDraft {
  path: string
  markdown: string
  head: string | null
  create: boolean
}

type GitFile = MarkdownDraft | (RepositoryNotebookFile & { path: string })

function GitRepository({ target }: { target: Target }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { href, state } = useRouterState({ select: state => state.location })
  const address = readDocumentHash(href)
  const historyKey = state.__TSR_key ?? href
  const reader = useRef<HTMLDivElement>(null)
  const activeCell = useRef<HTMLElement | null>(null)
  const positions = useRef(new Map<string, number>())
  const [ranges, setRanges] = useState(() => new Map<string, NotebookRange>())
  const [listing, setListing] = useState<RepositoryMarkdownTree | null>(null)
  const [selected, setSelected] = useState<GitFile | null>(null)
  const fileRequest = useRef<AbortController | null>(null)
  const [draft, setDraft] = useState<MarkdownDraft | null>(null)
  const [editingNotebook, setEditingNotebook] = useState(false)
  const editing = !!draft || editingNotebook
  const [loading, setLoading] = useState(true)
  const [openingPath, setOpeningPath] = useState<string>()
  const opening = !!openingPath
  const [pane, setPane] = useState<'both' | 'files' | 'content'>('both')
  const [saving, setSaving] = useState(false)
  const saveInFlight = useRef(false)
  useBlocker({ disabled: !saving, shouldBlockFn: () => saveInFlight.current })
  const [failure, setFailure] = useState<unknown>(null)
  const [saved, setSaved] = useState(false)
  const [refresh, setRefresh] = useState(0)
  // Keep public readers Markdown-only even if an older proxy returns a
  // signed-in listing. The API independently checks every file request.
  const paths = useMemo(() => {
    if (!listing) return []
    const markdown = listing.paths.filter((path) => /\.md$/i.test(path))
    if (target.anonymous || !listing.notebooks?.length) return markdown
    return [...markdown, ...listing.notebooks.filter(isNotebook)]
  }, [listing, target.anonymous])
  const listed = useMemo(() => new Set(paths), [paths])

  useEffect(() => () => fileRequest.current?.abort(), [])

  useEffect(() => {
    const request = new AbortController()
    void listRepositoryMarkdown(target, request.signal)
      .then((tree) => {
        if (request.signal.aborted) return
        setListing(tree)
        setLoading(false)
      })
      .catch((error: unknown) => {
        if (request.signal.aborted) return
        setListing(null)
        setSelected(null)
        setFailure(error)
        setLoading(false)
      })
    return () => request.abort()
  }, [target, refresh])

  // Resolve clicks, Back/Forward and pasted links through the same listing.
  // Dirty editors block the route change before this effect runs.
  const followLocation = useEffectEvent(() => {
    const path = address?.path
    setDraft(null)
    setEditingNotebook(false)
    setPane(current => current === 'files' ? 'both' : current)
    if (!path || !listed.has(path)) {
      fileRequest.current?.abort()
      setOpeningPath(undefined)
      setSelected(null)
      setSaved(false)
      setFailure(path ? 'missing' : null)
    } else if (selected?.path !== path) {
      void open(path)
    }
  })
  const ready = !!listing && !loading
  useLayoutEffect(() => {
    if (ready) followLocation()
  }, [ready, href])

  async function open(path: string) {
    const notebook = isNotebook(path)
    if (!listed.has(path) || (notebook && target.anonymous)) return
    fileRequest.current?.abort()
    const request = new AbortController()
    fileRequest.current = request
    setOpeningPath(path)
    setFailure(null)
    setSelected(null)
    setSaved(false)
    try {
      const file: GitFile = notebook
        ? { ...await readRepositoryNotebook(target, path, request.signal), path }
        : { ...await readRepositoryMarkdown(target, path, request.signal), path, create: false }
      if (!request.signal.aborted) setSelected(file)
    } catch (error) {
      if (request.signal.aborted) return
      if (error instanceof RecordApiError && (error.status === 401 || error.status === 403)) setListing(null)
      setFailure(notebook && error instanceof RecordApiError && error.status === 400 ? 'invalidNotebook' : error)
    } finally {
      if (!request.signal.aborted) setOpeningPath(undefined)
    }
  }

  function reload() {
    setFailure(null)
    setSaved(false)
    setLoading(true)
    setRefresh(value => value + 1)
    setSelected(null)
    setListing(null)
  }

  async function commitNotebook(change: RepositoryNotebookCommit) {
    try {
      const file = await saveRepositoryNotebook(target, change)
      setSelected({ ...file, path: change.path })
      setListing((current) => current && { ...current, head: file.head })
      setSaved(true)
    } catch (error) {
      if (!(error instanceof RecordApiError) || (error.status !== 401 && error.status !== 403)) throw error
      // The session or repository access may have changed during editing.
      setSelected(null)
      setListing(null)
      setFailure(error)
    }
    setEditingNotebook(false)
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || saveInFlight.current) return
    saveInFlight.current = true
    setSaving(true)
    setFailure(null)
    const path = draft.create ? draft.path.trim() : draft.path
    try {
      const file = await saveRepositoryMarkdown(target, {
        path,
        markdown: draft.markdown,
        expected_head: draft.head,
        create: draft.create,
      })
      setSelected({ ...file, path, create: false })
      setDraft(null)
      setSaved(true)
      setLoading(true)
    } catch (error) {
      setFailure(error)
      return
    } finally {
      saveInFlight.current = false
      setSaving(false)
    }
    // Keep the listing pending until the new address is current. Otherwise
    // a fast refresh can select the old file and drop the just-saved one.
    if (draft.create) {
      await navigate({ to: '.', search: true, hash: documentHash({ path }), resetScroll: false })
    }
    setRefresh(value => value + 1)
  }

  const current = draft?.create ? undefined : openingPath ?? selected?.path
  const hasDocument = !!(current || draft)
  const showing = hasDocument && pane !== 'files'
  const path = current ?? t('repoBackend.newFile')
  const divider = path.lastIndexOf('/') + 1
  const notebook = selected && 'notebook' in selected ? selected : null
  const draftDirty = draft && (draft.create ? !!(draft.path || draft.markdown)
    : selected && 'markdown' in selected && selected.markdown !== draft.markdown)
  const cellId = address?.path === path ? address.cellId : undefined
  // The shell stays mounted while the file loads. Restore only after the
  // new content has rendered, keeping offsets local to this repo session.
  const positionReader = useCallback((cell: HTMLElement | null, restore = true) => {
    const viewport = reader.current
    if (!viewport) return
    activeCell.current = cell
    const previous = restore ? positions.current.get(historyKey) : undefined
    cell?.focus({ preventScroll: true })
    if (cell && previous === undefined) cell.scrollIntoView?.({ block: 'start' })
    else viewport.scrollTop = previous ?? 0
  }, [historyKey])
  useLayoutEffect(() => {
    if (selected && 'markdown' in selected && selected.path === address?.path && !editing) positionReader(null)
  }, [selected, address?.path, editing, positionReader])
  const renderLink = useCallback((url: string, children: ReactNode, className: string) => {
    const next = resolveDocumentLink(path, url, listed)
    if (next === undefined) return
    if (!next) return <span title={t('repoBackend.missing')}>{children}</span>
    return (
      <Link to="." search hash={documentHash(next)} resetScroll={false} hashScrollIntoView={false}
        activeOptions={{ includeHash: true }} title={next.path} className={className}
        onClick={event => {
          // Repeating an anchor doesn't change the URL. Keep modifier clicks native.
          if (editing || next.path !== path || next.cellId !== cellId || event.button !== 0
            || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          positionReader(activeCell.current, false)
        }}>
        {children}
      </Link>
    )
  }, [path, listed, t, editing, cellId, positionReader])
  const canEdit = !target.anonymous && !!selected && (!notebook || notebook.can_edit === true)
  const error = failure != null && (
    <p role="alert" className="px-4 py-2 text-sm text-destructive">
      {failure === 'invalidNotebook' ? t('repoBackend.invalidNotebook') : backendError(failure, t, editing)}
    </p>
  )

  return (
    <section className="@container/git flex min-h-0 min-w-0 flex-1">
      <aside className={`@container/files min-h-0 min-w-0 flex-col ${!showing ? 'flex flex-1'
        : pane === 'content' ? 'hidden' : 'hidden w-[clamp(13rem,26cqw,18rem)] shrink-0 border-r border-border @min-[40rem]/git:flex'}`}>
        {!hasDocument && error}
        <RepositoryFileTree paths={paths} selected={current} loading={loading} opening={opening}
          editing={editing} anonymous={target.anonymous} onReload={reload}
          onOpen={(path) => {
            setPane('both')
            if (path === address?.path && !address.cellId) void open(path)
            else void navigate({ to: '.', search: true, hash: documentHash({ path }), resetScroll: false })
          }}
          onCreate={listing ? () => {
            setPane('both')
            setSaved(false)
            setFailure(null)
            setDraft({ path: '', markdown: '', head: listing.head, create: true })
          } : undefined} />
        {listing && paths.length === 0 && !loading && (
          <p className="p-3 text-sm text-muted-foreground">{t(target.anonymous ? 'repoBackend.noFiles' : 'repoBackend.noDocuments')}</p>
        )}
      </aside>
      {hasDocument && (
        <div className={`@container/document min-h-0 min-w-0 flex-1 flex-col ${showing ? 'flex' : 'hidden'}`}>
          <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-2 pointer-coarse:h-12">
            <Button type="button" size="icon" variant="ghost" className="hidden shrink-0 @min-[40rem]/git:inline-flex pointer-coarse:size-11"
              title={t(pane === 'content' ? 'repoBackend.showFiles' : 'repoBackend.hideFiles')}
              aria-label={t(pane === 'content' ? 'repoBackend.showFiles' : 'repoBackend.hideFiles')}
              aria-expanded={pane !== 'content'} onClick={() => setPane(pane === 'content' ? 'both' : 'content')}>
              {pane === 'content' ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
            </Button>
            {!editing && <Button type="button" size="icon" variant="ghost" className="shrink-0 @min-[40rem]/git:hidden pointer-coarse:size-11"
              aria-label={t('repoBackend.showFiles')} onClick={() => setPane('files')}>
              <ArrowLeft aria-hidden="true" />
            </Button>}
            <h1 dir="ltr" title={path} aria-label={path} className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
              {isNotebook(path) ? <NotebookText className="size-4 shrink-0 text-primary" aria-hidden="true" />
                : <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
              {divider > 0 && <span className="hidden max-w-[35%] shrink truncate text-muted-foreground @min-[28rem]/document:block">
                {path.slice(0, divider - 1)}
              </span>}
              {divider > 0 && <ChevronRight className="hidden size-3.5 shrink-0 text-subtle-foreground @min-[28rem]/document:block" aria-hidden="true" />}
              <span className="truncate font-medium">{path.slice(divider)}</span>
            </h1>
            {notebook?.notebook.language && (
              <span dir="auto" className="hidden max-w-24 truncate text-xs text-muted-foreground @min-[34rem]/document:block">
                {notebook.notebook.language}
              </span>
            )}
            {!editing && canEdit && (
              <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 text-foreground pointer-coarse:h-11"
                onClick={() => {
                  setSaved(false)
                  setFailure(null)
                  if (selected && 'notebook' in selected) setEditingNotebook(true)
                  else if (selected) setDraft(selected)
                }}>
                <Pencil aria-hidden="true" />{t('common.edit')}
              </Button>
            )}
            {!editing && notebook && !canEdit && <span className="shrink-0 px-1 text-xs text-muted-foreground">{t('public.readOnly')}</span>}
          </header>
          {error}
          {saved && (
            <p role="status" className="px-4 pt-2 text-xs text-muted-foreground">
              {notebook ? t('repoBackend.committed', { sha: notebook.head.slice(0, 8) }) : t('repoBackend.saved')}
            </p>
          )}
          <div key={path} ref={reader} className="min-h-0 flex-1 overflow-auto overscroll-contain"
            onScroll={event => {
              if (showing && !editing && selected && selected.path === address?.path) {
                positions.current.set(historyKey, event.currentTarget.scrollTop)
              }
            }}>
            <div className="mx-auto min-w-0 max-w-[58rem] px-4 pt-4 pb-8 [overflow-wrap:anywhere] [&_h1:first-child]:mt-0 [&_h2:first-child]:mt-0 @min-[36rem]/document:px-6 @min-[50rem]/document:px-8">
              {opening ? <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
              {draft ? (
                <form className="space-y-4" onSubmit={(event) => void save(event)}>
                  {!saving && draftDirty && <UnsavedChangesGuard blockSamePath />}
                  {draft.create && (
                    <div className="space-y-1.5">
                      <Label htmlFor="repo-markdown-path">{t('repoBackend.path')}</Label>
                      <Input id="repo-markdown-path" value={draft.path} placeholder="docs/guide.md"
                        onChange={(event) => setDraft({ ...draft, path: event.target.value })} disabled={saving} required />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label htmlFor="repo-markdown-content">{t('repoBackend.markdown')}</Label>
                    <textarea id="repo-markdown-content" value={draft.markdown}
                      onChange={(event) => setDraft({ ...draft, markdown: event.target.value })}
                      spellCheck={false} disabled={saving}
                      className="min-h-72 w-full resize-y rounded-md border border-border bg-background p-3 font-mono text-sm" />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button type="button" onClick={() => { setDraft(null); setFailure(null) }} disabled={saving}>{t('common.cancel')}</Button>
                    <Button type="submit" variant="primary" disabled={saving || !draft.path.trim()}>{t(saving ? 'common.saving' : 'common.save')}</Button>
                  </div>
                </form>
              ) : (
                <MarkdownLinkContext value={renderLink}>
                  {notebook && !target.anonymous && listed.has(notebook.path) && !loading && (
                    <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
                      {editingNotebook && notebook.can_edit === true ? (
                        <RepositoryNotebookEditor key={notebook.head} file={notebook} onCommit={commitNotebook}
                          onCancel={(refresh) => { setEditingNotebook(false); if (refresh) reload() }} />
                      ) : (
                        <NotebookPreview notebook={notebook.notebook} cellId={cellId} range={ranges.get(historyKey)}
                          onRangeChange={range => setRanges(current => new Map(current).set(historyKey, range))}
                          onReady={address?.path === path ? positionReader : undefined} />
                      )}
                    </Suspense>
                  )}
                  {selected && 'markdown' in selected && <MarkdownRenderer content={selected.markdown} allowDetails />}
                </MarkdownLinkContext>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

function DatasetRepository({ target }: { target: Target }) {
  const { t, formatCount } = useI18n()
  const [dataset, setDataset] = useState<RepositoryDataset | null>(null)
  const [preview, setPreview] = useState<RepositoryDatasetPreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [previewing, setPreviewing] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const request = new AbortController()
    void describeRepositoryDataset(target, request.signal)
      .then((data) => { if (!request.signal.aborted) setDataset(data) })
      .catch((error: unknown) => { if (!request.signal.aborted) setFailure(error) })
      .finally(() => { if (!request.signal.aborted) setLoading(false) })
    return () => request.abort()
  }, [target, refresh])

  async function showPreview() {
    setPreviewing(true)
    setFailure(null)
    try {
      setPreview(await previewRepositoryDataset(target))
    } catch (error) {
      setFailure(error)
    } finally {
      setPreviewing(false)
    }
  }

  return (
    <section className="min-w-0 space-y-4">
      {failure != null ? (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-sm text-destructive">{backendError(failure, t, false)}</p>
          {!dataset ? <Button type="button" size="sm" onClick={() => {
            setFailure(null)
            setLoading(true)
            setRefresh((current) => current + 1)
          }}>{t('repoBackend.reload')}</Button> : null}
        </div>
      ) : null}
      {loading ? <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      {dataset ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 space-y-2">
              <h2 className="text-lg font-semibold">{dataset.dataset.name}</h2>
              {dataset.dataset.description ? <p className="text-sm">{dataset.dataset.description}</p> : null}
              <dl className="space-y-1 text-sm text-muted-foreground">
                <div className="flex flex-wrap gap-x-2"><dt>{t('repoBackend.dataset')}</dt><dd className="break-all font-mono">{dataset.dataset.id}</dd></div>
                <div className="flex flex-wrap gap-x-2"><dt>{t('repoBackend.version')}</dt><dd className="break-all font-mono">{dataset.version}</dd></div>
                {dataset.row_count != null ? (
                  <div className="flex gap-2"><dt>{t('repoBackend.rowCount')}</dt><dd>{formatCount(dataset.row_count)}</dd></div>
                ) : null}
              </dl>
            </div>
            {dataset.sql_dialect ? (
              <Button type="button" onClick={() => void showPreview()} disabled={previewing}>
                {t(previewing ? 'common.loading' : 'repoBackend.previewRows')}
              </Button>
            ) : null}
          </div>
          <div className="overflow-x-auto rounded-lg border border-border">
            {preview ? (
              <table className="w-full text-left text-sm">
                <thead><tr>{preview.schema.columns.map((column) => <th key={column.name} scope="col" className="bg-surface px-3 py-2">{column.name}</th>)}</tr></thead>
                <tbody>{preview.rows.map((row, index) => (
                  <tr key={index} className="border-t border-border">
                    {row.map((value, cell) => <td key={cell} className="max-w-md break-words px-3 py-2 align-top">
                      {value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value)}
                    </td>)}
                  </tr>
                ))}</tbody>
              </table>
            ) : (
              <table className="w-full text-left text-sm">
                <thead><tr>
                  <th scope="col" className="bg-surface px-3 py-2">{t('repoBackend.column')}</th>
                  <th scope="col" className="bg-surface px-3 py-2">{t('repoBackend.type')}</th>
                </tr></thead>
                <tbody>{dataset.schema.columns.map((column) => (
                  <tr key={column.name} className="border-t border-border">
                    <td className="px-3 py-2 font-medium">{column.name}</td>
                    <td className="px-3 py-2 font-mono">{column.type}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
          {preview?.truncated ? <p className="text-sm text-muted-foreground">{t('repoBackend.previewLimit')}</p> : null}
          {preview?.rows.length === 0 ? <p className="text-sm text-muted-foreground">{t('repoBackend.noRows')}</p> : null}
        </>
      ) : null}
    </section>
  )
}

function backendError(error: unknown, t: ReturnType<typeof useI18n>['t'], editing: boolean) {
  if (error === 'missing') return t('repoBackend.missing')
  if (error instanceof RecordApiError) {
    if (error.status === 401 || error.status === 403) return t('repoBackend.denied')
    if (error.status === 404) return t('repoBackend.missing')
    if (error.status === 409 && editing) return t('repoBackend.conflict')
    if (error.status === 400) return t('repoBackend.invalidFile')
  }
  return t('repoBackend.unavailable')
}
