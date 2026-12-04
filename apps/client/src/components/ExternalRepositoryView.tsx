import { Link } from '@tanstack/react-router'
import { Badge, Button } from '@tachyon-sdk/native-ui'
import { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../i18n'
import {
  describeRepositoryDataset,
  previewRepositoryDataset,
  type LibraryRepoBackendKind,
  type LibraryRepoTarget,
  type RepositoryDataset,
  type RepositoryDatasetPreview,
} from '../lib/recordsApi'
import { GitRepositoryView, type GitFileNavigation } from './GitRepositoryView'
import { RepositoryDataHeader } from './RepositoryDataHeader'
import { repositoryBackendError } from './repositoryBackendError'

export function ExternalRepositoryView({
  organization, repository, operatorId, kind, anonymous, workspace = false, ...fileNavigation
}: GitFileNavigation & {
  organization: string
  repository: string
  operatorId?: string
  anonymous?: boolean
  workspace?: boolean
  kind: Exclude<LibraryRepoBackendKind, 'DATABASE'>
}) {
  const { t } = useI18n()
  const target = useMemo(() => ({ org: organization, repo: repository, operatorId, anonymous }), [organization, repository, operatorId, anonymous])
  if (kind === 'CLOUDFLARE_ARTIFACTS') return <GitRepositoryView target={target} {...fileNavigation} />

  if (workspace) {
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <RepositoryDataHeader title={repository} organization={organization} repository={repository} backendKind={kind} />
        <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
          <DatasetRepository target={target} openRows />
        </div>
      </main>
    )
  }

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
          {!anonymous ? (
            <nav className="flex gap-4 text-sm text-muted-foreground">
              <Link to="/$organization/$repository/api" params={{ organization, repository }} className="hover:underline">
                {t('apiKeys.title')}
              </Link>
              <Link to="/$organization/$repository/settings" params={{ organization, repository }} className="hover:underline">
                {t('common.settings')}
              </Link>
            </nav>
          ) : null}
        </header>
        <DatasetRepository target={target} />
      </div>
    </main>
  )
}

function DatasetRepository({ target, openRows = false }: { target: LibraryRepoTarget; openRows?: boolean }) {
  const { t, formatCount } = useI18n()
  const [dataset, setDataset] = useState<RepositoryDataset | null>(null)
  const [previewResponse, setPreviewResponse] = useState<
    { request: number; preview: RepositoryDatasetPreview } | { request: number; error: unknown }
  >()
  const [loading, setLoading] = useState(true)
  const [showRows, setShowRows] = useState(openRows)
  const [previewRequest, setPreviewRequest] = useState(0)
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

  const canPreview = Boolean(dataset?.sql_dialect)
  const response = previewResponse?.request === previewRequest ? previewResponse : undefined
  const previewFailure = response && 'error' in response ? response.error : null
  const previewing = showRows && canPreview && !response
  useEffect(() => {
    if (!previewing) return
    const request = new AbortController()
    void previewRepositoryDataset(target, request.signal)
      .then((preview) => {
        if (!request.signal.aborted) setPreviewResponse({ request: previewRequest, preview })
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setPreviewResponse({ request: previewRequest, error })
      })
    return () => request.abort()
  }, [previewing, previewRequest, target])

  function showPreview() {
    if (showRows) setPreviewRequest((current) => current + 1)
    else setShowRows(true)
  }

  const visiblePreview = showRows && response && 'preview' in response ? response.preview : null
  return (
    <section className="min-w-0 space-y-4">
      {failure != null ? (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-sm text-destructive">{repositoryBackendError(failure, t)}</p>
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
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold">{dataset.dataset.name}</h2>
                {openRows && <Badge variant="neutral">{t('public.readOnly')}</Badge>}
              </div>
              {dataset.dataset.description ? <p className="text-sm">{dataset.dataset.description}</p> : null}
              <dl className="space-y-1 text-sm text-muted-foreground">
                <div className="flex flex-wrap gap-x-2"><dt>{t('repoBackend.dataset')}</dt><dd className="break-all font-mono">{dataset.dataset.id}</dd></div>
                <div className="flex flex-wrap gap-x-2"><dt>{t('repoBackend.version')}</dt><dd className="break-all font-mono">{dataset.version}</dd></div>
                {dataset.row_count != null ? (
                  <div className="flex gap-2"><dt>{t('repoBackend.rowCount')}</dt><dd>{formatCount(dataset.row_count)}</dd></div>
                ) : null}
              </dl>
            </div>
            {canPreview && (showRows && !previewFailure ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => setShowRows(false)}>
                {t('viewSettings.properties')}
              </Button>
            ) : (
              <Button type="button" size="sm" onClick={showPreview}>
                {t('repoBackend.previewRows')}
              </Button>
            ))}
          </div>
          {previewFailure != null && <p role="alert" className="text-sm text-destructive">{repositoryBackendError(previewFailure, t)}</p>}
          {showRows && previewing && <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p>}
          <div className="overflow-x-auto rounded-lg border border-border">
            {visiblePreview ? (
              <table className="w-full text-left text-sm">
                <thead><tr>{visiblePreview.schema.columns.map((column) => <th key={column.name} scope="col" className="bg-surface px-3 py-2">{column.name}</th>)}</tr></thead>
                <tbody>{visiblePreview.rows.map((row, index) => (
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
          {visiblePreview?.truncated ? <p className="text-sm text-muted-foreground">{t('repoBackend.previewLimit')}</p> : null}
          {visiblePreview?.rows.length === 0 ? <p className="text-sm text-muted-foreground">{t('repoBackend.noRows')}</p> : null}
        </>
      ) : null}
    </section>
  )
}
