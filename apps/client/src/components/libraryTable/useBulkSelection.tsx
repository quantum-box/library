import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@tachyon-sdk/native-ui'
import { ListChecks } from 'lucide-react'
import { useI18n } from '../../i18n'
import { loadStoredAuthIdentity } from '../../lib/auth'
import { editSelected, selectionRange, selectLoaded, type BatchResult } from '../../lib/libraryTable/bulkEdit'
import type { LibraryProperty, LibraryDataItem, LibraryPropertyDataValue } from '../../lib/recordsApi'

type Row = LibraryDataItem
interface Options {
  repository: string
  scope: string
  locked: boolean
  eligible: (item: Row) => boolean
  write: (patch: Row) => Promise<Row>
  onFinish: (saved: Row[]) => void
}

export function useBulkSelection({ repository, scope, locked, eligible, write, onFinish }: Options) {
  const { t } = useI18n()
  const [selection, setSelection] = useState<Map<string, Row>>()
  const [progress, setProgress] = useState<number>()
  const [report, setReport] = useState<BatchResult>()
  const anchor = useRef<string | undefined>(undefined)
  const rows = useRef<Row[]>([])
  const active = useRef<AbortController | undefined>(undefined)
  const busy = progress !== undefined
  const close = useCallback(() => {
    active.current?.abort()
    active.current = undefined
    anchor.current = undefined
    setProgress(undefined)
    setSelection(undefined)
    setReport(undefined)
  }, [])
  const [selectedScope, setScope] = useState(scope)
  if (selectedScope !== scope) {
    setScope(scope)
    setSelection(undefined)
    setProgress(undefined)
    setReport(undefined)
  }
  // A filter/view switch cancels scheduling, not a server acknowledgement.
  // Reconcile against the current listing, never the old query or login.
  const finish = useRef(onFinish)
  const epoch = useRef<symbol | null>(null)
  useLayoutEffect(() => { finish.current = onFinish }, [onFinish])
  useLayoutEffect(() => {
    epoch.current = Symbol()
    let user = loadStoredAuthIdentity()?.userId
    const invalidate = (event: Event) => {
      const next = loadStoredAuthIdentity()?.userId
      if (user === next && (event.type === 'storage' ||
        (event instanceof CustomEvent && event.detail?.reason === 'refreshed'))) return
      user = next
      epoch.current = Symbol()
      close()
    }
    window.addEventListener('library-auth-change', invalidate)
    window.addEventListener('storage', invalidate)
    return () => {
      epoch.current = null
      window.removeEventListener('library-auth-change', invalidate)
      window.removeEventListener('storage', invalidate)
    }
  }, [close, repository])
  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = undefined
    anchor.current = undefined
  }, [scope, repository])
  const renderCheckbox = useCallback((row: Row) => selection && (
    <input type="checkbox" aria-label={t('bulk.select', { name: row.name })}
      checked={selection.has(row.id)} disabled={busy || locked || !row.recordVersion || !eligible(row)}
      className="relative z-20 mx-1 size-4 shrink-0 cursor-pointer accent-primary disabled:opacity-40"
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        const from = (e.nativeEvent as MouseEvent).shiftKey ? anchor.current : undefined
        setSelection(selectionRange(rows.current.filter(eligible), selection, row.id, e.target.checked, from))
        anchor.current = row.id
        setReport(undefined)
      }} />
  ), [busy, eligible, locked, selection, t])
  async function submit(field: LibraryProperty, value: LibraryPropertyDataValue) {
    if (active.current || !selection?.size || locked) return
    const controller = new AbortController()
    const owner = epoch.current
    active.current = controller
    setProgress(0)
    setReport(undefined)
    const result = await editSelected([...selection.values()], field, value, write,
      (row) => eligible(row) && rows.current.some((r) => r.id === row.id && r.recordVersion === row.recordVersion),
      controller.signal,
      (n) => { if (active.current === controller) setProgress(n) })
    if (owner !== epoch.current) return
    if (active.current !== controller) {
      if (result.saved.length) finish.current(result.saved)
      return
    }
    active.current = undefined
    setProgress(undefined)
    anchor.current = undefined
    setSelection(new Map())
    setReport(result)
    finish.current(result.saved)
  }
  const toggle = (
    <Button type="button" size="icon" variant={selection ? 'secondary' : 'ghost'}
      disabled={busy || (!selection && locked)} aria-pressed={Boolean(selection)} className="size-8 shrink-0"
      onClick={() => selection ? close() : setSelection(new Map())} aria-label={t('bulk.title')} title={t('bulk.title')}>
      <ListChecks className="size-4" aria-hidden />
    </Button>
  )
  return {
    busy, locked, selection, progress, report, renderCheckbox, toggle, rows, submit, close,
    stop: () => active.current?.abort(),
    select: (all: Row[]) => {
      anchor.current = undefined
      setReport(undefined)
      setSelection(selectLoaded(all.filter(eligible), selection))
    },
  }
}
