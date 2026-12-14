import { useEffect, useState } from 'react'
import { Button, Input } from '@tachyon-sdk/native-ui'
import { FilePlus2, Plus } from 'lucide-react'
import { useI18n } from '../../i18n'
import { fetchLibraryRepoTableData, fetchLibraryRepositories, type LibraryDataItem } from '../../lib/recordsApi'
import type { LibraryRepoTarget } from '../../lib/libraryTable/libraryDataCrud'
import type { BranchDetail, RecordEdit } from '../../lib/recordBranches'

interface Props {
  target: LibraryRepoTarget
  detail: BranchDetail
  busy: boolean
  onPick: (input: RecordEdit) => void
  onCancel: () => void
}

type Row = Pick<LibraryDataItem, 'id' | 'name' | 'recordVersion'>

export function RecordPicker({ target, detail, busy, onPick, onCancel }: Props) {
  const { t, locale } = useI18n()
  const [repo, setRepo] = useState(target.repo)
  const [options, setOptions] = useState<LibraryRepoTarget[]>([target])
  const [page, setPage] = useState(1)
  const [next, setNext] = useState<number>()
  const [records, setRecords] = useState<Row[]>([])
  const [text, setText] = useState('')
  const [newName, setNewName] = useState('')
  const [state, setState] = useState<'loading' | 'failed' | 'ready'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [discoveryFailed, setDiscoveryFailed] = useState(false)
  const [discovery, setDiscovery] = useState(0)

  useEffect(() => {
    let active = true
    void fetchLibraryRepositories().then((repos) => {
      if (!active) return
      const available = new Map([[target.repo, target]])
      for (const item of repos) {
        if (item.orgUsername?.toLowerCase() !== target.org.toLowerCase()) continue
        if (item.operatorId && target.operatorId && target.operatorId !== item.operatorId) continue
        if (item.backendKind && item.backendKind !== 'DATABASE') continue
        available.set(item.username, {
          org: target.org, repo: item.username, repoName: item.name, operatorId: item.operatorId ?? target.operatorId,
        })
      }
      setOptions(Array.from(available.values()))
    }).catch(() => { if (active) setDiscoveryFailed(true) })
    return () => { active = false }
  }, [discovery, target])

  useEffect(() => {
    let active = true
    void fetchLibraryRepoTableData({ org: target.org, operatorId: target.operatorId, repo }, page).then((result) => {
      if (!active) return
      setRecords((previous) => page === 1 ? result.items : [...new Map([...previous, ...result.items].map((r) => [r.id, r])).values()])
      setNext(result.hasMore ? result.nextPage : undefined)
      setState('ready')
    }).catch(() => { if (active) setState('failed') })
    return () => { active = false }
  }, [page, repo, target.org, target.operatorId, attempt])

  const existing = new Set(detail.records.filter((r) => r.repo === repo).map((r) => r.dataId))
  const visible = records.filter((row) => !existing.has(row.id)
    && `${row.name} ${row.id}`.toLocaleLowerCase(locale).includes(text.trim().toLocaleLowerCase(locale)))
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-5 px-5 py-5 text-sm">
        <label className="block space-y-1.5">
          <span className="font-medium">{t('branch.repository')}</span>
          <select value={repo} className="w-full rounded-md border border-input bg-background p-2" disabled={busy}
            onChange={(event) => {
              setState('loading')
              setText('')
              setRecords([])
              setNext(undefined)
              setPage(1)
              setRepo(event.target.value)
            }}>
            {options.map((option) => <option key={option.repo} value={option.repo}>{option.repoName || option.repo}</option>)}
          </select>
        </label>
        {discoveryFailed && (
          <Button size="sm" variant="secondary" onClick={() => { setDiscoveryFailed(false); setDiscovery(discovery + 1) }}>
            {t('branch.repository')} · {t('common.retry')}
          </Button>
        )}
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault()
          if (newName.trim() && !busy) onPick({ operation: 'edit', repo, name: newName })
        }}>
          <label className="block space-y-1.5">
            <span className="font-medium">{t('branch.newRecord')}</span>
            <Input maxLength={255} required value={newName} disabled={busy} onChange={(e) => setNewName(e.target.value)} />
          </label>
          <Button type="submit" variant="primary" disabled={!newName.trim() || busy}>
            <FilePlus2 aria-hidden="true" />{t('branch.createRecord')}
          </Button>
        </form>
        <div className="space-y-2 border-t border-border pt-4">
          <label className="block space-y-1.5">
            <span className="font-medium">{t('branch.existing')}</span>
            <Input type="search" placeholder={t('common.search')} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="divide-y divide-border">
            {visible.map((row) => (
              <button key={row.id} type="button" disabled={busy}
                className="flex w-full items-center gap-2 rounded-md px-2 py-2.5 text-left transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onPick({ operation: 'edit', repo, dataId: row.id, baseVersion: row.recordVersion })}>
                <span className="flex-1 truncate">{row.name || t('common.untitled')}</span>
                {row.recordVersion && <span className="text-xs text-muted-foreground">{t('recordContext.version', { version: row.recordVersion })}</span>}
                <Plus aria-hidden="true" className="size-4 text-muted-foreground" />
              </button>
            ))}
          </div>
          {state === 'loading' ? <p role="status">{t('common.loading')}</p> : state === 'failed' ? (
            <Button variant="secondary" size="sm" onClick={() => { setState('loading'); setAttempt(attempt + 1) }}>{t('common.retry')}</Button>
          ) : next ? (
            <Button variant="secondary" size="sm" onClick={() => { setState('loading'); setPage(next) }}>{t('libraryTable.loadMore')}</Button>
          ) : visible.length === 0 && <p className="text-muted-foreground">{t('branch.noRecords')}</p>}
        </div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </div>
  )
}
