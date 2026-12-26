import { Link } from '@tanstack/react-router'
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
  Input,
  Label,
} from '@tachyon-sdk/native-ui'
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  FolderCog,
  Lock,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import {
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  fetchRepositorySettings,
  isRepositoryPermissionError,
  updateRepositorySettings,
  type RepositorySettingsData,
  type RepositorySettingsTarget,
} from '../lib/repositorySettingsApi'
import { propertyTypeLabel } from '../lib/repositoryPropertyTypes'
import { ExternalSyncSection } from './ExternalSyncSection'
import { RepositoryAccessSection } from './RepositoryAccessSection'
import { RepositoryPropertiesSection } from './RepositoryPropertiesSection'
import { RichTextTemplatesSection } from './RichTextTemplatesSection'
import { RepositoryTabs } from './RepositoryTabs'
import { PublicDocsActions } from './public/PublicDocsActions'
import { useI18n, t as translate } from '../i18n'

interface RepositorySettingsViewProps {
  organization: string
  repository: string
  operatorId?: string
  externalRepository?: boolean
  onDeleteRepository: () => Promise<void>
}

function DeleteRepositoryDialog({
  open,
  repositoryPath,
  externalRepository,
  confirmation,
  busy,
  error,
  onConfirmationChange,
  onClose,
  onConfirm,
}: {
  open: boolean
  repositoryPath: string
  externalRepository: boolean
  confirmation: string
  busy: boolean
  error: string | null
  onConfirmationChange: (value: string) => void
  onClose: () => void
  onConfirm: () => void
}) {
  const { t } = useI18n()
  const confirmed = confirmation === repositoryPath

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (!nextOpen && !busy) onClose()
    }}>
      <DialogContent className="max-w-md" aria-busy={busy}>
        <DialogHeader>
          <DialogTitle>{t('repoSettings.deleteRepositoryTitle')}</DialogTitle>
          <DialogDescription>
            {t(externalRepository ? 'repoBackend.removeFromLibrary' : 'repoSettings.deleteRepositoryDescription', { path: repositoryPath })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="delete-repository-confirmation">
            {t('repoSettings.deleteRepositoryConfirmationLabel', { path: repositoryPath })}
          </Label>
          <Input
            id="delete-repository-confirmation"
            value={confirmation}
            onChange={(event) => onConfirmationChange(event.target.value)}
            placeholder={repositoryPath}
            autoComplete="off"
            disabled={busy}
          />
          <p className="text-2xs text-muted-foreground">
            {t('repoSettings.deleteRepositoryConfirmationHint')}
          </p>
        </div>
        {error ? (
          <div
            role="alert"
            data-testid="delete-repository-error"
            className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </div>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" disabled={busy}>{t('common.cancel')}</Button>
          </DialogClose>
          <Button
            type="button"
            variant="destructive"
            disabled={!confirmed || busy}
            onClick={onConfirm}
          >
            <Trash2 aria-hidden="true" />
            {busy ? t('common.deleting') : t('repoSettings.deleteRepository')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return translate('repoSettings.updateFailed')
}

/**
 * The failure and loading placeholders sit inside the settings shell, so the
 * repository header and section strip stay on screen while the read is in
 * flight or after it fails.
 */
function RepositorySettingsState({
  permission,
  message,
  retrying,
  onRetry,
}: {
  permission?: boolean
  message: string
  retrying: boolean
  onRetry: () => void
}) {
  const { t } = useI18n()
  const Icon = permission ? ShieldAlert : AlertCircle
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-surface p-6">
      <div className="w-full max-w-md rounded-lg border border-border bg-background px-6 py-8 text-center shadow-soft">
        <span className={`mx-auto flex size-10 items-center justify-center rounded-md ${permission ? 'bg-destructive/10 text-destructive' : 'bg-selected text-primary'}`}>
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-base font-semibold">
          {permission ? t('repoSettings.permissionRequired') : t('repoSettings.unavailable')}
        </h1>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">{message}</p>
        <Button className="mt-4" size="sm" onClick={onRetry} disabled={retrying}>
          <RefreshCw
            className={retrying ? 'animate-spin motion-reduce:animate-none' : ''}
            aria-hidden="true"
          />
          {retrying ? t('repoSettings.retrying') : t('common.tryAgain')}
        </Button>
      </div>
    </div>
  )
}

function LoadingRepositorySettings({ organization, repository }: {
  organization: string
  repository: string
}) {
  const { t } = useI18n()

  return (
    <div
      className="flex min-h-0 flex-1 items-center justify-center bg-surface p-6"
      aria-busy="true"
      data-testid="repository-settings-loading"
    >
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <RefreshCw className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {t('repoSettings.loading', { path: `${organization}/${repository}` })}
      </div>
    </div>
  )
}

export function RepositorySettingsView({
  organization,
  repository,
  operatorId,
  externalRepository = false,
  onDeleteRepository,
}: RepositorySettingsViewProps) {
  const { t, tPlural } = useI18n()
  const target = useMemo<RepositorySettingsTarget>(() => ({
    orgUsername: organization,
    repoUsername: repository,
    ...(operatorId ? { operatorId } : {}),
  }), [operatorId, organization, repository])
  const loadRevision = useRef(0)
  const [settings, setSettings] = useState<RepositorySettingsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isPublic, setIsPublic] = useState(false)
  const [navigationPropertyId, setNavigationPropertyId] = useState('')
  const [metadataBusy, setMetadataBusy] = useState(false)
  const [metadataError, setMetadataError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [writePermissionDenied, setWritePermissionDenied] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const repositoryPath = `${organization}/${repository}`
  const repositoryScopeKey = JSON.stringify([
    target.orgUsername,
    target.repoUsername,
    target.operatorId ?? null,
  ])
  const repositoryScopeKeyRef = useRef(repositoryScopeKey)
  useLayoutEffect(() => {
    repositoryScopeKeyRef.current = repositoryScopeKey
  }, [repositoryScopeKey])
  const markWritePermissionDenied = useCallback(() => {
    if (repositoryScopeKeyRef.current === repositoryScopeKey) {
      setWritePermissionDenied(true)
    }
  }, [repositoryScopeKey])

  const loadSettings = useCallback(async () => {
    const revision = ++loadRevision.current
    setLoading(true)
    setLoadError(null)
    setNotice(null)
    try {
      const next = await fetchRepositorySettings(target)
      if (revision !== loadRevision.current) return
      setSettings(next)
      setName(next.repository.name)
      setDescription(next.repository.description ?? '')
      setIsPublic(next.repository.isPublic)
      setNavigationPropertyId(next.repository.publicDocsNavigationPropertyId ?? '')
      setWritePermissionDenied(false)
    } catch (error) {
      if (revision !== loadRevision.current) return
      setSettings(null)
      setLoadError(error)
    } finally {
      if (revision === loadRevision.current) setLoading(false)
    }
  }, [target])

  useEffect(() => {
    void loadSettings()
    return () => {
      loadRevision.current += 1
    }
  }, [loadSettings])

  const markMutationFailure = (error: unknown): string => {
    if (isRepositoryPermissionError(error)) setWritePermissionDenied(true)
    return errorMessage(error)
  }

  const currentName = settings?.repository.name
  const currentDescription = settings?.repository.description ?? ''
  const nextName = name.trim()
  const nextDescription = description.trim()
  const nameChanged = name !== currentName && nextName !== currentName
  const descriptionChanged = description !== currentDescription && nextDescription !== currentDescription
  const visibilityChanged = settings != null && isPublic !== settings.repository.isPublic
  const navigationProperties = settings?.properties.filter(({ typ }) =>
    typ === 'SELECT' || typ === 'MULTI_SELECT' || typ === 'PARENT',
  ) ?? []
  const navigationPropertyMissing = Boolean(navigationPropertyId) &&
    !navigationProperties.some(({ id }) => id === navigationPropertyId)
  const navigationChanged = !externalRepository && settings != null &&
    navigationPropertyId !== (settings.repository.publicDocsNavigationPropertyId ?? '')
  const metadataDirty = nameChanged || descriptionChanged || visibilityChanged || navigationChanged
  const metadataDisabled = loading || metadataBusy || writePermissionDenied

  const handleMetadataSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!settings || !metadataDirty || metadataDisabled) return
    setMetadataError(null)
    setNotice(null)
    if (nameChanged && !nextName) {
      setMetadataError(t('createRepo.nameRequired'))
      return
    }
    if (descriptionChanged && !nextDescription) {
      setMetadataError(
        t('repoSettings.descriptionRemovalUnsupported'),
      )
      return
    }
    setMetadataBusy(true)
    try {
      const updated = await updateRepositorySettings(target, {
        ...(nameChanged ? { name: nextName } : {}),
        description: descriptionChanged ? nextDescription : settings.repository.description ?? null,
        ...(visibilityChanged ? { isPublic } : {}),
        ...(navigationChanged ? { publicDocsNavigationPropertyId: navigationPropertyId || null } : {}),
      })
      setSettings((current) => current ? { ...current, repository: updated } : current)
      setName(updated.name)
      setDescription(updated.description ?? '')
      setIsPublic(updated.isPublic)
      setNavigationPropertyId(updated.publicDocsNavigationPropertyId ?? '')
      setNotice(t('repoSettings.saved'))
    } catch (error) {
      setMetadataError(markMutationFailure(error))
    } finally {
      setMetadataBusy(false)
    }
  }

  const closeDeleteDialog = () => {
    if (deleteBusy) return
    setDeleteDialogOpen(false)
    setDeleteConfirmation('')
    setDeleteError(null)
  }

  const handleRepositoryDelete = async () => {
    if (deleteBusy || metadataBusy || deleteConfirmation !== repositoryPath) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await onDeleteRepository()
      setDeleteDialogOpen(false)
    } catch (error) {
      // Delete permission is separate from metadata/property permissions, so a
      // failed delete must not make the rest of the settings page read-only.
      setDeleteError(errorMessage(error))
    } finally {
      setDeleteBusy(false)
    }
  }

  return (
    <main
      data-testid="repository-settings-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
        <Button
          data-testid="repository-settings-back"
          variant="ghost"
          size="icon"
          className="size-7"
          asChild
        >
          <Link
            to="/$organization/$repository"
            params={{ organization, repository }}
            aria-label={t('repository.backTo', { path: `${organization}/${repository}` })}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </Link>
        </Button>
        <FolderCog className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          <Link
            to="/organizations/$organization"
            params={{ organization }}
            className="truncate text-muted-foreground no-underline hover:text-foreground"
          >
            {organization}
          </Link>
          <span className="text-subtle-foreground">/</span>
          <Link
            to="/$organization/$repository"
            params={{ organization, repository }}
            className="truncate font-semibold no-underline hover:text-primary"
          >
            {settings?.repository.name || repository}
          </Link>
          <span className="text-subtle-foreground">/</span>
          <span className="truncate text-muted-foreground">{t('common.settings')}</span>
        </div>
        {settings ? (
          <Badge variant={settings.repository.isPublic ? 'success' : 'outline'} className="hidden sm:inline-flex">
            {settings.repository.isPublic ? <Eye aria-hidden="true" /> : <Lock aria-hidden="true" />}
            {settings.repository.isPublic ? t('createRepo.public') : t('createRepo.private')}
          </Badge>
        ) : null}
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          onClick={() => void loadSettings()}
          disabled={loading || metadataBusy}
          aria-label={t('repoSettings.refresh')}
        >
          <RefreshCw className={loading ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />
          <span className="hidden sm:inline">{t('common.refresh')}</span>
        </Button>
      </header>

      <RepositoryTabs organization={organization} repository={repository} active="settings" externalRepository={externalRepository} />

      {/* Only the body waits on the read: the header and the section strip
          stay put so switching tabs never blanks the whole screen. */}
      {loading && !settings ? (
        <LoadingRepositorySettings organization={organization} repository={repository} />
      ) : loadError || !settings ? (
        <RepositorySettingsState
          permission={isRepositoryPermissionError(loadError)}
          message={errorMessage(loadError)}
          retrying={loading}
          onRetry={() => void loadSettings()}
        />
      ) : (
        <div
          data-testid="repository-settings-body"
          className="min-h-0 flex-1 overflow-y-auto bg-surface/50"
        >
          <div className="mx-auto w-full max-w-5xl px-4 py-5 md:px-6 md:py-6">
            <div className="mb-5 flex flex-col gap-2 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-semibold tracking-tight">{t('repoSettings.title')}</h1>
                  {!externalRepository ? <Badge variant="neutral">
                    {tPlural('repoSettings.propertyCount', settings.properties.length)}
                  </Badge> : null}
                </div>
                {!externalRepository ? (
                  <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('repoSettings.subtitle')}</p>
                ) : null}
              </div>
              <span className="font-mono text-2xs text-subtle-foreground">
                {settings.repository.id}
              </span>
            </div>

            {writePermissionDenied ? (
              <div
                role="alert"
                data-testid="repository-settings-permission-error"
                className="mb-4 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-medium">{t('repoSettings.readOnly')}</p>
                  <p className="mt-0.5 text-xs leading-5">{t('repoSettings.readOnlyHint')}</p>
                </div>
              </div>
            ) : null}

            {notice ? (
              <div
                role="status"
                className="mb-4 flex items-center gap-2 rounded-md border border-success/30 bg-success/10 px-3 py-2 text-xs text-foreground"
              >
                <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
                {notice}
              </div>
            ) : null}

            <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.35fr)]">
              <section className="overflow-hidden rounded-lg border border-border bg-background shadow-soft" aria-labelledby="repository-profile-heading">
                <div className="flex items-center gap-2 border-b border-border bg-surface px-4 py-3">
                  <FolderCog className="size-4 text-muted-foreground" aria-hidden="true" />
                  <h2 id="repository-profile-heading" className="text-sm font-semibold">
                    {t('repoSettings.profile')}
                  </h2>
                </div>
                <form onSubmit={(event) => void handleMetadataSave(event)} className="space-y-5 p-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="repository-name">{t('createRepo.nameLabel')}</Label>
                    <Input
                      id="repository-name"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      disabled={metadataDisabled}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="repository-description">{t('createRepo.descriptionLabel')}</Label>
                    <textarea
                      id="repository-description"
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      placeholder={t('createRepo.descriptionPlaceholder')}
                      rows={5}
                      disabled={metadataDisabled}
                      className="w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground placeholder:text-subtle-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 disabled:opacity-50"
                    />
                    <p className="text-2xs text-muted-foreground">
                      {t('repoSettings.descriptionHelp')}
                    </p>
                  </div>

                  <fieldset className="space-y-2">
                    <legend className="text-xs font-medium">{t('createRepo.visibility')}</legend>
                    <div role="radiogroup" aria-label={t('repoSettings.visibilityGroup')} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={!isPublic}
                        disabled={metadataDisabled}
                        onClick={() => setIsPublic(false)}
                        className={`flex items-start gap-2 rounded-md border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 ${!isPublic ? 'border-primary bg-selected' : 'border-border bg-background hover:bg-muted'}`}
                      >
                        <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        <span>
                          <span className="block text-xs font-medium">{t('createRepo.private')}</span>
                          <span className="block text-2xs text-muted-foreground">
                            {t('repoSettings.privateHint')}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={isPublic}
                        disabled={metadataDisabled}
                        onClick={() => setIsPublic(true)}
                        className={`flex items-start gap-2 rounded-md border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 ${isPublic ? 'border-primary bg-selected' : 'border-border bg-background hover:bg-muted'}`}
                      >
                        <Eye className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        <span>
                          <span className="block text-xs font-medium">{t('createRepo.public')}</span>
                          <span className="block text-2xs text-muted-foreground">
                            {t('repoSettings.publicHint')}
                          </span>
                        </span>
                      </button>
                    </div>
                  </fieldset>

                  {!externalRepository && settings.repository.publicDocsNavigationPropertyId !== undefined && (
                    <fieldset className="space-y-2 border-t border-border pt-3">
                      <legend className="pr-2 text-xs font-medium">{t('repoSettings.publicPage')}</legend>
                      <Label htmlFor="public-docs-navigation-property">{t('repoSettings.publicNavigationProperty')}</Label>
                      <select
                        id="public-docs-navigation-property"
                        value={navigationPropertyId}
                        disabled={metadataDisabled}
                        aria-describedby="public-docs-navigation-help"
                        className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                        onChange={(event) => setNavigationPropertyId(event.target.value)}
                      >
                        <option value="">{t('repoSettings.publicNavigationFlat')}</option>
                        {navigationPropertyMissing && (
                          <option value={navigationPropertyId} disabled>{t('repoSettings.publicNavigationUnavailable')}</option>
                        )}
                        {navigationProperties.map((property) => {
                          const name = property.displayName || property.name
                          const type = propertyTypeLabel(property.typ)
                          return (
                            <option key={property.id} value={property.id}>
                              {name === type ? name : `${name} (${type})`}
                            </option>
                          )
                        })}
                      </select>
                      <p id="public-docs-navigation-help" className="text-2xs text-muted-foreground">
                        {t('repoSettings.publicNavigationHelp')}
                      </p>
                      {settings.repository.isPublic && <PublicDocsActions organization={organization} repository={repository} />}
                    </fieldset>
                  )}

                  {metadataError ? (
                    <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {metadataError}
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                    <span className="text-2xs text-muted-foreground">
                      {metadataDirty ? t('viewTabs.unsavedChanges') : t('repoSettings.upToDate')}
                    </span>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={!metadataDirty || metadataDisabled}
                    >
                      {metadataBusy ? t('common.saving') : t('repoSettings.saveChanges')}
                    </Button>
                  </div>
                </form>
              </section>

              {!externalRepository ? <RepositoryPropertiesSection
                target={target}
                properties={settings.properties}
                readOnly={writePermissionDenied}
                onPropertiesChange={(properties) =>
                  setSettings((current) => current ? { ...current, properties } : current)
                }
                onNotice={(message) => {
                  setMetadataError(null)
                  setNotice(message)
                }}
                onPermissionDenied={() => setWritePermissionDenied(true)}
              /> : null}
            </div>

            <RepositoryAccessSection target={target} repositoryId={settings.repository.id} />

            {!externalRepository ? <>
              <ExternalSyncSection
                repositoryId={settings.repository.id}
                operatorId={operatorId}
                readOnly={writePermissionDenied}
              />

              <RichTextTemplatesSection
                key={repositoryScopeKey}
                target={target}
                readOnly={writePermissionDenied}
                onPermissionDenied={markWritePermissionDenied}
              />
            </> : null}

            <section
              className="mt-5 overflow-hidden rounded-lg border border-destructive/40 bg-background shadow-soft"
              aria-labelledby="repository-danger-zone-heading"
            >
              <div className="flex items-center gap-2 border-b border-destructive/30 bg-destructive/5 px-4 py-3">
                <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                <h2 id="repository-danger-zone-heading" className="text-sm font-semibold text-destructive">
                  {t('repoSettings.dangerZone')}
                </h2>
              </div>
              <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-medium">{t('repoSettings.deleteRepository')}</p>
                  <p className="mt-0.5 max-w-2xl text-xs leading-5 text-muted-foreground">
                    {externalRepository ? t('repoBackend.removeFromLibrary', { path: repositoryPath }) : t('repoSettings.deleteRepositorySummary')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="destructive"
                  className="w-full shrink-0 sm:w-auto"
                  disabled={metadataBusy || writePermissionDenied}
                  onClick={() => {
                    setDeleteConfirmation('')
                    setDeleteError(null)
                    setDeleteDialogOpen(true)
                  }}
                >
                  <Trash2 aria-hidden="true" />
                  {t('repoSettings.deleteRepository')}
                </Button>
              </div>
            </section>
          </div>
        </div>
      )}

      <DeleteRepositoryDialog
        open={deleteDialogOpen}
        repositoryPath={repositoryPath}
        externalRepository={externalRepository}
        confirmation={deleteConfirmation}
        busy={deleteBusy || metadataBusy}
        error={deleteError}
        onConfirmationChange={setDeleteConfirmation}
        onClose={closeDeleteDialog}
        onConfirm={() => void handleRepositoryDelete()}
      />
    </main>
  )
}
