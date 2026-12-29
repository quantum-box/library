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
import { AlertCircle, Plus, ShieldAlert, Terminal, Trash2, Workflow } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { useI18n, type MessageKey } from '../i18n'
import { isApiKeyPermissionError, type ApiKeyTarget } from '../lib/apiKeysApi'
import {
  createWorkloadConnection,
  fetchWorkloadConnections,
  isCloudflareWorker,
  removeWorkloadConnection,
  WORKER_IDENTITY_SNIPPET,
  workerCodeSnippet,
  workerManifestSnippet,
  workloadConnectionName,
  workloadSetupSnippet,
  type WorkloadConnection,
  type WorkloadConnectionRole,
  type WorkloadTrust,
} from '../lib/workloadConnectionsApi'
import { ApiCard, Snippet } from './ApiUsageSection'

type Source = 'github' | 'worker' | 'oidc'

const ROLE_LABEL: Record<WorkloadConnectionRole, MessageKey> = {
  READER: 'apiKeys.roleReader',
  WRITER: 'apiKeys.roleWriter',
}

const ROLE_DESCRIPTION: Record<WorkloadConnectionRole, MessageKey> = {
  READER: 'apiKeys.roleReaderDescription',
  WRITER: 'apiKeys.roleWriterDescription',
}

const EMPTY_FORM = {
  source: 'github' as Source,
  repository: '',
  branch: 'main',
  accountId: '',
  workerId: '',
  issuer: '',
  subject: '',
  audience: '',
  role: 'READER' as WorkloadConnectionRole,
}

function trustFrom(form: typeof EMPTY_FORM): WorkloadTrust {
  if (form.source === 'github') {
    const branch = form.branch.trim()
    return { github: { repository: form.repository.trim(), ...(branch ? { branch } : {}) } }
  }
  if (form.source === 'worker') {
    return {
      cloudflareWorker: { accountId: form.accountId.trim(), workerId: form.workerId.trim() },
    }
  }
  const audience = form.audience.trim()
  return {
    oidc: {
      issuer: form.issuer.trim(),
      subject: form.subject.trim(),
      ...(audience ? { audience } : {}),
    },
  }
}

/** Connections that need no API key: CI jobs and servers, by WIF. */
export function WorkloadConnectionsCard({ target }: { target: ApiKeyTarget }) {
  const { t } = useI18n()
  const [connections, setConnections] = useState<WorkloadConnection[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  // Kept while its dialog fades out, so the text does not change on the way.
  const [setup, setSetup] = useState<WorkloadConnection | null>(null)
  const [setupOpen, setSetupOpen] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<WorkloadConnection | null>(null)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const describeError = useCallback(
    (error: unknown, fallback: MessageKey) => {
      if (isApiKeyPermissionError(error)) return t('workload.permissionDenied')
      return error instanceof Error && error.message ? error.message : t(fallback)
    },
    [t],
  )

  // The request that started last is the current one, however they arrive.
  const loadGeneration = useRef(0)
  const load = useCallback(async () => {
    const generation = ++loadGeneration.current
    setLoading(true)
    setLoadError(null)
    try {
      const loaded = await fetchWorkloadConnections(target)
      if (generation === loadGeneration.current) setConnections(loaded)
    } catch (error) {
      if (generation === loadGeneration.current) setLoadError(error)
    } finally {
      if (generation === loadGeneration.current) setLoading(false)
    }
  }, [target])

  useEffect(() => {
    setConnections(null)
    void load()
  }, [load])

  const openSetup = (connection: WorkloadConnection) => {
    setSetup(connection)
    setSetupOpen(true)
  }

  const openCreate = () => {
    setForm(EMPTY_FORM)
    setActionError(null)
    setCreateOpen(true)
  }

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      const created = await createWorkloadConnection(target, form.role, trustFrom(form))
      setCreateOpen(false)
      // Registering is half of it; the workload still has to be told.
      openSetup(created)
      await load()
    } catch (error) {
      setActionError(describeError(error, 'workload.createFailed'))
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async () => {
    if (!removeTarget) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      await removeWorkloadConnection(target, removeTarget.id)
      setRemoveOpen(false)
      setNotice(t('workload.removed', { name: workloadConnectionName(removeTarget) }))
    } catch (error) {
      setActionError(describeError(error, 'workload.removeFailed'))
    } finally {
      setBusy(false)
      // A removal that failed midway may have stopped the connection.
      await load()
    }
  }

  const setupIsWorker = setup !== null && isCloudflareWorker(setup)

  const textField = (
    field: Exclude<keyof typeof EMPTY_FORM, 'source' | 'role'>,
    label: MessageKey,
    options: { placeholder: string; hint?: MessageKey; required?: boolean },
  ) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`workload-${field}`}>{t(label)}</Label>
      <Input
        id={`workload-${field}`}
        value={form[field]}
        onChange={(event) => setForm({ ...form, [field]: event.target.value })}
        placeholder={options.placeholder}
        required={options.required}
        disabled={busy}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        aria-describedby={options.hint ? `workload-${field}-hint` : undefined}
      />
      {options.hint ? (
        <p id={`workload-${field}-hint`} className="text-2xs text-muted-foreground">
          {t(options.hint)}
        </p>
      ) : null}
    </div>
  )

  return (
    <>
      <ApiCard
        id="workload-connections"
        icon={<Workflow className="size-4" aria-hidden="true" />}
        title={t('workload.title')}
        subtitle={t('workload.subtitle')}
        action={
          <Button size="sm" onClick={openCreate} aria-label={t('workload.createTitle')}>
            <Plus aria-hidden="true" />
            {t('common.create')}
          </Button>
        }
      >
        {notice ? (
          <p role="status" className="border-b border-border px-4 py-2 text-xs">
            {notice}
          </p>
        ) : null}
        {loadError != null ? (
          <div role="alert" className="flex items-start gap-2 px-4 py-4 text-sm">
            {isApiKeyPermissionError(loadError) ? (
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            ) : (
              <AlertCircle
                className="mt-0.5 size-4 shrink-0 text-destructive"
                aria-hidden="true"
              />
            )}
            <div className="flex min-w-0 flex-col gap-2">
              <span>{describeError(loadError, 'workload.loadFailed')}</span>
              <Button
                size="sm"
                variant="secondary"
                className="self-start"
                onClick={() => void load()}
                disabled={loading}
              >
                {t('common.tryAgain')}
              </Button>
            </div>
          </div>
        ) : connections === null ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {t('workload.loading')}
          </p>
        ) : connections.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {t('workload.empty')}
          </p>
        ) : (
          <ul className="divide-y divide-border" data-testid="workload-connection-list">
            {connections.map((connection) => {
              const name = workloadConnectionName(connection)
              return (
                <li
                  key={connection.id}
                  className="flex items-center gap-1 px-4 py-3 hover:bg-surface"
                >
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{name}</span>
                    <div className="mt-0.5 flex min-w-0 items-center gap-2 text-2xs text-muted-foreground">
                      <span className="truncate">
                        {connection.githubRepository
                          ? (connection.githubBranch ?? t('workload.anyBranch'))
                          : isCloudflareWorker(connection)
                            ? 'Cloudflare Worker'
                            : connection.issuer}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0">{t(ROLE_LABEL[connection.role])}</span>
                      {connection.enabled ? null : (
                        <Badge variant="neutral">{t('workload.stopped')}</Badge>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t('workload.setupNamed', { name })}
                    title={t('workload.setupTitle')}
                    onClick={() => openSetup(connection)}
                  >
                    <Terminal aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t('workload.removeNamed', { name })}
                    title={t('workload.removeTitle')}
                    onClick={() => {
                      setActionError(null)
                      setRemoveTarget(connection)
                      setRemoveOpen(true)
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </ApiCard>

      <Dialog open={createOpen} onOpenChange={(open) => !busy && setCreateOpen(open)}>
        <DialogContent>
          <form onSubmit={handleCreate}>
            <DialogHeader>
              <DialogTitle>{t('workload.createTitle')}</DialogTitle>
              <DialogDescription>{t('workload.createDescription')}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4 py-3">
              <div className="flex flex-col gap-2">
                <Label htmlFor="workload-source">{t('workload.sourceLabel')}</Label>
                <Select
                  value={form.source}
                  onValueChange={(value) => setForm({ ...form, source: value as Source })}
                  disabled={busy}
                >
                  <SelectTrigger id="workload-source" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="github">GitHub Actions</SelectItem>
                    <SelectItem value="worker">Cloudflare Worker</SelectItem>
                    <SelectItem value="oidc">{t('workload.sourceOidc')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {form.source === 'github' ? (
                <>
                  {textField('repository', 'workload.repositoryLabel', {
                    placeholder: 'acme/website',
                    hint: 'workload.repositoryHint',
                    required: true,
                  })}
                  {textField('branch', 'workload.branchLabel', {
                    placeholder: 'main',
                    hint: 'workload.branchHint',
                  })}
                </>
              ) : form.source === 'worker' ? (
                <>
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium">
                      {t('workload.workerIdsTitle')}
                    </summary>
                    <div className="mt-2 flex flex-col gap-2 text-muted-foreground">
                      <p>{t('workload.workerManifest')}</p>
                      <Snippet
                        code={workerManifestSnippet()}
                        label={t('workload.copyWorkerManifest')}
                      />
                      <p>{t('workload.workerIdsResponse')}</p>
                      <Snippet
                        code={WORKER_IDENTITY_SNIPPET}
                        label={t('workload.copyWorkerCode')}
                      />
                    </div>
                  </details>
                  {textField('accountId', 'workload.accountIdLabel', {
                    placeholder: 'https://oidc.cloudflare.com/accounts/…',
                    hint: 'workload.accountIdHint',
                    required: true,
                  })}
                  {textField('workerId', 'workload.workerIdLabel', {
                    placeholder: 'worker:…',
                    hint: 'workload.workerIdHint',
                    required: true,
                  })}
                </>
              ) : (
                <>
                  {textField('issuer', 'workload.issuerLabel', {
                    placeholder: 'https://gitlab.com',
                    required: true,
                  })}
                  {textField('subject', 'workload.subjectLabel', {
                    placeholder: 'project_path:acme/website:ref_type:branch:ref:main',
                    hint: 'workload.subjectHint',
                    required: true,
                  })}
                  {textField('audience', 'workload.audienceLabel', {
                    placeholder: 'tachyon-api/workload-identity',
                  })}
                </>
              )}
              <div className="flex flex-col gap-2">
                <Label htmlFor="workload-role">{t('apiKeys.roleLabel')}</Label>
                <Select
                  value={form.role}
                  onValueChange={(value) =>
                    setForm({ ...form, role: value as WorkloadConnectionRole })
                  }
                  disabled={busy}
                >
                  <SelectTrigger id="workload-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="READER">{t(ROLE_LABEL.READER)}</SelectItem>
                    <SelectItem value="WRITER">{t(ROLE_LABEL.WRITER)}</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-2xs text-muted-foreground">{t(ROLE_DESCRIPTION[form.role])}</p>
              </div>
              {actionError ? (
                <p role="alert" className="text-sm text-destructive">
                  {actionError}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost" disabled={busy}>
                  {t('common.cancel')}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={busy}>
                {busy ? t('common.creating') : t('common.create')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={setupOpen} onOpenChange={setSetupOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('workload.setupTitle')}</DialogTitle>
            <DialogDescription>
              {t(
                setup?.githubRepository
                  ? 'workload.setupGithub'
                  : setupIsWorker
                    ? 'workload.setupWorker'
                    : 'workload.setupOidc',
              )}
            </DialogDescription>
          </DialogHeader>
          {setup && setupIsWorker ? (
            <div className="flex flex-col gap-2 py-3 text-xs text-muted-foreground">
              <p>{t('workload.workerManifest')}</p>
              <Snippet
                code={workerManifestSnippet(setup.audience ?? undefined)}
                label={t('workload.copyWorkerManifest')}
              />
              <p>{t('workload.workerCode')}</p>
              <Snippet
                code={workerCodeSnippet(setup, target.orgUsername)}
                label={t('workload.copyWorkerCode')}
              />
            </div>
          ) : setup ? (
            <div className="py-3">
              <Snippet
                code={workloadSetupSnippet(setup, target.orgUsername)}
                label={t('workload.copySetup')}
              />
            </div>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setSetupOpen(false)}>{t('common.done')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={removeOpen}
        onOpenChange={(open) => !busy && setRemoveOpen(open)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('workload.removeTitle')}</DialogTitle>
            <DialogDescription>
              {t('workload.removeDescription', {
                name: removeTarget ? workloadConnectionName(removeTarget) : '',
              })}
            </DialogDescription>
          </DialogHeader>
          {actionError ? (
            <p role="alert" className="py-2 text-sm text-destructive">
              {actionError}
            </p>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={busy}>
                {t('common.cancel')}
              </Button>
            </DialogClose>
            <Button variant="destructive" onClick={() => void handleRemove()} disabled={busy}>
              {busy ? t('workload.removing') : t('workload.remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
