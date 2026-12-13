import { useState } from 'react'
import { Button, Input } from '@tachyon-sdk/native-ui'
import {
  Ban, Check, CircleCheck, CircleDot, CircleX, FilePenLine, GitBranch, GitMerge,
  GitPullRequest, MessageSquare, MessageSquareWarning, Send,
} from 'lucide-react'
import { useI18n } from '../../i18n'
import type { BranchDetail, BranchStatus, ProposalInput } from '../../lib/recordBranches'

const statusIcons = {
  draft: GitBranch, open: GitPullRequest, approved: CircleCheck, merged: GitMerge,
  changes_requested: MessageSquareWarning, closed: CircleX,
}
const statusColors = {
  draft: 'bg-muted text-muted-foreground',
  open: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
  approved: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  merged: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  changes_requested: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
  closed: 'bg-muted text-muted-foreground',
}
const reviewIcons = {
  submit: GitPullRequest, approve: Check, request_changes: MessageSquareWarning,
  edit: FilePenLine, close: Ban, merge: GitMerge, comment: MessageSquare,
}

export function BranchBadge({ status }: { status: BranchStatus }) {
  const { t } = useI18n()
  const Icon = statusIcons[status]
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${statusColors[status]}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {t(`branch.status.${status}`)}
    </span>
  )
}

export type ReviewDraft = Omit<ProposalInput, 'action'>

interface ReviewProps {
  detail: BranchDetail
  draft: ReviewDraft
  onChange: (draft: ReviewDraft) => void
  actorName: (id: string) => string
  busy: boolean
  onReview: (input: ProposalInput) => void
}

export function BranchReview({ detail, actorName, busy, onReview, draft, onChange }: ReviewProps) {
  const { t, formatDate } = useI18n()
  const { branch, hasConflicts, hasChanges, reviews } = detail
  const { title = branch.title ?? '', description = branch.description ?? '', message = '' } = draft
  const [confirm, setConfirm] = useState<'merge' | 'close'>()
  const active = branch.status !== 'closed' && branch.status !== 'merged'
  const submitting = branch.isAuthor && (branch.status === 'draft' || branch.status === 'changes_requested')
  const reviewable = !branch.isAuthor && (branch.status === 'open' || branch.status === 'approved')
  const permitted = hasChanges && !hasConflicts && !busy
  const textClass = 'block w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'
  const confirmation = confirm && (
    <div role="group" className="space-y-3">
      <p>{confirm === 'merge' ? t('branch.confirmMerge') : t('branch.confirmClose')}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm(undefined)}>{t('common.cancel')}</Button>
        <Button size="sm" variant={confirm === 'merge' ? 'primary' : 'destructive'} disabled={busy || (confirm === 'merge' && !permitted)} onClick={() => onReview({ action: confirm })}>
          {t('common.confirm')}
        </Button>
      </div>
    </div>
  )
  return (
    <aside className="min-w-0 space-y-5 border-t border-border bg-muted/10 p-5 text-sm lg:sticky lg:top-0 lg:max-h-[calc(92dvh-6rem)] lg:self-start lg:overflow-y-auto lg:border-l lg:border-t-0">
      {submitting && (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault()
          if (permitted && title.trim()) onReview({ action: 'submit', title, description })
        }}>
          <h3 className="flex items-center gap-2 font-medium">
            <GitPullRequest aria-hidden="true" className="size-4" />{t('branch.proposal')}
          </h3>
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">{t('branch.title')}</span>
            <Input required maxLength={255} value={title} disabled={busy} onChange={(e) => onChange({ ...draft, title: e.target.value })} />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">{t('branch.description')}</span>
            <textarea rows={3} maxLength={10000} className={textClass} value={description} disabled={busy}
              onChange={(e) => onChange({ ...draft, description: e.target.value })} />
          </label>
          <Button type="submit" variant="primary" className="h-8 w-full" disabled={!permitted || !title.trim()}>
            <Send aria-hidden="true" className="size-3.5" />{t('branch.submit')}
          </Button>
          {!hasChanges && <p className="text-xs text-muted-foreground">{t('branch.changeFirst')}</p>}
        </form>
      )}
      {branch.status === 'open' && branch.isAuthor && (
        <p role="status" className="flex gap-2 text-muted-foreground">
          <CircleDot className="mt-1 size-3.5 shrink-0" aria-hidden="true" />{t('branch.waiting')}
        </p>
      )}
      {active && !branch.isAuthor && !branch.title && (
        <p className="text-muted-foreground">{t('branch.unsubmitted')}</p>
      )}
      {branch.status === 'approved' && !confirm && (
        <Button className="h-8 w-full" variant="primary" disabled={!permitted} onClick={() => setConfirm('merge')}>
          <GitMerge aria-hidden="true" />{t('branch.merge')}
        </Button>
      )}
      {confirm === 'merge' && confirmation}
      {reviews.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-medium">{t('branch.activity')}</h3>
          <ol className="space-y-4">
            {reviews.map((review) => {
              const Icon = reviewIcons[review.action]
              return (
                <li key={review.revision} className="flex min-w-0 gap-2">
                  <Icon className={`mt-0.5 size-3.5 shrink-0 ${review.action === 'approve' ? 'text-status-done' : 'text-muted-foreground'}`} aria-hidden="true" />
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <div className="text-xs leading-5">
                      <span className="font-medium" title={review.actorId}>{actorName(review.actorId)}</span>
                      <span className="ml-1.5 text-muted-foreground">{t(`branch.event.${review.action}`)}</span>
                    </div>
                    {review.message && !(review.action === 'submit' && review.message === [branch.title, branch.description].filter(Boolean).join('\n')) && (
                      <p className="mt-1 whitespace-pre-wrap">{review.message}</p>
                    )}
                    <time dateTime={review.createdAt} className="text-xs text-muted-foreground">
                      {formatDate(review.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}
                    </time>
                  </div>
                </li>
              )
            })}
          </ol>
        </div>
      )}
      {active && branch.title && !confirm && (
        <div className="space-y-2">
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">{t('branch.message')}</span>
            <textarea rows={3} maxLength={10000} className={textClass} value={message} disabled={busy}
              onChange={(e) => onChange({ ...draft, message: e.target.value })} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy || !message.trim()} onClick={() => onReview({ action: 'comment', message })}>
              {t('branch.comment')}
            </Button>
            {reviewable && (
              <Button size="sm" variant="secondary" disabled={busy || !message.trim()} onClick={() => onReview({ action: 'request_changes', message })}>
                {t('branch.requestChanges')}
              </Button>
            )}
            {reviewable && branch.status === 'open' && (
              <Button variant="primary" className="h-8 w-full" disabled={!permitted} onClick={() => onReview({ action: 'approve', message })}>
                <Check aria-hidden="true" />{t('branch.approve')}
              </Button>
            )}
          </div>
        </div>
      )}
      {active && branch.isAuthor && !confirm && (
        <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy} onClick={() => setConfirm('close')}>
          {t('branch.close')}
        </Button>
      )}
      {confirm === 'close' && confirmation}
    </aside>
  )
}
