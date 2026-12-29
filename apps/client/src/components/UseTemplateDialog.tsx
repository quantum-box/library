import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@tachyon-sdk/native-ui'
import { type FormEvent, useEffect, useMemo, useState } from 'react'
import type { WorkspaceDatabase, WorkspaceOrganization } from '../contexts/DatabasesContext'
import { useI18n } from '../i18n'
import { RecordApiError } from '../lib/recordsApi'
import { isLibraryIdentifier } from '../lib/repositorySlug'
import {
  installRepoTemplate,
  isTemplateGone,
  repoTemplateErrorMessage,
  takenSlugs,
  type RepoTemplate,
} from '../lib/repoTemplatesApi'
import { isImeKey } from '../lib/ui/imeKey'
import { organizationSlug } from '../lib/ui/organizationLocation'
import { useOrganizationName } from '../lib/ui/useOrganizationName'

/** An install goes on after its connection drops, and a large one takes some seconds. */
const CHECK_INTERVAL_MS = 3000
const MAX_CHECKS = 10

interface Attempt { organizationId: string; slugs: string[] }

interface UseTemplateDialogProps {
  template: RepoTemplate
  organizations: WorkspaceOrganization[]
  databases: WorkspaceDatabase[]
  defaultOrganizationId?: string | null
  refreshRepositories: () => Promise<void>
  /** Fetches the template again after the server says this copy is out of date. */
  onReload: () => void | Promise<void>
  onClose: () => void
  onInstalled: (organization: WorkspaceOrganization, repository: { org: string; repo: string }) => void
}

export function UseTemplateDialog({
  template,
  organizations,
  databases,
  defaultOrganizationId,
  refreshRepositories,
  onReload,
  onClose,
  onInstalled,
}: UseTemplateDialogProps) {
  const { t } = useI18n()
  const nameOf = useOrganizationName()
  const [chosenOrganizationId, setChosenOrganizationId] = useState<string | null>(null)
  // Only what was typed is kept, so a reloaded template brings its own names.
  const [edits, setEdits] = useState<Record<string, { name?: string; slug?: string }>>({})
  const [isPublic, setIsPublic] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outdated, setOutdated] = useState(false)
  /** Slugs a 409 named, which the loaded repository list may not know about. */
  const [refused, setRefused] = useState<Attempt | null>(null)
  const [gone, setGone] = useState(false)
  /**
   * Installs whose answer never arrived. Each may still go through, so a retry
   * or an edit must not forget them.
   */
  const [unanswered, setUnanswered] = useState<Attempt[]>([])
  const [checks, setChecks] = useState(0)
  const [checking, setChecking] = useState(false)

  const organization = organizations.find((candidate) => candidate.id === chosenOrganizationId)
    ?? organizations.find((candidate) => candidate.id === defaultOrganizationId)
    ?? organizations[0]
  const username = organization ? organizationSlug(organization, databases) : ''

  const existing = useMemo(() => new Set(
    databases
      .filter((database) => database.operatorId === organization?.id)
      .map((database) => database.repoUsername?.toLowerCase()),
  ), [databases, organization?.id])

  const rows = template.manifest.repos.map((repo) => ({
    id: repo.id,
    original: repo.name,
    name: edits[repo.id]?.name ?? repo.name,
    slug: edits[repo.id]?.slug ?? repo.slug,
  }))
  const slugError = (slug: string) => {
    if (!isLibraryIdentifier(slug)) return t('repoTemplates.slugInvalid')
    if (rows.filter((row) => row.slug.toLowerCase() === slug.toLowerCase()).length > 1) {
      return t('repoTemplates.slugDuplicate')
    }
    const refusedHere = refused?.organizationId === organization?.id && refused?.slugs.includes(slug)
    return existing.has(slug.toLowerCase()) || refusedHere ? t('repoTemplates.slugTaken') : null
  }
  const valid = rows.every((row) => row.name.trim() && !slugError(row.slug))

  // The install is all or nothing, so finding every slug means it was done.
  const unansweredHere = unanswered.filter((attempt) => attempt.organizationId === organization?.id)
  const createdAnyway = busy ? undefined : unansweredHere.find((attempt) =>
    attempt.slugs.every((slug) => existing.has(slug.toLowerCase())))

  const waiting = unansweredHere.length > 0 && !createdAnyway && !busy
  useEffect(() => {
    if (!waiting || checks >= MAX_CHECKS) return
    const timer = window.setTimeout(() => {
      void refreshRepositories().finally(() => setChecks((current) => current + 1))
    }, CHECK_INTERVAL_MS)
    return () => window.clearTimeout(timer)
  }, [waiting, checks, refreshRepositories])

  const checkAgain = async () => {
    setChecking(true)
    await refreshRepositories()
    setChecks(0)
    setChecking(false)
  }

  const edit = (id: string, change: { name?: string; slug?: string }) => {
    setEdits((current) => ({ ...current, [id]: { ...current[id], ...change } }))
    setError(null)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || !organization || !valid || outdated || gone) return
    const slugs = rows.map((row) => row.slug)
    setBusy(true)
    setError(null)
    try {
      const installed = await installRepoTemplate(
        { username, operatorId: organization.id },
        {
          templateId: template.id,
          revision: template.revision,
          repos: rows.map(({ id, name, slug }) => ({ id, name: name.trim(), slug })),
          isPublic,
        },
      )
      await refreshRepositories()
      const first = installed.find((repo) => repo.templateRepoId === rows[0]?.id) ?? installed[0]
      onInstalled(organization, { org: username, repo: first.username })
    } catch (installError) {
      const status = installError instanceof RecordApiError ? installError.status : null
      if (installError instanceof RecordApiError && status === 409) {
        const taken = takenSlugs(installError.message, slugs)
        if (taken.length > 0) {
          setRefused({ organizationId: organization.id, slugs: taken })
          await refreshRepositories()
        } else {
          setOutdated(true)
        }
      } else if (status === 0 || (status !== null && status >= 500)) {
        // Refresh first: the message below depends on what the list now holds.
        await refreshRepositories()
        setUnanswered((current) => [...current, { organizationId: organization.id, slugs }])
        setChecks(0)
      } else if (isTemplateGone(installError)) {
        setGone(true)
      } else {
        setError(repoTemplateErrorMessage(installError, organization.label))
      }
    } finally {
      setBusy(false)
    }
  }

  const reload = async () => {
    setBusy(true)
    await onReload()
    setOutdated(false)
    setBusy(false)
  }

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open && !busy) onClose()
    }}>
      <DialogContent
        className="max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-xl"
        aria-busy={busy}
        // Escape also cancels an IME conversion, which must not close the dialog.
        onEscapeKeyDown={(event) => {
          if (isImeKey(event)) event.preventDefault()
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-8">{t('repoTemplates.useTitle', { title: template.title })}</DialogTitle>
          <DialogDescription>{t('repoTemplates.useDescription')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="template-organization">{t('createRepo.organizationLabel')}</Label>
            <Select
              value={organization?.id ?? ''}
              onValueChange={(value) => {
                setChosenOrganizationId(value)
                setError(null)
              }}
              disabled={busy}
            >
              <SelectTrigger id="template-organization" className="w-full">
                <SelectValue placeholder={t('createRepo.organizationPlaceholder')} />
              </SelectTrigger>
              <SelectContent>
                {organizations.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>{nameOf(candidate)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <fieldset className="space-y-2" disabled={busy}>
            <legend className="mb-1.5 text-sm font-medium">{t('sidebar.repositories.heading')}</legend>
            <div aria-hidden="true" className="hidden grid-cols-2 gap-2 px-2.5 text-xs text-muted-foreground sm:grid">
              <span>{t('createRepo.nameLabel')}</span>
              <span>{t('createRepo.slugLabel')}</span>
            </div>
            {rows.map((row) => {
              // Once the repositories exist, their slugs are taken by this very install.
              const problem = busy || createdAnyway ? null : slugError(row.slug)
              const errorId = `template-slug-error-${row.id}`
              return (
                <div key={row.id} className="rounded-md border border-border p-2.5">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      aria-label={t('repoTemplates.nameFor', { name: row.original })}
                      value={row.name}
                      onChange={(event) => edit(row.id, { name: event.target.value })}
                      aria-invalid={!row.name.trim() || undefined}
                    />
                    <Input
                      className="font-mono"
                      aria-label={t('repoTemplates.slugFor', { name: row.original })}
                      value={row.slug}
                      onChange={(event) => edit(row.id, { slug: event.target.value.trim() })}
                      aria-invalid={Boolean(problem) || undefined}
                      aria-describedby={problem ? errorId : undefined}
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </div>
                  {problem ? (
                    <p id={errorId} className="mt-1.5 text-xs text-destructive">{problem}</p>
                  ) : null}
                </div>
              )
            })}
          </fieldset>

          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <Label htmlFor="template-public">{t('repoTemplates.makePublic')}</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t(isPublic ? 'createRepo.publicHint' : 'createRepo.privateHint')}
              </p>
            </div>
            <Switch id="template-public" checked={isPublic} onCheckedChange={setIsPublic} disabled={busy} />
          </div>

          {organizations.length === 0 ? (
            <p role="alert" className="text-xs text-destructive">{t('createRepo.noOrganization')}</p>
          ) : createdAnyway ? (
            <p role="status" className="text-sm">{t('repoTemplates.createdAnyway')}</p>
          ) : gone ? (
            <div role="alert" className="text-sm">
              <p>{t('repoTemplates.notFound')}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{t('repoTemplates.notFoundHint')}</p>
            </div>
          ) : outdated ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              <p>{t('repoTemplates.outdated')}</p>
              <Button type="button" size="sm" disabled={busy} onClick={() => void reload()}>
                {t('repoTemplates.loadLatest')}
              </Button>
            </div>
          ) : error ? (
            <p role="alert" className="text-xs text-destructive">{error}</p>
          ) : null}
          {waiting ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
              <p>{t('repoTemplates.installUnclear')}</p>
              <Button type="button" size="sm" disabled={checking} onClick={() => void checkAgain()}>
                {t('repoTemplates.checkAgain')}
              </Button>
            </div>
          ) : null}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" disabled={busy}>{t('common.cancel')}</Button>
            </DialogClose>
            {createdAnyway && organization ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => onInstalled(organization, { org: username, repo: createdAnyway.slugs[0] })}
              >
                {t('sidebar.repositories.open')}
              </Button>
            ) : (
              <Button type="submit" variant="primary" disabled={busy || !organization || !valid || outdated || gone}>
                {busy ? t('common.creating') : t('repoTemplates.install')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
