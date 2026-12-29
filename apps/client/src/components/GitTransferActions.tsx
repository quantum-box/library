import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@tachyon-sdk/native-ui'
import { ArrowDownRight, FolderInput, GitBranch, GitFork, Loader2, LockKeyhole } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { WorkspaceOrganization } from '../contexts/DatabasesContext'
import { useI18n } from '../i18n'
import {
  commitGitTransfer, previewGitTransfer, type GitDestination, type GitRevision, type GitSource, type GitTransfer, type TransferOperation,
} from '../lib/gitTransferApi'
import { RecordApiError } from '../lib/recordsApi'
import { isLibraryIdentifier } from '../lib/repositorySlug'
import { useOrganizationName } from '../lib/ui/useOrganizationName'

export interface GitTransferOptions {
  organizations: WorkspaceOrganization[]
  onTransferred: (repo: GitDestination, operation: TransferOperation) => void
}

interface ActionProps extends GitTransferOptions {
  source: GitSource
  disabled: boolean
}

export function GitTransferActions({ disabled, ...props }: ActionProps) {
  const { t } = useI18n()
  const [operation, setOperation] = useState<TransferOperation>()
  const hasDestination = props.organizations.some(({ id }) => id !== props.source.operatorId)

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={disabled || !hasDestination}
        title={hasDestination ? t('gitTransfer.moveHint') : t('gitTransfer.noDestination')}
        onClick={() => setOperation('move')}>
        <FolderInput aria-hidden="true" />
        {t('gitTransfer.move')}
      </Button>
      <Button type="button" variant="secondary" size="sm" disabled={disabled || !props.organizations.length}
        title={t('gitTransfer.forkHint')} onClick={() => setOperation('fork')}>
        <GitFork aria-hidden="true" />
        {t('gitTransfer.fork')}
      </Button>
      {operation && (
        <TransferDialog {...props} operation={operation} onClose={() => setOperation(undefined)} />
      )}
    </div>
  )
}

interface DialogProps extends GitTransferOptions {
  source: GitSource
  operation: TransferOperation
  onClose: () => void
}

function TransferDialog({ source, organizations, operation, onClose, onTransferred }: DialogProps) {
  const { t, formatCount } = useI18n()
  const nameOf = useOrganizationName()
  const move = operation === 'move'
  const Icon = move ? FolderInput : GitFork
  const [orgId, setOrgId] = useState('')
  const [slug, setSlug] = useState(source.repo)
  const [review, setReview] = useState<{ transfer: GitTransfer, revision: GitRevision }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  const options = organizations.filter(({ id }) => !move || id !== source.operatorId)
  const org = options.find(({ id }) => id === orgId)
  const username = slug.trim()
  const valid = isLibraryIdentifier(username)
  const same = org?.id === source.operatorId && username.toLowerCase() === source.repo.toLowerCase()
  const available = Boolean(org && valid && !same)
  const owner = organizations.find(({ id }) => id === source.operatorId)
  const path = `${owner?.isPersonalSpace ? t('sidebar.personalSpace.open') : source.org}/${source.repo}`
  const close = () => {
    if (busy && review) return
    pending.current?.abort()
    onClose()
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending.current || (!review && (!available || !org))) return
    const controller = new AbortController()
    pending.current = controller
    setError('')
    setBusy(true)
    try {
      if (review) {
        const repo = await commitGitTransfer(source, review.transfer, review.revision)
        if (controller.signal.aborted) return
        onClose()
        onTransferred(repo, operation)
      } else if (org) {
        const transfer: GitTransfer = {
          operation, username, expected_repo_id: source.repoId, expected_org_id: source.operatorId,
          destination_org: org.label, destination_org_id: org.id,
        }
        const revision = await previewGitTransfer(source, transfer, controller.signal)
        setReview({ transfer, revision })
      }
    } catch (reason) {
      if (controller.signal.aborted) return
      const status = reason instanceof RecordApiError ? reason.status : 0
      setError(status === 401 || status === 403 ? t('gitTransfer.denied')
        : status === 409 ? t(review ? 'gitTransfer.changed' : 'gitTransfer.taken')
          : t('gitTransfer.failed'))
      setReview(undefined)
    } finally {
      pending.current = null
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent className="max-h-[90dvh] max-w-[calc(100vw-2rem)] gap-5 overflow-y-auto p-5 sm:max-w-md">
        <DialogHeader className="space-y-1.5 text-left">
          <DialogTitle className="flex items-center gap-2">
            <Icon className="size-4 text-primary" aria-hidden="true" />
            {t(move ? 'gitTransfer.moveTitle' : 'gitTransfer.forkTitle')}
          </DialogTitle>
          <DialogDescription className="text-pretty leading-5">
            {t(move ? 'gitTransfer.moveHint' : 'gitTransfer.forkHint')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="min-w-0 space-y-4">
          <div className="min-w-0 space-y-1.5">
            <p title={`${source.org}/${source.repo}`} className="break-all font-mono text-xs text-muted-foreground">{path}</p>
            {review && (
              <div className="flex items-start gap-1.5">
                <ArrowDownRight className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                <strong className="break-all text-sm">{review.transfer.destination_org}/{review.transfer.username}</strong>
              </div>
            )}
          </div>
          {review ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-border py-3 text-xs tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <GitBranch className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <code title={review.revision.head ?? undefined}>{review.revision.head?.slice(0, 8) ?? t('gitTransfer.empty')}</code>
              </span>
              <span>{t('gitTransfer.files', {
                markdown: formatCount(review.revision.markdown_count),
                notebooks: formatCount(review.revision.notebook_count),
              })}</span>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="git-destination">{t('gitTransfer.destination')}</Label>
                <Select value={orgId} disabled={busy} onValueChange={(id) => { setOrgId(id); setError('') }}>
                  <SelectTrigger className="w-full" id="git-destination">
                    <SelectValue placeholder={t('createRepo.organizationPlaceholder')} />
                  </SelectTrigger>
                  <SelectContent position="item-aligned">
                    {options.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {nameOf(option)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {!move && (
                <div className="space-y-1.5">
                  <Label htmlFor="fork-slug">{t('createRepo.slugLabel')}</Label>
                  <Input id="fork-slug" disabled={busy} autoComplete="off" maxLength={40}
                    value={slug} onChange={(event) => { setSlug(event.target.value); setError('') }}
                    aria-invalid={same || !valid} aria-describedby="fork-path" />
                  <p id="fork-path" className="break-all text-xs text-muted-foreground">
                    {same ? t('gitTransfer.same') : !valid ? t('gitTransfer.invalid')
                      : `${org?.label ?? t('createRepo.pathOrganization')}/${username}`}
                  </p>
                </div>
              )}
            </>
          )}
          <div className="flex gap-2 text-xs leading-5 text-muted-foreground">
            <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p>{t('gitTransfer.privacy')}</p>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" disabled={busy && !!review}
              onClick={review ? () => setReview(undefined) : close}>
              {t(review ? 'common.back' : 'common.cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={busy || (!review && !available)}>
              {busy && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              {t(!review ? 'gitTransfer.review' : move ? 'gitTransfer.confirmMove' : 'gitTransfer.confirmFork')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
