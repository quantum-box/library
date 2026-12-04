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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@tachyon-sdk/native-ui'
import { Link } from '@tanstack/react-router'
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  createApiKey,
  fetchApiKeys,
  isApiKeyPermissionError,
  revokeApiKey,
  type ApiKeyRole,
  type ApiKeySummary,
  type ApiKeyTarget,
  type CreatedApiKey,
} from '../lib/apiKeysApi'
import { RepositoryTabs } from './RepositoryTabs'
import {
  ApiCard,
  DocumentationCard,
  EndpointsCard,
  QuickStartCard,
} from './ApiUsageSection'
import { useI18n, t as translate, type I18nContextValue, type MessageKey } from '../i18n'
import { fetchLibraryRepositoryProfile, type LibraryRepoBackendKind } from '../lib/recordsApi'

interface ApiKeysViewProps {
  organization: string
  repository: string
  operatorId?: string
  backendKind?: LibraryRepoBackendKind
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return translate('apiKeys.loadFailed')
}

/**
 * `createdAt` arrives as a GraphQL DateTime string. A value the browser
 * cannot parse is shown as-is rather than as "Invalid Date".
 */
function formatCreatedAt(createdAt: string, formatDate: I18nContextValue['formatDate']): string {
  return formatDate(createdAt, { dateStyle: 'medium', timeStyle: 'short' }) ?? createdAt
}

/** The select needs a value for "no role"; the API takes `null`. */
const NO_ROLE = 'none'
type RoleChoice = ApiKeyRole | typeof NO_ROLE
const ROLE_CHOICES: RoleChoice[] = [NO_ROLE, 'READER', 'WRITER', 'OWNER']

const ROLE_LABEL: Record<RoleChoice, MessageKey> = {
  none: 'apiKeys.roleNone',
  READER: 'apiKeys.roleReader',
  WRITER: 'apiKeys.roleWriter',
  OWNER: 'apiKeys.roleOwner',
}

const ROLE_DESCRIPTION: Record<RoleChoice, MessageKey> = {
  none: 'apiKeys.roleNoneDescription',
  READER: 'apiKeys.roleReaderDescription',
  WRITER: 'apiKeys.roleWriterDescription',
  OWNER: 'apiKeys.roleOwnerDescription',
}

export function ApiKeysView({ organization, repository, operatorId, backendKind }: ApiKeysViewProps) {
  const { t, tPlural, formatDate } = useI18n()
  const target = useMemo<ApiKeyTarget>(
    () => ({ orgUsername: organization, operatorId }),
    [organization, operatorId],
  )

  const [apiKeys, setApiKeys] = useState<ApiKeySummary[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [resolvedBackend, setResolvedBackend] = useState<LibraryRepoBackendKind>()
  const [backendFailed, setBackendFailed] = useState(false)
  const kind = backendKind ?? resolvedBackend
  const [notice, setNotice] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createRole, setCreateRole] = useState<RoleChoice>(NO_ROLE)
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [issued, setIssued] = useState<CreatedApiKey | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)

  const [revokeTarget, setRevokeTarget] = useState<ApiKeySummary | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const [revokeError, setRevokeError] = useState<string | null>(null)

  // Loads overlap: switching organizations, or creating a key while the
  // first load is still in flight. Whichever request started last is the
  // one whose answer is current, however the responses happen to arrive.
  const loadGeneration = useRef(0)

  const loadApiKeys = useCallback(async () => {
    const generation = ++loadGeneration.current
    setLoading(true)
    setLoadError(null)
    try {
      const keys = await fetchApiKeys(target)
      if (generation !== loadGeneration.current) return
      setApiKeys(keys)
    } catch (error) {
      if (generation !== loadGeneration.current) return
      setLoadError(error)
    } finally {
      if (generation === loadGeneration.current) setLoading(false)
    }
  }, [target])

  useEffect(() => {
    void loadApiKeys()
  }, [loadApiKeys])

  useEffect(() => {
    if (backendKind) return
    let active = true
    void fetchLibraryRepositoryProfile({ org: organization, repo: repository, operatorId })
      .then((profile) => { if (active) setResolvedBackend(profile.backendKind ?? 'DATABASE') })
      .catch(() => { if (active) setBackendFailed(true) })
    return () => { active = false }
  }, [backendKind, organization, repository, operatorId])

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    const name = createName.trim()
    if (!name) {
      setCreateError(t('apiKeys.nameRequired'))
      return
    }
    setCreateBusy(true)
    setCreateError(null)
    setNotice(null)
    try {
      const created = await createApiKey(
        target,
        name,
        createRole === NO_ROLE ? null : createRole,
      )
      // The value is readable only in this response, so a second dialog
      // holds it until the reader dismisses it.
      setIssued(created)
      setCreateOpen(false)
      setCreateName('')
      setCreateRole(NO_ROLE)
      await loadApiKeys()
    } catch (error) {
      setCreateError(errorMessage(error))
    } finally {
      setCreateBusy(false)
    }
  }

  const handleRevoke = async () => {
    if (!revokeTarget) return
    setRevokeBusy(true)
    setRevokeError(null)
    setNotice(null)
    try {
      await revokeApiKey(target, revokeTarget.id)
      setRevokeTarget(null)
      setNotice(t('apiKeys.revoked', { name: revokeTarget.name }))
      await loadApiKeys()
    } catch (error) {
      setRevokeError(errorMessage(error))
    } finally {
      setRevokeBusy(false)
    }
  }

  const handleCopy = async () => {
    if (!issued) return
    try {
      await navigator.clipboard.writeText(issued.value)
      setCopyError(null)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Silently failing here loses the key: it is shown once and the
      // reader would close the dialog believing they had it.
      setCopyError(t('apiKeys.copyFailed'))
    }
  }

  return (
    <main
      data-testid="repository-api-keys-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
        <Button variant="ghost" size="icon" className="size-7" asChild>
          <Link
            to="/$organization/$repository"
            params={{ organization, repository }}
            aria-label={`Back to ${organization}/${repository}`}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </Link>
        </Button>
        <KeyRound className="size-4 shrink-0 text-primary" aria-hidden="true" />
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
            {repository}
          </Link>
          <span className="text-subtle-foreground">/</span>
          <span className="truncate text-muted-foreground">{t('apiKeys.breadcrumb')}</span>
        </div>
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          onClick={() => void loadApiKeys()}
          disabled={loading}
          aria-label={t('apiKeys.refresh')}
        >
          <RefreshCw
            className={loading ? 'animate-spin motion-reduce:animate-none' : ''}
            aria-hidden="true"
          />
          <span className="hidden sm:inline">{t('common.refresh')}</span>
        </Button>
      </header>

      <RepositoryTabs organization={organization} repository={repository} active="api" externalRepository={kind !== 'DATABASE'} />

      <div className="min-h-0 flex-1 overflow-y-auto bg-surface/50">
        <div className="mx-auto w-full max-w-5xl px-4 py-5 md:px-6 md:py-6">
          <div className="mb-5 flex flex-col gap-2 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-semibold tracking-tight">{t('apiKeys.title')}</h1>
                {apiKeys !== null ? (
                  <Badge variant="neutral">
                    {tPlural('apiKeys.keyCount', apiKeys.length)}
                  </Badge>
                ) : null}
              </div>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                {t('apiKeys.subtitle')}
              </p>
            </div>
            <span className="font-mono text-2xs text-subtle-foreground">
              {t('apiKeys.scopeNote', { organization })}
            </span>
          </div>

          {notice ? (
            <div
              role="status"
              className="mb-4 flex items-center gap-2 rounded-md border border-success/30 bg-success/10 px-3 py-2 text-xs text-foreground"
            >
              <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
              {notice}
            </div>
          ) : null}

          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <div className="flex flex-col gap-5">
              <ApiCard
                id="api-keys"
                icon={<KeyRound className="size-4" aria-hidden="true" />}
                title={t('apiKeys.cardTitle')}
                subtitle={t('apiKeys.cardSubtitle', { organization })}
                action={
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus aria-hidden="true" />
                    {t('common.create')}
                  </Button>
                }
              >
                {loading && apiKeys === null ? (
                  <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                    {t('apiKeys.loading')}
                  </p>
                ) : loadError != null ? (
                  <div role="alert" className="flex items-start gap-2 px-4 py-4 text-sm">
                    {isApiKeyPermissionError(loadError) ? (
                      <ShieldAlert
                        className="mt-0.5 size-4 shrink-0 text-warning"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertCircle
                        className="mt-0.5 size-4 shrink-0 text-destructive"
                        aria-hidden="true"
                      />
                    )}
                    <div className="flex min-w-0 flex-col gap-2">
                      <span>{errorMessage(loadError)}</span>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="self-start"
                        onClick={() => void loadApiKeys()}
                        disabled={loading}
                      >
                        {t('common.tryAgain')}
                      </Button>
                    </div>
                  </div>
                ) : apiKeys !== null && apiKeys.length === 0 ? (
                  <div className="px-4 py-8 text-center">
                    <p className="text-sm text-muted-foreground">{t('apiKeys.empty')}</p>
                    <Button
                      className="mt-3"
                      size="sm"
                      variant="secondary"
                      onClick={() => setCreateOpen(true)}
                    >
                      {t('apiKeys.createFirst')}
                    </Button>
                  </div>
                ) : (
                  <ol className="divide-y divide-border" data-testid="api-key-list">
                    {(apiKeys ?? []).map((apiKey, index) => (
                      <li
                        key={apiKey.id}
                        className="group grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 hover:bg-surface"
                      >
                        <span
                          className="font-mono text-2xs tabular-nums text-subtle-foreground"
                          aria-label={t('apiKeys.keyIndex', { index: index + 1 })}
                        >
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <div className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {apiKey.name}
                          </span>
                          <div className="mt-0.5 flex min-w-0 items-center gap-2 text-2xs text-muted-foreground">
                            <span className="truncate font-mono text-subtle-foreground">
                              {apiKey.id}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0">
                              {formatCreatedAt(apiKey.createdAt, formatDate)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0">
                              {t(ROLE_LABEL[apiKey.role ?? NO_ROLE])}
                            </span>
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={t('apiKeys.revokeNamed', { name: apiKey.name })}
                          title={t('apiKeys.revokeTitle')}
                          onClick={() => {
                            setRevokeError(null)
                            setRevokeTarget(apiKey)
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ol>
                )}
              </ApiCard>

              {kind && <EndpointsCard organization={organization} repository={repository} backendKind={kind} />}
            </div>

            <div className="flex flex-col gap-5">
              {kind ? <QuickStartCard
                organization={organization}
                repository={repository}
                operatorId={operatorId}
                backendKind={kind}
              /> : <p role={backendFailed ? 'alert' : 'status'} className="text-sm text-muted-foreground">
                {t(backendFailed ? 'repoBackend.unavailable' : 'common.loading')}
              </p>}
              <DocumentationCard />
            </div>
          </div>
        </div>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <form onSubmit={handleCreate}>
            <DialogHeader>
              <DialogTitle>{t('apiKeys.createTitle')}</DialogTitle>
              <DialogDescription>{t('apiKeys.createDescription')}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2 py-3">
              <Label htmlFor="api-key-name">{t('apiKeys.nameLabel')}</Label>
              <Input
                id="api-key-name"
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
                placeholder="ci-pipeline"
                autoFocus
              />
              <Label htmlFor="api-key-role" className="mt-2">
                {t('apiKeys.roleLabel')}
              </Label>
              <Select
                value={createRole}
                onValueChange={(value) => setCreateRole(value as RoleChoice)}
                disabled={createBusy}
              >
                <SelectTrigger id="api-key-role" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLE_CHOICES.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {t(ROLE_LABEL[choice])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-2xs text-muted-foreground">
                {t(ROLE_DESCRIPTION[createRole])}
              </p>
              {createError ? <p className="text-sm text-destructive">{createError}</p> : null}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {t('common.cancel')}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={createBusy}>
                {createBusy ? t('common.creating') : t('common.create')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={issued !== null}
        onOpenChange={(open) => {
          if (!open) {
            setIssued(null)
            setCopyError(null)
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('apiKeys.copyTitle')}</DialogTitle>
            <DialogDescription>{t('apiKeys.copyDescription')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 py-3">
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 select-all break-all rounded-md border border-border bg-surface px-3 py-2 font-mono text-2xs">
                {issued?.value}
              </code>
              <Button size="sm" variant="secondary" onClick={() => void handleCopy()}>
                {copied ? <CheckCircle2 aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied ? t('common.copied') : t('common.copy')}
              </Button>
            </div>
            {copyError ? (
              <p role="alert" className="text-2xs text-destructive">
                {copyError}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              onClick={() => {
                setIssued(null)
                setCopyError(null)
              }}
            >
              {t('common.done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={revokeTarget !== null}
        onOpenChange={(open) => !open && setRevokeTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('apiKeys.revokeDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('apiKeys.revokeDialogPrefix')}{' '}
              <span className="font-medium text-foreground">{revokeTarget?.name}</span>{' '}
              {t('apiKeys.revokeDialogSuffix')}
            </DialogDescription>
          </DialogHeader>
          {revokeError ? <p className="py-2 text-sm text-destructive">{revokeError}</p> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t('common.cancel')}
              </Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => void handleRevoke()}
              disabled={revokeBusy}
            >
              {revokeBusy ? t('apiKeys.revoking') : t('apiKeys.revoke')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  )
}
