import { useEffect, useRef, useState } from 'react'
import { Check, GitBranch, Link2, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { shareableUrl } from '../../lib/shareUrl'
import type { Scenario, ScenarioApi, Summary } from '../../lib/scenariosApi'
import { errorMessage, type RevisionData } from './requests'
import { Changes, Dependencies, PinnedRecords, Results } from './SnapshotView'
import { Field, Status, Warning, card, input, link, muted, primary, quiet } from './shared'

function Decision({
  api,
  data,
  onReviewed,
}: {
  api: ScenarioApi
  data: RevisionData
  onReviewed: (result: Scenario) => void
}) {
  const { t } = useI18n()
  const { item, head } = data
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const stale = item.summary.base !== (head?.version ?? 0)
  const canApprove = !stale && (item.summary.kind !== 'plan' || item.snapshot.result.passed)
  async function review(approve: boolean) {
    if (pending || !note.trim() || (approve && !canApprove)) return
    setError('')
    setPending(true)
    try {
      onReviewed(await api.review(item.summary.id, approve, note.trim()))
    } catch (err) {
      setError(errorMessage(err, t))
    } finally {
      setPending(false)
    }
  }
  return (
    <div className={`${card} space-y-3 p-4`}>
      {stale && <Warning>{t('scenario.stale')}</Warning>}
      <Field label={t('scenario.note')}>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={2000}
          rows={2}
          className={input}
        />
      </Field>
      <Warning>{error}</Warning>
      <div className="flex flex-wrap justify-end gap-2">
        <button className={quiet} disabled={pending || !note.trim()} onClick={() => void review(false)}>
          <X className="size-3.5" />
          {t('scenario.reject')}
        </button>
        <button
          className={primary}
          disabled={pending || !note.trim() || !canApprove}
          onClick={() => void review(true)}
        >
          <Check className="size-3.5" />
          {t(item.summary.kind === 'policy' ? 'scenario.approveRules' : 'scenario.approve')}
        </button>
      </div>
    </div>
  )
}

export function Revision({
  api,
  data,
  databaseId,
  history,
  select,
  onReviewed,
  branch,
  amend,
}: {
  api: ScenarioApi
  data: RevisionData
  databaseId: string
  history: Summary[]
  select: (id: string) => void
  onReviewed: (result: Scenario) => void
  branch: (base: Scenario, start?: Scenario) => void
  amend: () => void
}) {
  const { t, formatDate, formatCount } = useI18n()
  const { item, head, parent } = data
  const { summary, snapshot } = item
  const { policy, records, result } = snapshot
  const [compareId, setCompareId] = useState(parent?.summary.id ?? '')
  const [other, setOther] = useState<Scenario>()
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const latest = useRef<AbortController | undefined>(undefined)
  const [retrying, setRetrying] = useState(false)
  useEffect(() => () => latest.current?.abort(), [])
  const retry = async () => {
    if (!head || retrying) return
    const controller = new AbortController()
    latest.current = controller
    setRetrying(true)
    setError('')
    try {
      const base = await api.get(head.id, controller.signal)
      if (!controller.signal.aborted && base.summary.model === summary.model) branch(base, item)
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err, t))
    } finally {
      if (!controller.signal.aborted) setRetrying(false)
    }
  }
  const baseline = !compareId
    ? undefined
    : compareId === parent?.summary.id
      ? parent
      : other?.summary.id === compareId
        ? other
        : undefined
  const options = new Map(
    history.filter((row) => row.model === summary.model && row.id !== summary.id).map((row) => [row.id, row]),
  )
  if (parent) options.set(parent.summary.id, parent.summary)
  if (head && head.id !== summary.id) options.set(head.id, head)
  useEffect(() => {
    if (!compareId || compareId === parent?.summary.id) return
    const controller = new AbortController()
    void api
      .get(compareId, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted && value.summary.model === summary.model) setOther(value)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(errorMessage(err, t))
      })
    return () => controller.abort()
  }, [api, compareId, parent, summary.model, t])
  const working = summary.version ? item : parent
  const collection = summary.kind === 'records'
  const date = (value: string) => formatDate(value, { dateStyle: 'medium', timeStyle: 'short' })
  const copy = async () => {
    try {
      const url = new URL(window.location.href)
      url.searchParams.delete('dataId')
      url.searchParams.set('revision', summary.id)
      url.hash = ''
      await navigator.clipboard.writeText(shareableUrl(url.toString()))
      setCopied(true)
    } catch {
      setError(t('scenario.unavailable'))
    }
  }
  return (
    <div className="min-w-0 space-y-5 break-words">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Status row={summary} />
          <span className={muted}>
            {t(`scenario.${summary.kind}`)} · {policy.name} · <code>{summary.model}</code>
          </span>
          <button className={`${link} ml-auto`} onClick={() => void copy()}>
            <Link2 className="size-3.5" />
            {t(copied ? 'common.copied' : 'sidebar.repositories.copyLink')}
          </button>
        </div>
        <h2 className="text-xl font-semibold tracking-tight">{summary.title}</h2>
        <p className="whitespace-pre-wrap text-sm leading-6">{summary.reason}</p>
        <div className={muted}>
          <p>
            {t('scenario.effective')} · {formatDate(summary.effectiveOn, { dateStyle: 'long', timeZone: 'UTC' })}
          </p>
          <p>
            {t('scenario.submitted')} · {summary.createdBy} · {date(summary.createdAt)}
          </p>
          {summary.reviewedAt && (
            <p>
              {t('scenario.reviewed')} · {summary.reviewedBy} · {date(summary.reviewedAt)}
            </p>
          )}
        </div>
        {summary.reviewNote && (
          <p className="whitespace-pre-wrap border-l-2 border-border pl-3 text-sm">{summary.reviewNote}</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {working && !collection && (
            <button
              className={primary}
              onClick={() => branch(working, summary.kind === 'plan' ? item : undefined)}
            >
              <GitBranch className="size-3.5" />
              {t('scenario.branch')}
            </button>
          )}
          {working && !collection && head?.version && head.id !== working.summary.id && (
            <button className={quiet} disabled={retrying} onClick={() => void retry()}>
              {t('scenario.retryLatest')} · v{formatCount(head.version)}
            </button>
          )}
          {summary.version && head?.id === summary.id && (
            <button className={quiet} onClick={amend}>
              {t(collection ? 'scenario.capture' : 'scenario.amend')}
            </button>
          )}
          {parent && (
            <button className={link} onClick={() => select(parent.summary.id)}>
              {t('scenario.base')} · v{formatCount(summary.base)}
            </button>
          )}
          {head?.version && head.id !== summary.id && head.id !== parent?.summary.id && (
            <button className={link} onClick={() => select(head.id)}>
              {t('scenario.approved')} · v{formatCount(head.version)}
            </button>
          )}
        </div>
      </header>
      {options.size > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t('scenario.changes')}</h3>
            <label className="flex max-w-full items-center gap-2 text-xs text-muted-foreground">
              <span className="shrink-0">{t('scenario.compare')}</span>
              <select
                className={`${input} max-w-64`}
                value={compareId}
                onChange={(e) => {
                  setError('')
                  setCompareId(e.target.value)
                }}
              >
                <option value="">{t('common.none')}</option>
                {[...options.values()].map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.version
                      ? `v${row.version}`
                      : t(row.reviewedAt ? 'scenario.rejected' : 'scenario.pending')}{' '}
                    · {row.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {baseline && <Changes before={baseline.snapshot} after={snapshot} />}
          {!!compareId && !baseline && !error && <p className={muted}>{t('common.loading')}</p>}
        </div>
      )}
      <Warning>{error}</Warning>
      {!collection && (
        <>
          {summary.kind === 'policy' && (
            <p className={muted}>
              {t('scenario.preview')} · {t('scenario.policyNotice')}
            </p>
          )}
          <Results policy={policy} result={result} baseline={baseline?.snapshot.result} />
          <Dependencies policy={policy} result={result} records={records} />
        </>
      )}
      <PinnedRecords records={records} databaseId={databaseId} before={baseline?.snapshot.records} />
      {!summary.reviewedAt && <Decision api={api} data={data} onReviewed={onReviewed} />}
    </div>
  )
}
