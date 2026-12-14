import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@tachyon-sdk/native-ui'
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, GitBranch, GitMerge, History, Network, RefreshCw } from 'lucide-react'
import { useI18n } from '../i18n'
import { numberFormatter } from '../i18n/format'
import { formatPropertyDate, isDateTimeValue } from '../lib/propertyDateFormat'
import {
  fetchRecordLinks, fetchRecordVersion, fetchRecordVersions, RecordApiError, restoreRecordVersion,
  type LibraryProperty, type RecordVersionDetail, type RecordVersionHeader,
} from '../lib/recordsApi'
import type { LibraryRepoTarget } from '../lib/libraryTable/libraryDataCrud'
import { propertyValueText, richTextPlainText } from '../lib/libraryTable/libraryPropertyFormat'
import { DataLink } from './DataLink'

interface RecordTarget {
  target: LibraryRepoTarget
  dataId: string
}

interface ContextProps extends RecordTarget {
  panel: 'relations' | 'history'
  name: string
  properties: LibraryProperty[]
  restoreBlocked: boolean
  onClose: () => void
  onRestored: (version: RecordVersionHeader) => void
  onBranch?: (version: RecordVersionHeader) => void
}

export function RecordContextDialog(props: ContextProps) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const links = props.panel === 'relations'
  const Icon = links ? Network : History
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) props.onClose() }}>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-3 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="min-w-0 shrink-0 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="flex items-center gap-2">
            <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
            {links ? t('recordContext.relations') : t('recordContext.history')}
          </DialogTitle>
          <DialogDescription className="truncate">{props.name || t('common.untitled')}</DialogDescription>
        </DialogHeader>
        {links ? <Links {...props} /> : <HistoryList {...props} busy={busy} setBusy={setBusy} />}
      </DialogContent>
    </Dialog>
  )
}

interface Page<T, H> {
  current: H
  items: T[]
  next: string | null
}

/** A cursor continues one version of the list. Don't append a page from a
 * different revision to a list the user already has open. */
function usePages<T, H extends { recordVersion: string }>(
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T, H>>,
) {
  const [page, setPage] = useState<Page<T, H>>()
  const [request, setRequest] = useState<{ cursor?: string; version?: string }>({})
  const [error, setError] = useState<number>()
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    void load(request.cursor, controller.signal).then(async (response) => {
      if (controller.signal.aborted) return
      if (request.version && request.version !== response.current.recordVersion) {
        const latest = await load(undefined, controller.signal)
        if (!controller.signal.aborted) setPage(latest)
        return
      }
      setPage((previous) => {
        if (!request.cursor || !previous) return response
        return { ...response, items: [...previous.items, ...response.items] }
      })
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof RecordApiError ? reason.status : 0)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [load, request])
  function requestPage(cursor?: string) {
    setLoading(true)
    setError(undefined)
    if (!cursor) setPage(undefined)
    setRequest({ cursor, version: cursor ? page?.current.recordVersion : undefined })
  }
  return { page, loading, error, requestPage }
}

function PageFooter<T, H extends { recordVersion: string }>({
  page, loading, error, requestPage,
}: ReturnType<typeof usePages<T, H>>) {
  const { t } = useI18n()
  if (loading) return <p role="status" className="py-5 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
  if (error !== undefined) {
    return <ReadError status={error} retry={() => requestPage()} />
  }
  return page?.next ? (
    <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => requestPage(page.next!)}>
      {t('libraryTable.loadMore')}
    </Button>
  ) : null
}

function ReadError({ status, retry }: { status: number; retry: () => void }) {
  const { t } = useI18n()
  const denied = status === 401 || status === 403
  return (
    <div role="alert" className="space-y-2 px-4 py-5 text-center text-sm text-muted-foreground">
      <p>{denied ? t('recordContext.denied') : t('recordContext.loadFailed')}</p>
      {!denied && <Button size="sm" variant="secondary" onClick={retry}>{t('common.tryAgain')}</Button>}
    </div>
  )
}

function Links({ target, dataId, onClose }: ContextProps) {
  const { t } = useI18n()
  const load = useCallback(async (cursor: string | undefined, signal: AbortSignal) => {
    const result = await fetchRecordLinks(target, dataId, cursor, signal)
    return { current: { recordVersion: result.recordVersion }, items: result.items, next: result.nextCursor }
  }, [target, dataId])
  const pages = usePages(load)
  const links = pages.page?.items
  return (
    <div className="min-h-0 space-y-5 overflow-y-auto px-5 pb-5">
      {links?.length === 0 && <p className="py-5 text-center text-sm text-muted-foreground">{t('recordContext.noLinks')}</p>}
      {[true, false].map((incoming) => {
        const rows = links?.filter((edge) => edge.incoming === incoming)
        if (!rows?.length) return null
        const Icon = incoming ? ArrowDownLeft : ArrowUpRight
        return (
          <section key={String(incoming)}>
            <h3 className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Icon className="size-4" aria-hidden="true" />
              {incoming ? t('recordContext.incoming') : t('recordContext.outgoing')}
            </h3>
            <ul className="divide-y divide-border">
              {rows.map((link) => (
                <li key={`${link.propertyId}:${link.dataId}`}>
                  {link.name === null ? (
                    <p className="py-3 text-sm text-muted-foreground">{link.propertyLabel} · {t('repoSettings.relationUnavailable')}</p>
                  ) : (
                    <DataLink databaseId={`${target.org}/${link.repo}`} recordId={link.dataId}
                      onClick={onClose} className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2.5 hover:bg-muted/60">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{link.name || t('common.untitled')}</span>
                        <span className="block truncate text-xs text-muted-foreground">{link.repoName || link.repo} · {link.propertyLabel}</span>
                      </span>
                      {link.recordVersion && <VersionBadge version={link.recordVersion} />}
                      <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
                    </DataLink>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
      <PageFooter {...pages} />
    </div>
  )
}

function VersionBadge({ version }: { version: string }) {
  const { t } = useI18n()
  return (
    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
      {t('recordContext.version', { version })}
    </span>
  )
}

function VersionRow({ item, current = false }: { item: RecordVersionHeader; current?: boolean }) {
  const { t, formatDate } = useI18n()
  return (
    <>
      <VersionBadge version={item.recordVersion} />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-sm font-medium">{item.name || t('common.untitled')}</span>
        <time dateTime={item.updatedAt} className="block text-xs text-muted-foreground">
          {formatDate(item.updatedAt, { dateStyle: 'medium', timeStyle: 'medium' }) ?? item.updatedAt}
        </time>
      </span>
      {current
        ? <span className="text-xs font-medium text-primary">{t('recordContext.current')}</span>
        : <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />}
    </>
  )
}

interface HistoryProps extends ContextProps {
  busy: boolean
  setBusy: (busy: boolean) => void
}

function VersionProposal({ item, org }: { item: RecordVersionHeader; org: string }) {
  const { t } = useI18n()
  const proposal = item.proposal
  if (!proposal) return null
  return (
    <Link to="/$organization/$repository/data"
      params={{ organization: org, repository: proposal.repo }} search={{ branch: proposal.branchId }}
      className="mx-3 mb-2 flex w-fit max-w-[calc(100%-1.5rem)] items-center gap-1.5 rounded text-xs font-medium text-violet-700 hover:underline dark:text-violet-300">
      <GitMerge className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">{t('branch.proposal')} </span>
      <span className="truncate">{proposal.title}</span>
      <span className="max-w-[40%] truncate text-muted-foreground">· {proposal.repo}</span>
    </Link>
  )
}

function HistoryList(props: HistoryProps) {
  const { target, dataId } = props
  const { t } = useI18n()
  const [selected, setSelected] = useState<string>()
  const load = useCallback(async (cursor: string | undefined, signal: AbortSignal) => {
    const result = await fetchRecordVersions(target, dataId, cursor, signal)
    return { current: result.current, items: result.items, next: result.nextBefore }
  }, [target, dataId])
  const pages = usePages(load)
  const page = pages.page
  if (selected) {
    return <Comparison {...props} selected={selected} onBack={() => setSelected(undefined)} />
  }
  return (
    <div className="min-h-0 overflow-y-auto px-5 pb-5">
      {page && (
        <>
          <div className="rounded-lg border border-border">
            <div className="flex items-center gap-3 px-3 py-3">
              <VersionRow item={page.current} current />
            </div>
            <VersionProposal item={page.current} org={target.org} />
          </div>
          {page.items.length === 0 && <p className="py-5 text-center text-sm text-muted-foreground">{t('recordContext.noHistory')}</p>}
          <ol className="mt-2 divide-y divide-border">
            {page.items.map((item) => (
              <li key={item.recordVersion}>
                <button type="button" className="flex w-full items-center gap-3 rounded-md px-3 py-3 hover:bg-muted/60"
                  onClick={() => setSelected(item.recordVersion)}>
                  <VersionRow item={item} />
                </button>
                <VersionProposal item={item} org={target.org} />
              </li>
            ))}
          </ol>
        </>
      )}
      <PageFooter {...pages} />
    </div>
  )
}

function Comparison({
  target, dataId, selected, onBack, properties, restoreBlocked, busy, setBusy, onRestored, onBranch,
}: HistoryProps & { selected: string; onBack: () => void }) {
  const { t } = useI18n()
  const [detail, setDetail] = useState<RecordVersionDetail>()
  const [readError, setReadError] = useState<number>()
  const [attempt, setAttempt] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const [failure, setFailure] = useState<number>()
  useEffect(() => {
    const controller = new AbortController()
    void fetchRecordVersion(target, dataId, selected, controller.signal).then((value) => {
      if (!controller.signal.aborted) setDetail(value)
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setReadError(error instanceof RecordApiError ? error.status : 0)
    })
    return () => controller.abort()
  }, [target, dataId, selected, attempt])

  function retry() {
    setDetail(undefined)
    setReadError(undefined)
    setFailure(undefined)
    setConfirm(false)
    setAttempt((previous) => previous + 1)
  }

  async function restore() {
    if (!detail || !confirm || restoreBlocked || !detail.compatible || busy || failure !== undefined) return
    setBusy(true)
    try {
      // Always guard with the revision actually compared, never one fetched silently on retry.
      const restored = await restoreRecordVersion(target, dataId, selected, detail.current.recordVersion)
      onRestored(restored)
    } catch (error) {
      setFailure(error instanceof RecordApiError ? error.status : 0)
    } finally {
      setBusy(false)
    }
  }

  const changes = detail?.properties.filter((field) => field.changed) ?? []
  const unchanged = detail?.properties.filter((field) => !field.changed) ?? []
  const titleChanged = detail && detail.version.name !== detail.current.name
  const hasChanges = titleChanged || changes.length > 0
  return (
    <>
      <div className="px-4">
        <Button variant="ghost" size="sm" onClick={onBack} disabled={busy}>
          <ChevronLeft className="size-4" aria-hidden="true" />{t('common.back')}
        </Button>
      </div>
      {readError !== undefined ? <ReadError status={readError} retry={retry} /> : !detail ? (
        <p role="status" className="pb-6 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : (
        <>
          <div className="min-h-0 space-y-4 overflow-y-auto px-5 pb-1">
            {titleChanged && (
              <Difference label={t('table.column.title')} detail={detail} before={detail.version.name} after={detail.current.name} />
            )}
            {changes.map((field) => {
              const property = properties.find((p) => p.id === field.propertyId)
              return (
                <Difference key={field.propertyId} label={field.label || field.key} detail={detail}
                  before={<StoredValue type={field.typeKey} value={field.value} property={property} names={detail.relationNames} />}
                  after={<StoredValue type={field.typeKey} value={field.currentValue} property={property} names={detail.relationNames} />} />
              )
            })}
            {!hasChanges && <p className="text-sm text-muted-foreground">{t('recordContext.same')}</p>}
            {unchanged.length > 0 && (
              <details className="space-y-3 text-sm">
                <summary className="cursor-pointer text-muted-foreground">{t('recordContext.unchanged')}</summary>
                {unchanged.map((field) => (
                  <div key={field.propertyId}>
                    <h3 className="mb-1 font-medium">{field.label || field.key}</h3>
                    <StoredValue type={field.typeKey} value={field.value} names={detail.relationNames}
                      property={properties.find((p) => p.id === field.propertyId)} />
                  </div>
                ))}
              </details>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4 text-sm">
            {failure !== undefined ? (
              <>
                <p role="alert" className="min-w-40 flex-1 text-destructive">
                  {failure === 409 ? t('recordContext.conflict') : t('recordContext.restoreFailed')}
                </p>
                <Button size="sm" variant="secondary" onClick={retry}>{t('common.refresh')}</Button>
              </>
            ) : !detail.compatible || restoreBlocked ? (
              <p role="status" className="text-muted-foreground">
                {detail.compatible ? t('recordContext.blocked') : t('recordContext.incompatible')}
              </p>
            ) : confirm ? (
              <>
                <p className="min-w-48 flex-1">{t('recordContext.confirm', { version: selected })}</p>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
                <Button size="sm" disabled={busy} onClick={() => void restore()}>
                  {busy && <RefreshCw aria-hidden="true" className="size-4 animate-spin" />}{t('common.confirm')}
                </Button>
              </>
            ) : (
              <>
                {onBranch && (
                  <Button size="sm" variant="secondary" onClick={() => onBranch(detail.version)}>
                    <GitBranch aria-hidden="true" />{t('branch.fromVersion')}
                  </Button>
                )}
                <Button size="sm" disabled={!hasChanges} onClick={() => setConfirm(true)}>{t('recordContext.restore')}</Button>
              </>
            )}
          </div>
        </>
      )}
    </>
  )
}

function Difference({ label, detail, before, after }: {
  label: string; detail: RecordVersionDetail; before: ReactNode; after: ReactNode
}) {
  const { t } = useI18n()
  return (
    <section>
      <h3 className="mb-1.5 break-words text-sm font-medium">{label}</h3>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        <div className="min-w-0 rounded-md border border-border p-3">
          <div className="mb-2"><VersionBadge version={detail.version.recordVersion} /></div>
          <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{before}</div>
        </div>
        <div className="min-w-0 rounded-md border border-primary/20 bg-primary/5 p-3">
          <div className="mb-2 flex items-center gap-2 text-xs text-primary">
            <VersionBadge version={detail.current.recordVersion} />{t('recordContext.current')}
          </div>
          <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{after}</div>
        </div>
      </div>
    </section>
  )
}

/** Render historical content as text only. In particular, past HTML, links
 * and rich text must never execute or load external resources in the dialog. */
export function StoredValue({ type, value, property, names, compact }: {
  type: string; value: unknown; property?: LibraryProperty; names: RecordVersionDetail['relationNames']; compact?: boolean
}) {
  const { t, locale } = useI18n()
  if (value == null) return <span className="italic text-muted-foreground">{t('libraryTable.emptyValue')}</span>
  if (typeof value === 'boolean') return value ? t('common.yes') : t('common.no')
  // Keep decimal strings exact, including trailing zeroes and large integers.
  const numeric = (input: unknown) => {
    const text = String(input)
    if (!/^-?\d+(?:\.\d+)?$/.test(text)) return text
    const places = text.split('.')[1]?.length ?? 0
    if (places > 100) return text
    return numberFormatter(locale, {
      minimumFractionDigits: places, maximumFractionDigits: places,
    }).format(text as `${number}`)
  }
  if (type === 'date' && typeof value === 'string') {
    const label = formatPropertyDate(value, { ...property?.meta, includeTime: isDateTimeValue(value) })
    return <time dateTime={value} title={value}>{label}</time>
  }
  if (type === 'integer' || type === 'decimal' || type === 'number') {
    return <span title={String(value)}>{numeric(value)}</span>
  }
  if (type === 'quantity' && typeof value === 'object' && 'unit' in value && 'value' in value) {
    return <span title={String(value.value)}>{numeric(value.value)} {String(value.unit)}</span>
  }
  if (type === 'select' && property && typeof value === 'string') return propertyValueText(property, { optionId: value })
  if (type === 'multi_select' && property && Array.isArray(value) && value.length) {
    return propertyValueText(property, { optionIds: value.map(String) })
  }
  if (type === 'relation' && typeof value === 'object' && 'data_ids' in value && Array.isArray(value.data_ids)) {
    if (!value.data_ids.length) return t('common.none')
    const database = 'database_id' in value && typeof value.database_id === 'string' ? value.database_id : ''
    return (
      <ul className="space-y-2">
        {value.data_ids.map(String).map((id) => {
          const name = names?.[database]?.[id]
          if (compact) {
            return (
              <li key={id}>
                <details>
                  <summary className="cursor-pointer" title={id}>
                    {typeof name === 'string' ? name || t('common.untitled') : t('repoSettings.relationUnavailable')}
                  </summary>
                  <code className="text-xs text-muted-foreground">{id}</code>
                </details>
              </li>
            )
          }
          return (
            <li key={id}>
              {typeof name === 'string' ? name || t('common.untitled') : t('repoSettings.relationUnavailable')}
              <code className="block text-xs text-muted-foreground">{id}</code>
            </li>
          )
        })}
      </ul>
    )
  }
  const raw = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (type === 'rich_text') {
    const text = richTextPlainText(raw)
    if (text && text !== raw) {
      return (
        <>
          <p>{text}</p>
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer">{t('recordContext.raw')}</summary>
            <pre className="mt-1 whitespace-pre-wrap">{raw}</pre>
          </details>
        </>
      )
    }
  }
  return <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{raw || '""'}</span>
}
