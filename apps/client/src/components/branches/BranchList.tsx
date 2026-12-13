import { useState } from 'react'
import { Button, Input } from '@tachyon-sdk/native-ui'
import { ChevronRight, GitBranch, GitPullRequest, Plus } from 'lucide-react'
import { useI18n } from '../../i18n'
import type { BranchPage, BranchSource } from '../../lib/recordBranches'
import { BranchBadge } from './BranchReview'

interface Props {
  list: BranchPage
  source?: BranchSource
  page: number
  busy: boolean
  onCreate: (name: string) => void
  onOpen: (id: string) => void
  onPage: (page: number) => void
  actorName: (id: string) => string
}

export function BranchList({ list, source, page, busy, onCreate, onOpen, onPage, actorName }: Props) {
  const { t, tPlural, formatDate } = useI18n()
  const [name, setName] = useState('')
  return (
    <div className="min-h-0 overflow-y-auto">
      <form className="space-y-2 border-b border-border bg-muted/20 p-5 text-sm" onSubmit={(event) => {
        event.preventDefault()
        if (name.trim() && !busy) onCreate(name.trim())
      }}>
        <label className="block space-y-1.5">
          <span className="flex items-center gap-2 font-medium"><GitBranch aria-hidden="true" className="size-4" />{t('branch.name')}</span>
          <Input maxLength={120} required value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-40 flex-1 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {source ? t('branch.fromRecord', { name: source.name }) : t('branch.emptyStart')}
            {source?.baseVersion && <span className="ml-1 font-mono">{t('recordContext.version', { version: source.baseVersion })}</span>}
          </p>
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
            <Plus aria-hidden="true" />{t('branch.create')}
          </Button>
        </div>
      </form>
      {list.items.length === 0 ? (
        <div className="mx-auto max-w-sm space-y-2 px-4 py-12 text-center text-sm text-muted-foreground">
          <GitPullRequest className="mx-auto mb-3 size-6" aria-hidden="true" />
          <p>{t('branch.empty')}</p>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {list.items.map((branch) => (
            <li key={branch.id}>
              <button type="button" disabled={busy} onClick={() => onOpen(branch.id)}
                className="flex w-full items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="truncate text-sm font-medium">{branch.title || branch.name}</span>
                    <BranchBadge status={branch.status} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    {branch.title && <span className="truncate font-mono">{branch.name}</span>}
                    <span title={branch.authorId}>{actorName(branch.authorId)}</span>
                    <span>·</span>
                    <span>{tPlural('table.rowCount', branch.recordCount)}</span>
                    <span>·</span>
                    <time dateTime={branch.updatedAt}>{formatDate(branch.updatedAt, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                  </div>
                </div>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || list.nextPage) && (
        <div className="flex justify-between border-t border-border px-5 py-3">
          <Button size="sm" variant="secondary" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>{t('common.previous')}</Button>
          <Button size="sm" variant="secondary" disabled={busy || !list.nextPage} onClick={() => onPage(page + 1)}>{t('common.next')}</Button>
        </div>
      )}
    </div>
  )
}
