import { Link, useNavigate } from '@tanstack/react-router'
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@tachyon-sdk/native-ui'
import { AlertCircle, ArrowRight, ChevronLeft, FolderGit2, LayoutTemplate, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useWorkspaceDatabases } from '../contexts/DatabasesContext'
import { useI18n } from '../i18n'
import { RecordApiError } from '../lib/recordsApi'
import { propertyTypeLabel } from '../lib/repositoryPropertyTypes'
import {
  bodyPreview,
  fetchRepoTemplate,
  relationTarget,
  repoTemplateCategoryKey,
  repoTemplateErrorMessage,
  templateFormula,
  templateOptions,
  unpublishRepoTemplate,
  type RepoTemplate,
  type RepoTemplateRepo,
} from '../lib/repoTemplatesApi'
import { organizationSlug } from '../lib/ui/organizationLocation'
import { PublishTemplateDialog } from './PublishTemplateDialog'
import { UseTemplateDialog } from './UseTemplateDialog'

function RepositoryContents({ repo, repos }: { repo: RepoTemplateRepo; repos: RepoTemplateRepo[] }) {
  const { t } = useI18n()
  const headingId = `template-repo-${repo.id}`
  return (
    <section aria-labelledby={headingId} className="overflow-hidden rounded-lg border border-border bg-background">
      <div className="border-b border-border bg-surface/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <FolderGit2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <h3 id={headingId} className="truncate text-sm font-semibold">{repo.name}</h3>
          <span className="truncate font-mono text-2xs text-muted-foreground">{repo.slug}</span>
        </div>
        {repo.description ? (
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{repo.description}</p>
        ) : null}
      </div>
      <table className="w-full table-fixed text-left text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="w-1/2 px-4 py-2 font-medium sm:w-1/3">{t('repoTemplates.columns')}</th>
            <th scope="col" className="py-2 pr-4 font-medium">{t('repoTemplates.columnType')}</th>
          </tr>
        </thead>
        <tbody>
          {repo.properties.map((property) => {
            const target = relationTarget(property, repos)
            const options = templateOptions(property)
            const formula = templateFormula(property, repo.properties)
            return (
              <tr key={property.id} className="border-t border-border align-top">
                <td className="break-words px-4 py-2">{property.displayName}</td>
                <td className="py-2 pr-4">
                  <span className="text-xs text-muted-foreground">{propertyTypeLabel(property.type)}</span>
                  {target ? (
                    <span className="text-xs">
                      <ArrowRight className="mx-1.5 inline size-3 text-muted-foreground" aria-hidden="true" />
                      {target.name}
                    </span>
                  ) : null}
                  {formula ? <span className="mt-0.5 block break-words font-mono text-xs">{formula}</span> : null}
                  {options.length > 0 ? (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {options.map((option) => <Badge key={option.id}>{option.name}</Badge>)}
                    </span>
                  ) : null}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {repo.views?.length ? (
        <div className="border-t border-border px-4 py-3">
          <h4 className="text-xs font-medium text-muted-foreground">{t('repoTemplates.views')}</h4>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {repo.views.map((view, index) => (
              <li key={index} className="rounded-md border border-border px-2 py-1 text-xs">
                {view.name} <span className="text-muted-foreground">{t(`viewTabs.${view.type}`)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {repo.richTextTemplates?.length ? (
        <div className="border-t border-border px-4 py-3">
          <h4 className="text-xs font-medium text-muted-foreground">{t('repoTemplates.bodies')}</h4>
          {repo.richTextTemplates.map((body, index) => (
            <details key={index} className="mt-1.5 text-xs">
              <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">{body.name}</summary>
              <p className="mt-1 whitespace-pre-wrap break-words border-l-2 border-border pl-3 leading-5 text-muted-foreground">
                {bodyPreview(body.richText)}
              </p>
            </details>
          ))}
        </div>
      ) : null}
    </section>
  )
}

function UnpublishDialog({ onConfirm, onClose }: {
  onConfirm: () => Promise<string | null>
  onClose: () => void
}) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const confirm = async () => {
    setBusy(true)
    setError(null)
    setError(await onConfirm())
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={(open) => {
      if (!open && !busy) onClose()
    }}>
      <DialogContent className="w-[calc(100%-1.5rem)] max-w-sm" aria-busy={busy}>
        <DialogHeader>
          <DialogTitle>{t('repoTemplates.unpublishTitle')}</DialogTitle>
          <DialogDescription>{t('repoTemplates.unpublishHint')}</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <DialogFooter>
          <DialogClose asChild><Button disabled={busy}>{t('common.cancel')}</Button></DialogClose>
          <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
            {t('repoTemplates.unpublish')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function TemplateDetailPage({ templateId }: { templateId: string }) {
  const { t, formatDate } = useI18n()
  const navigate = useNavigate()
  const {
    databases,
    organizations,
    selectedOrganizationId,
    setSelectedOrganizationId,
    refreshRepositories,
  } = useWorkspaceDatabases()
  const [template, setTemplate] = useState<RepoTemplate | null>(null)
  const [failure, setFailure] = useState<'missing' | 'failed' | null>(null)
  const [dialog, setDialog] = useState<'use' | 'update' | 'unpublish' | null>(null)

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const loaded = await fetchRepoTemplate(templateId, signal)
      if (signal?.aborted) return
      setFailure(null)
      setTemplate(loaded)
    } catch (error) {
      if (signal?.aborted) return
      setFailure(error instanceof RecordApiError && error.status === 404 ? 'missing' : 'failed')
    }
  }, [templateId])

  useEffect(() => {
    const controller = new AbortController()
    queueMicrotask(() => void load(controller.signal))
    return () => controller.abort()
  }, [load])

  if (failure === 'missing' || !template) {
    return (
      <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-surface p-6 text-foreground">
        {failure ? (
          <div role="alert" className="w-full max-w-md rounded-xl border border-border bg-background px-6 py-8 text-center">
            <AlertCircle className="mx-auto size-5 text-muted-foreground" aria-hidden="true" />
            <h1 className="mt-3 text-base font-semibold">
              {t(failure === 'missing' ? 'repoTemplates.notFound' : 'repoTemplates.loadFailed')}
            </h1>
            {failure === 'missing' ? (
              <p className="mt-1 text-sm leading-6 text-muted-foreground">{t('repoTemplates.notFoundHint')}</p>
            ) : null}
            <div className="mt-4 flex justify-center gap-2">
              {failure === 'failed' ? (
                <Button size="sm" onClick={() => { setFailure(null); void load() }}>{t('common.tryAgain')}</Button>
              ) : null}
              <Button size="sm" variant="ghost" asChild><Link to="/t">{t('repoTemplates.backToList')}</Link></Button>
            </div>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
            {t('common.loading')}
          </p>
        )}
      </main>
    )
  }

  const { repos } = template.manifest
  const publisherOrganization = template.publisher && organizations.find((organization) =>
    organizationSlug(organization, databases).toLowerCase() === template.publisher?.username.toLowerCase(),
  )
  const relations = repos.flatMap((repo) => repo.properties.flatMap((property) => {
    const target = relationTarget(property, repos)
    return target && target.id !== repo.id
      ? [{ id: property.id, from: `${repo.name}.${property.displayName}`, to: target.name }]
      : []
  }))

  const unpublish = async () => {
    if (!publisherOrganization || !template.publisher) return null
    try {
      await unpublishRepoTemplate(
        { username: template.publisher.username, operatorId: publisherOrganization.id },
        template,
      )
    } catch (error) {
      return error instanceof RecordApiError && error.status === 409
        ? t('repoTemplates.publishConflict')
        : repoTemplateErrorMessage(error, template.publisher.name)
    }
    void navigate({ to: '/t', search: {} })
    return null
  }

  return (
    <main
      data-testid="repo-template-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-3 md:px-4">
        <Link to="/t" search={{}} className="flex items-center gap-1 rounded-md text-sm text-muted-foreground no-underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          <ChevronLeft className="size-4" aria-hidden="true" />
          {t('repoTemplates.title')}
        </Link>
        {publisherOrganization ? (
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <Button size="sm" onClick={() => setDialog('update')}>
              <Pencil aria-hidden="true" />
              {t('repoTemplates.update')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog('unpublish')}>
              <Trash2 aria-hidden="true" />
              {t('repoTemplates.unpublish')}
            </Button>
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-4 py-6 md:px-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-start">
            <div className="min-w-0 flex-1">
              <h1 className="break-words text-xl font-semibold tracking-tight">{template.title}</h1>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                {template.publisher ? (
                  <Link to="/t" search={{ org: template.publisher.username }} className="text-foreground underline underline-offset-2">
                    {t('repoTemplates.by', { name: template.publisher.name })}
                  </Link>
                ) : <Badge variant="accent">{t('repoTemplates.official')}</Badge>}
                <span>{t(repoTemplateCategoryKey(template.category))}</span>
                <span>{t('repoTemplates.updated', { date: formatDate(template.updatedAt, { dateStyle: 'medium' }) ?? '' })}</span>
              </div>
              {template.description ? (
                <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6">{template.description}</p>
              ) : null}
            </div>
            <Button variant="primary" className="shrink-0" onClick={() => setDialog('use')}>
              <LayoutTemplate aria-hidden="true" />
              {t('repoTemplates.use')}
            </Button>
          </div>

          <h2 className="mt-8 text-base font-semibold">{t('repoTemplates.contents')}</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('repoTemplates.startsEmpty')}</p>
          {relations.length > 0 ? (
            <div className="mt-4 rounded-lg border border-border px-4 py-3">
              <h3 className="text-xs font-medium text-muted-foreground">{t('repoTemplates.relations')}</h3>
              <ul className="mt-2 grid gap-1.5 text-sm sm:grid-cols-2">
                {relations.map((relation) => (
                  <li key={relation.id} className="min-w-0 break-words">{relation.from} → {relation.to}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="mt-4 space-y-4">
            {repos.map((repo) => <RepositoryContents key={repo.id} repo={repo} repos={repos} />)}
          </div>
        </div>
      </div>

      {dialog === 'use' ? (
        <UseTemplateDialog
          template={template}
          organizations={organizations}
          databases={databases}
          defaultOrganizationId={selectedOrganizationId}
          refreshRepositories={refreshRepositories}
          onReload={() => load()}
          onClose={() => setDialog(null)}
          onInstalled={(organization, { org, repo }) => {
            setDialog(null)
            setSelectedOrganizationId(organization.id)
            void navigate({ to: '/$organization/$repository', params: { organization: org, repository: repo } })
          }}
        />
      ) : null}
      {dialog === 'update' && publisherOrganization ? (
        <PublishTemplateDialog
          organization={publisherOrganization}
          databases={databases}
          template={template}
          onClose={() => setDialog(null)}
          onPublished={() => {
            setDialog(null)
            void load()
          }}
        />
      ) : null}
      {dialog === 'unpublish' ? (
        <UnpublishDialog onConfirm={unpublish} onClose={() => setDialog(null)} />
      ) : null}
    </main>
  )
}
