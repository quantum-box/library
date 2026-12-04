import { Link } from '@tanstack/react-router'
import { Button } from '@tachyon-sdk/native-ui'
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
import { GitRepositoryView } from './GitRepositoryView'
import { repositoryBackendError } from './repositoryBackendError'

export function ExternalRepositoryView({ organization, repository, operatorId, kind, anonymous }: {
  organization: string
  repository: string
  operatorId?: string
  anonymous?: boolean
  kind: Exclude<LibraryRepoBackendKind, 'DATABASE'>
}) {
  const { t } = useI18n()
  const target = useMemo(() => ({ org: organization, repo: repository, operatorId, anonymous }), [organization, repository, operatorId, anonymous])
  if (kind === 'CLOUDFLARE_ARTIFACTS') return <GitRepositoryView target={target} />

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

function DatasetRepository({ target }: { target: LibraryRepoTarget }) {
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
