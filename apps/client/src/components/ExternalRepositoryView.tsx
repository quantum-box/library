import { Link } from '@tanstack/react-router'
import { Button, Input, Label } from '@tachyon-sdk/native-ui'
import { FileText, NotebookText, Pencil } from 'lucide-react'
import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { collator, useI18n } from '../i18n'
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
import { MarkdownRenderer } from './chat/MarkdownRenderer'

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
  return (
    <main className="min-h-0 min-w-0 flex-1 overflow-auto bg-background">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-8">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="min-w-0">
            {anonymous ? <p className="text-sm text-muted-foreground">{organization}</p> : (
              <Link to="/organizations/$organization" params={{ organization }} className="text-sm text-muted-foreground hover:underline">
                {organization}
              </Link>
            )}
            <h1 className="break-words text-2xl font-semibold">{repository}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t(`repoBackend.${kind}`)}</p>
          </div>
          {!anonymous ? <Link to="/$organization/$repository/settings" params={{ organization, repository }} className="text-sm text-muted-foreground hover:underline">
            {t('common.settings')}
          </Link> : null}
        </header>
        {kind === 'CLOUDFLARE_ARTIFACTS'
          ? <GitRepository key={JSON.stringify([organization, repository, operatorId, anonymous])} target={target} />
          : <DatasetRepository target={target} />}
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
  const { t, locale } = useI18n()
  const [listing, setListing] = useState<RepositoryMarkdownTree | null>(null)
  const [selected, setSelected] = useState<GitFile | null>(null)
  const fileRequest = useRef<AbortController | null>(null)
  const [draft, setDraft] = useState<MarkdownDraft | null>(null)
  const [editingNotebook, setEditingNotebook] = useState(false)
  const editing = !!draft || editingNotebook
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [saved, setSaved] = useState(false)
  const [refresh, setRefresh] = useState<{ path?: string }>({})
  // Keep public readers Markdown-only even if an older proxy returns a
  // signed-in listing. The API independently checks every file request.
  const paths = useMemo(() => {
    if (!listing) return []
    const markdown = listing.paths.filter((path) => /\.md$/i.test(path))
    if (target.anonymous || !listing.notebooks?.length) return markdown
    return [...markdown, ...listing.notebooks.filter(isNotebook)].sort(collator(locale).compare)
  }, [listing, target.anonymous, locale])

  useEffect(() => () => fileRequest.current?.abort(), [])

  const reopen = useEffectEvent((tree: RepositoryMarkdownTree, path: string) => {
    if (isNotebook(path) ? tree.notebooks?.includes(path) : tree.paths.includes(path)) void open(path, tree)
  })

  useEffect(() => {
    const request = new AbortController()
    void listRepositoryMarkdown(target, request.signal)
      .then((tree) => {
        if (request.signal.aborted) return
        setListing(tree)
        if (refresh.path) reopen(tree, refresh.path)
      })
      .catch((error: unknown) => {
        if (request.signal.aborted) return
        setListing(null)
        setSelected(null)
        setFailure(error)
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false)
      })
    return () => request.abort()
  }, [target, refresh])

  async function open(path: string, tree = listing) {
    const notebook = isNotebook(path)
    if (notebook && (target.anonymous || !tree?.notebooks?.includes(path))) return
    fileRequest.current?.abort()
    const request = new AbortController()
    fileRequest.current = request
    setOpening(true)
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
      if (!request.signal.aborted) setOpening(false)
    }
  }

  function reload() {
    setFailure(null)
    setSaved(false)
    setLoading(true)
    setRefresh({ path: selected?.path })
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
    if (!draft || saving) return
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
      setRefresh({})
    } catch (error) {
      setFailure(error)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="grid min-w-0 gap-5 md:grid-cols-[14rem_minmax(0,1fr)]">
      <div className="min-w-0 rounded-lg border border-border">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3">
          <h2 className="font-medium">{t(target.anonymous ? 'repoBackend.files' : 'repoBackend.documents')}</h2>
          <Button type="button" size="sm" onClick={reload} disabled={loading || opening || editing}>
            {t('repoBackend.reload')}
          </Button>
        </div>
        <div className="p-2">
          {!target.anonymous ? <Button type="button" size="sm" className="w-full" disabled={!listing || loading || opening || editing} onClick={() => {
            setSaved(false)
            setFailure(null)
            setDraft({ path: '', markdown: '', head: listing?.head ?? null, create: true })
          }}>
            {t('repoBackend.newFile')}
          </Button> : null}
          {loading ? <p role="status" className="p-2 text-sm text-muted-foreground">{t('common.loading')}</p> : null}
          {listing && paths.length === 0 && !loading ? <p className="p-2 text-sm text-muted-foreground">{t(target.anonymous ? 'repoBackend.noFiles' : 'repoBackend.noDocuments')}</p> : null}
          <ul className="mt-1 max-h-80 space-y-1 overflow-auto md:max-h-[60vh]">
            {paths.map((path) => (
              <li key={path}>
                <Button type="button" variant="ghost" disabled={opening || loading || editing}
                  aria-current={selected?.path === path ? 'true' : undefined}
                  className="h-auto w-full justify-start whitespace-normal break-all px-2 py-1.5 text-left aria-current:bg-muted"
                  onClick={() => void open(path)}>
                  {isNotebook(path) ? <NotebookText className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    : <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  <span className="min-w-0">{path}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="min-w-0 rounded-lg border border-border p-4 sm:p-6">
        {failure != null ? <p role="alert" className="mb-4 text-sm text-destructive">{failure === 'invalidNotebook' ? t('repoBackend.invalidNotebook') : backendError(failure, t, editing)}</p> : null}
        {saved && (
          <p role="status" className="mb-3 text-sm text-muted-foreground">
            {selected && 'notebook' in selected
              ? t('repoBackend.committed', { sha: selected.head.slice(0, 8) }) : t('repoBackend.saved')}
          </p>
        )}
        {opening ? <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
        {draft ? (
          <form className="space-y-4" onSubmit={(event) => void save(event)}>
            {draft.create ? (
              <div className="space-y-1.5">
                <Label htmlFor="repo-markdown-path">{t('repoBackend.path')}</Label>
                <Input id="repo-markdown-path" value={draft.path} placeholder="docs/guide.md"
                  onChange={(event) => setDraft({ ...draft, path: event.target.value })} disabled={saving} required />
              </div>
            ) : <h2 className="break-words font-mono text-sm font-medium">{draft.path}</h2>}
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
        ) : selected && 'notebook' in selected ? (
          !target.anonymous && paths.includes(selected.path) && !loading && (
            <>
              <h2 className="mb-3 break-all font-mono text-sm font-medium">{selected.path}</h2>
              <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
                {editingNotebook && selected.can_edit === true ? (
                  <RepositoryNotebookEditor key={selected.head} file={selected} onCommit={commitNotebook}
                    onCancel={(refresh) => { setEditingNotebook(false); if (refresh) reload() }} />
                ) : (
                  <NotebookPreview key={selected.path} notebook={selected.notebook} action={selected.can_edit === true ? (
                    <Button type="button" size="sm" onClick={() => { setEditingNotebook(true); setSaved(false) }}>
                      <Pencil aria-hidden="true" />{t('common.edit')}
                    </Button>
                  ) : undefined} />
                )}
              </Suspense>
            </>
          )
        ) : selected && !opening ? (
          <>
            <div className="mb-4 flex justify-between gap-2">
              <h2 className="break-all font-mono text-sm font-medium">{selected.path}</h2>
              {!target.anonymous ? <Button type="button" size="sm" onClick={() => { setDraft(selected); setSaved(false); setFailure(null) }}>
                {t('common.edit')}
              </Button> : null}
            </div>
            <MarkdownRenderer content={selected.markdown} />
          </>
        ) : null}
      </div>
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
  if (error instanceof RecordApiError) {
    if (error.status === 401 || error.status === 403) return t('repoBackend.denied')
    if (error.status === 404) return t('repoBackend.missing')
    if (error.status === 409 && editing) return t('repoBackend.conflict')
    if (error.status === 400) return t('repoBackend.invalidFile')
  }
  return t('repoBackend.unavailable')
}
