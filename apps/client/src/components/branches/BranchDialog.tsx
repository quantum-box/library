import { useEffect, useRef, useState } from 'react'
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { ArrowLeft, Check, Copy, GitBranch, GitPullRequest, Plus, RefreshCw, TriangleAlert } from 'lucide-react'
import { useI18n } from '../../i18n'
import {
  branchUrl, createBranch, editBranch, fetchBranch, listBranches, reviewBranch,
  type BranchDetail, type BranchPage, type BranchRecord, type BranchSource, type ProposalAction, type ProposalInput, type RecordEdit,
} from '../../lib/recordBranches'
import { fetchLibraryRepoProperties, RecordApiError, type LibraryProperty } from '../../lib/recordsApi'
import { fetchRepositoryMembers } from '../../lib/repositorySettingsApi'
import type { LibraryRepoTarget } from '../../lib/libraryTable/libraryDataCrud'
import { BranchList } from './BranchList'
import { BranchBadge, BranchReview, type ReviewDraft } from './BranchReview'
import { BranchChanges } from './BranchChanges'
import { DraftEditor } from './DraftEditor'
import { RecordPicker } from './RecordPicker'

interface Props {
  target: LibraryRepoTarget
  source?: BranchSource
  initialId?: string
  onClose: () => void
  onMerged: () => void
}

interface Failure {
  status: number
  creating?: boolean
}

function failure(error: unknown, creating = false) {
  return { status: error instanceof RecordApiError ? error.status : 0, creating }
}

function useMetadata(target: LibraryRepoTarget, detail?: BranchDetail) {
  const [names, setNames] = useState(new Map<string, string>())
  const [properties, setProperties] = useState(new Map<string, LibraryProperty[]>())
  const { org, repo, operatorId } = target
  useEffect(() => {
    let active = true
    void fetchRepositoryMembers({ orgUsername: org, repoUsername: repo, operatorId }).then((members) => {
      if (active) setNames(new Map(members.flatMap((m) => m.user?.name ? [[m.userId, m.user.name]] : [])))
    }).catch(() => { /* The review still has the durable actor IDs. */ })
    return () => { active = false }
  }, [org, repo, operatorId])
  const databases = JSON.stringify([...new Set(detail?.records.map((r) => r.repo) ?? [])])
  useEffect(() => {
    let active = true
    const repos: string[] = JSON.parse(databases)
    for (const slug of repos) {
      void fetchLibraryRepoProperties({ org, repo: slug, operatorId }).then((list) => {
        if (active) setProperties((previous) => new Map(previous).set(slug, list))
      }).catch(() => { /* Missing option labels never change the stored ID. */ })
    }
    return () => { active = false }
  }, [org, operatorId, databases])
  const actorName = (id: string) => names.get(id) ?? (id.length > 16 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id)
  return { actorName, properties }
}

export function BranchDialog({ target, source, initialId, onClose, onMerged }: Props) {
  const { t, tPlural } = useI18n()
  const [location, setLocation] = useState<{ page: number; id?: string }>({ page: 1, id: initialId })
  const [list, setList] = useState<BranchPage>()
  const [detail, setDetail] = useState<BranchDetail>()
  const [editing, setEditing] = useState<BranchRecord>()
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [reviewDraft, setReviewDraft] = useState<ReviewDraft>({})
  const [discard, setDiscard] = useState<'cancel' | 'reload' | 'close' | 'back'>()
  const [error, setError] = useState<Failure>()
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  // The dialog has no trigger of its own to return focus to.
  const [opener] = useState(() => document.activeElement)
  const merged = useRef(false)
  const saving = useRef(false)
  const { actorName, properties } = useMetadata(target, detail)
  const { org, repo, operatorId } = target

  useEffect(() => {
    const controller = new AbortController()
    const destination = { org, repo, operatorId }
    const request = location.id
      ? fetchBranch(destination, location.id, controller.signal).then((view) => { if (!controller.signal.aborted) setDetail(view) })
      : listBranches(destination, location.page, controller.signal).then((data) => { if (!controller.signal.aborted) setList(data) })
    void request.catch((reason: unknown) => { if (!controller.signal.aborted) setError(failure(reason)) })
    return () => controller.abort()
  }, [location, org, repo, operatorId])

  function resetForm() {
    setEditing(undefined)
    setAdding(false)
    setDirty(false)
    setDiscard(undefined)
    setError(undefined)
    setCopied(false)
    setCopyFailed(false)
  }

  function navigate(page: number, id?: string) {
    resetForm()
    setReviewDraft({})
    setDetail(undefined)
    setList(undefined)
    setLocation({ page, id })
  }

  function leave(action: 'cancel' | 'reload' | 'close' | 'back', confirmed = false) {
    if (saving.current) return
    const writingReview = Boolean(reviewDraft.message)
      || (reviewDraft.title ?? branch?.title ?? '') !== (branch?.title ?? '')
      || (reviewDraft.description ?? branch?.description ?? '') !== (branch?.description ?? '')
    if ((dirty || (action !== 'cancel' && writingReview)) && !confirmed) { setDiscard(action); return }
    if (action === 'close') {
      onClose()
      if (merged.current) onMerged()
    } else if (action === 'reload') {
      navigate(location.page, detail?.branch.id ?? location.id)
    } else if (action === 'back') {
      navigate(location.page)
    } else resetForm()
  }

  async function mutate(request: () => Promise<BranchDetail>, after: 'edit' | 'normal' | ProposalAction = 'normal') {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await request()
      if (after === 'merge') merged.current = true
      if (after === 'submit') setReviewDraft({ message: reviewDraft.message })
      if (after === 'merge' || after === 'close') setReviewDraft({})
      if (after === 'approve' || after === 'request_changes' || after === 'comment') {
        setReviewDraft({ ...reviewDraft, message: '' })
      }
      resetForm()
      if (after === 'edit') {
        setEditing(result.records.find((record) => !detail?.records.some((r) =>
          record.databaseId === r.databaseId && record.dataId === r.dataId)))
      }
      setDetail(result)
      setList(undefined)
    } catch (reason) {
      setError(failure(reason, !detail))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const branch = detail?.branch
  const writable = branch?.isAuthor && branch.status !== 'closed' && branch.status !== 'merged'
  const activeRecord = source && detail?.records.some((record) => record.repo === repo && record.dataId === source.dataId)
  const save = (input: RecordEdit) => {
    if (branch) void mutate(() => editBranch(target, branch, input), adding ? 'edit' : 'normal')
  }
  const review = (input: ProposalInput) => {
    if (branch) void mutate(() => reviewBranch(target, branch, input), input.action)
  }
  const invalidateApproval = branch?.status === 'open' || branch?.status === 'approved'
  const copy = () => {
    if (!branch) return
    setCopyFailed(false)
    if (!navigator.clipboard?.writeText) { setCopyFailed(true); return }
    void navigator.clipboard.writeText(branchUrl(target, branch.id)).then(() => {
      setCopied(true)
    }).catch(() => setCopyFailed(true))
  }
  const retry = error?.status === 409 && !error.creating
  const message = error?.status === 403 || error?.status === 401 ? t('branch.forbidden')
    : error?.status === 409 ? t(error.creating ? 'branch.duplicate' : 'branch.stale')
    : error?.status === 404 ? t('branch.notFound')
    : error?.status === 400 || error?.status === 422 ? t('branch.invalid') : t('branch.failed')
  const form = adding || Boolean(editing)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) leave('close') }}>
      <DialogContent aria-busy={busy} onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (opener instanceof HTMLElement) opener.focus()
      }} className={`flex max-h-[92dvh] min-w-0 flex-col gap-0 overflow-hidden p-0 ${branch ? 'sm:max-w-5xl' : 'sm:max-w-2xl'}`}>
        <DialogHeader className="shrink-0 space-y-2 border-b border-border py-4 pl-5 pr-12 text-left">
          <div className="flex min-w-0 items-center gap-2">
            {(branch || location.id) && (
              <Button size="icon" variant="ghost" className="-ml-2 size-7 shrink-0" aria-label={t('common.back')}
                disabled={busy} onClick={() => leave(form ? 'cancel' : 'back')}>
                <ArrowLeft className="size-4" aria-hidden="true" />
              </Button>
            )}
            {!branch && <GitBranch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <DialogTitle className="min-w-0 truncate" title={editing?.name ?? branch?.title ?? branch?.name}>
              {editing ? editing.name : adding ? t('branch.addRecord') : branch?.title || branch?.name || t('branch.branches')}
            </DialogTitle>
            {branch && <BranchBadge status={branch.status} />}
          </div>
          <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="truncate">{target.repoName || repo}</span>
            {branch && (
              <>
                <span className="inline-flex min-w-0 items-center gap-1 font-mono">
                  <GitBranch aria-hidden="true" className="size-3.5 shrink-0" /><span className="truncate">{branch.name}</span>
                </span>
                <span className="font-mono">{t('branch.revision', { revision: branch.revision })}</span>
                <span title={branch.authorId}>{actorName(branch.authorId)}</span>
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border px-5 py-3 text-sm text-destructive">
            <TriangleAlert className="size-4 shrink-0" aria-hidden="true" /><span className="flex-1">{message}</span>
            {(retry || (!list && !detail)) && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => leave('reload')}>{t('common.refresh')}</Button>
            )}
          </div>
        )}
        {discard && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3 text-sm" role="alert">
            <p className="min-w-36 flex-1">{t('branch.discard')}</p>
            <Button size="sm" variant="ghost" onClick={() => setDiscard(undefined)}>{t('common.cancel')}</Button>
            <Button size="sm" onClick={() => leave(discard, true)}>{t('common.confirm')}</Button>
          </div>
        )}
        {!list && !detail && !error && <p className="p-10 text-center text-sm text-muted-foreground" role="status">{t('common.loading')}</p>}
        {list && (
          <BranchList {...{ list, source, busy, actorName }} page={location.page}
            onCreate={(name) => void mutate(() => createBranch(target, name, source), source ? 'edit' : 'normal')}
            onOpen={(id) => navigate(location.page, id)} onPage={(page) => navigate(page)} />
        )}
        {branch && detail && (
          <>
            {form && invalidateApproval && (
              <p className="shrink-0 border-b border-border px-5 py-2 text-xs text-amber-700 dark:text-amber-300">{t('branch.invalidate')}</p>
            )}
            {editing ? (
              <DraftEditor {...{ detail, busy }} record={editing} properties={properties.get(editing.repo)}
                onDirty={setDirty} onCancel={() => leave('cancel')} onSave={save} />
            ) : adding ? (
              <RecordPicker {...{ target, detail, busy }} onCancel={() => leave('cancel')} onPick={save} />
            ) : (
              <div className="min-h-0 overflow-y-auto" key={branch.revision}>
                <div className="grid min-h-80 lg:grid-cols-[minmax(0,1fr)_19rem]">
                  <div className="min-w-0 space-y-4 px-5 py-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="mr-auto flex items-center gap-2 text-sm font-semibold">
                        <GitPullRequest className="size-4" aria-hidden="true" />{t('branch.changes')}
                        <span className="text-xs font-normal text-muted-foreground">{tPlural('table.rowCount', branch.recordCount)}</span>
                      </h3>
                      <Button size="icon" variant="ghost" className="size-7" disabled={busy} aria-label={t('common.refresh')} onClick={() => leave('reload')}>
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7" onClick={copy}>
                        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                        {copied ? t('common.copied') : t('sidebar.repositories.copyLink')}
                      </Button>
                      {writable && (
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAdding(true)}>
                          <Plus aria-hidden="true" />{t('branch.addRecord')}
                        </Button>
                      )}
                    </div>
                    {copyFailed && <input className="w-full rounded border border-input p-2 text-xs" readOnly autoFocus onFocus={(e) => e.currentTarget.select()}
                      aria-label={t('sidebar.repositories.copyLink')} value={branchUrl(target, branch.id)} />}
                    {branch.description && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{branch.description}</p>}
                    {source && writable && !activeRecord && (
                      <Button size="sm" variant="secondary" className="max-w-full" disabled={busy} onClick={() => {
                        void mutate(() => editBranch(target, branch, { operation: 'edit', repo, dataId: source.dataId, baseVersion: source.baseVersion }), 'edit')
                      }}><span className="truncate">{t('branch.addCurrent', { name: source.name })}</span></Button>
                    )}
                    {detail.hasConflicts && (
                      <p role="alert" className="flex items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
                        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />{t('branch.conflicts')}
                      </p>
                    )}
                    {!detail.records.length && <p className="py-12 text-center text-sm text-muted-foreground">{t('branch.addFirst')}</p>}
                    {detail.records.map((record) => (
                      <BranchChanges key={`${record.databaseId}/${record.dataId}`} {...{ org, detail, record, busy }}
                        properties={properties.get(record.repo)} onOpenRecord={initialId ? undefined : () => leave('close')}
                        onEdit={() => setEditing(record)} onSave={save} />
                    ))}
                  </div>
                  <BranchReview {...{ detail, actorName, busy }} draft={reviewDraft} onChange={setReviewDraft} onReview={review} />
                </div>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
