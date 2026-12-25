import { getRepositoryDatabaseId } from '../lib/libraryTable/repositoryDatabaseId'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { WorkflowView } from './WorkflowView'
import {
  fetchLibraryDataDetail, fetchLibraryRepoTableData, libraryDataToRecord, libraryPageSize,
  type LibraryRepoTableData,
} from '../lib/recordsApi'
import { addLibraryData, updateLibraryData, type LibraryRepoTarget } from '../lib/libraryTable/libraryDataCrud'
import {
  peekRepoTable,
  readRepoTable,
  rememberRepoTable,
  type CachedRepoTable,
} from '../lib/libraryReadCache'
import { useI18n } from '../i18n'
import type { DatabaseRecord } from '../data/mock'
import type { SharedViewCanvas } from '../lib/databaseViews/types'

/** Repository data stays authoritative; canvas settings only select how it is shown. */
export function RepositoryWorkflowView({ databaseId, target, onOpenRecord, onRecordSaved, sharedCanvas, onSharedCanvasChange }: {
  databaseId: string
  sharedCanvas?: SharedViewCanvas | null
  onSharedCanvasChange?: (canvas: SharedViewCanvas) => void
  target: LibraryRepoTarget
  onOpenRecord: (record: DatabaseRecord) => void
  onRecordSaved: (record: DatabaseRecord) => void
}) {
  const { t } = useI18n()
  const cacheTarget = useMemo(
    () => ({ org: target.org, repo: target.repo, databaseId }),
    [databaseId, target.org, target.repo],
  )
  const cacheKey = `${databaseId}:${target.org}/${target.repo}`
  const [tableState, setTableState] = useState(() => ({
    key: cacheKey,
    value: workflowTableFromCache(peekRepoTable(cacheTarget), target),
  }))
  const table = tableState.key === cacheKey ? tableState.value : null
  const setTable = useCallback((next: LibraryRepoTableData | null | ((current: LibraryRepoTableData | null) => LibraryRepoTableData | null)) => {
    setTableState((current) => {
      const currentValue = current.key === cacheKey ? current.value : null
      return {
        key: cacheKey,
        value: typeof next === 'function' ? next(currentValue) : next,
      }
    })
  }, [cacheKey])
  useEffect(() => {
    if (table) rememberRepoTable(cacheTarget, cacheTable(table))
  }, [cacheTarget, table])
  const [error, setError] = useState(false)
  const [creationError, setCreationError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    let cancelled = false
    setError(false)
    let apiAnswered = false
    const cached = peekRepoTable(cacheTarget)
    if (cached) setTable(workflowTableFromCache(cached, target))
    else setTable(null)
    setLoading(true)
    void readRepoTable(cacheTarget).then((remembered) => {
      if (cancelled || apiAnswered || !remembered) return
      setTable(workflowTableFromCache(remembered, target))
    })
    void fetchLibraryRepoTableData(target).then((result) => {
      apiAnswered = true
      if (!cancelled) {
        setTable(result)
        rememberRepoTable(cacheTarget, cacheTable(result))
      }
    }).catch(() => { if (!cancelled) setError(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true; active.current = false }
  }, [cacheTarget, reload, setTable, target])

  const loadMore = async () => {
    if (loading || !table?.nextPage) return
    setLoading(true)
    setError(false)
    try {
      const result = await fetchLibraryRepoTableData(target, table.nextPage)
      if (active.current) setTable((current) => current ? {
        ...result, items: [...new Map([...current.items, ...result.items].map((item) => [item.id, item])).values()],
      } : result)
    } catch { if (active.current) setError(true) }
    finally { if (active.current) setLoading(false) }
  }
  const asRecord = useCallback((item: LibraryRepoTableData['items'][number]) =>
    libraryDataToRecord(item, table?.properties ?? [], table?.repoName ?? target.repo, {
      orgUsername: target.org, repoUsername: target.repo, operatorId: target.operatorId,
    }), [table?.properties, table?.repoName, target])
  const records = useMemo(() => table?.items.map(asRecord) ?? [], [table?.items, asRecord])

  const databaseIdForRelations = table?.databaseId ?? getRepositoryDatabaseId({ id: table?.repoId ?? '' })

  const changeRelation = async (propertyId: string, source: string, destination: string, remove: boolean) => {
    const property = table?.properties.find((candidate) => candidate.id === propertyId)
    if (!property || (property.typ !== 'Relation' && property.typ !== 'Parent') ||
      !property.meta?.databaseId || property.meta.databaseId !== databaseIdForRelations) {
      throw new Error('Invalid relation')
    }
    const isParent = property.typ === 'Parent'
    const [recordId, targetId] = isParent ? [destination, source] : [source, destination]
    const currentItem = table?.items.find((candidate) => candidate.id === recordId)
    const currentProperty = currentItem?.propertyData.find((entry) => entry.propertyId === propertyId)
    const currentIds = currentProperty?.value.dataIds ?? []
    const nextIds = remove
      ? currentIds.filter((id) => id !== targetId)
      : isParent ? [targetId] : [...new Set([...currentIds, targetId])]
    const optimisticItem = currentItem && JSON.stringify(currentIds) !== JSON.stringify(nextIds)
      ? {
          ...currentItem,
          propertyData: [
            ...currentItem.propertyData.filter((entry) => entry.propertyId !== propertyId),
            {
              propertyId,
              value: {
                ...currentProperty?.value,
                dataIds: nextIds,
                databaseId: property.meta.databaseId,
              },
            },
          ],
        }
      : null
    if (optimisticItem) {
      setTable((current) => current ? {
        ...current,
        items: current.items.map((entry) => entry.id === recordId ? optimisticItem : entry),
      } : current)
    }
    // Read the latest record, then patch only this Relation. Never resubmit preview bodies.
    try {
      const { item } = await fetchLibraryDataDetail(recordId, target)
      const previous = item.propertyData.find((entry) => entry.propertyId === propertyId)?.value.dataIds ?? []
      if (remove && !previous.includes(targetId)) {
        if (active.current) {
          setTable((current) => current ? {
            ...current,
            items: current.items.map((entry) => entry.id === item.id ? item : entry),
          } : current)
        }
        return
      }
      const dataIds = remove ? previous.filter((id) => id !== targetId)
        : isParent ? [targetId] : [...new Set([...previous, targetId])]
      const saved = await updateLibraryData(target, [property], {
        ...item, propertyData: [{ propertyId, value: { dataIds, databaseId: property.meta.databaseId } }],
      })
      if (active.current) {
        setTable((current) => current ? { ...current, items: current.items.map((entry) => entry.id === saved.id ? saved : entry) } : current)
        onRecordSaved(asRecord(saved))
      }
    } catch (error) {
      if (active.current && currentItem) {
        setTable((current) => current ? {
          ...current,
          items: current.items.map((entry) => entry.id === currentItem.id ? currentItem : entry),
        } : current)
      }
      throw error
    }
  }
  /** Read the latest record, then patch only this Select property. */
  const changeOption = async (recordId: string, propertyId: string, optionId: string) => {
    const property = table?.properties.find((candidate) => candidate.id === propertyId)
    if (!property || property.typ !== 'Select' || !property.meta?.options?.some((option) => option.id === optionId)) {
      throw new Error('Invalid option')
    }
    const currentItem = table?.items.find((candidate) => candidate.id === recordId)
    const withOption = (item: LibraryRepoTableData['items'][number]) => ({
      ...item,
      propertyData: [
        ...item.propertyData.filter((entry) => entry.propertyId !== propertyId),
        { propertyId, value: { optionId } },
      ],
    })
    if (currentItem) {
      setTable((current) => current ? {
        ...current,
        items: current.items.map((entry) => entry.id === recordId ? withOption(entry) : entry),
      } : current)
    }
    try {
      const { item } = await fetchLibraryDataDetail(recordId, target)
      const saved = await updateLibraryData(target, [property], {
        ...item, propertyData: [{ propertyId, value: { optionId } }],
      })
      if (active.current) {
        setTable((current) => current ? { ...current, items: current.items.map((entry) => entry.id === saved.id ? saved : entry) } : current)
        onRecordSaved(asRecord(saved))
      }
    } catch (error) {
      if (active.current && currentItem) {
        setTable((current) => current ? {
          ...current,
          items: current.items.map((entry) => entry.id === currentItem.id ? currentItem : entry),
        } : current)
      }
      throw error
    }
  }
  const createRecord = async (name: string, parentId?: string, relationPropertyId?: string) => {
    if (!table) throw new Error('Repository is not loaded')
    setCreationError(false)
    const property = table.properties.find((candidate) => candidate.id === relationPropertyId)
    const parent = parentId && property?.typ === 'Parent'
      ? [{ propertyId: property.id, value: { dataIds: [parentId] } }]
      : undefined
    const item = await addLibraryData(target, table.properties, { name, ...(parent ? { propertyData: parent } : {}) })
    if (active.current) {
      setTable((current) => current ? { ...current, items: [...current.items, item] } : current)
      onRecordSaved(asRecord(item))
    }
    if (parentId && property?.typ === 'Relation') {
      try { await changeRelation(property.id, parentId, item.id, false) }
      catch {
        // The created record is retained and visible; only its connection failed.
        if (active.current) setCreationError(true)
      }
    }
    return asRecord(item)
  }

  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex items-center justify-end px-3 py-1"><button type="button" disabled={loading} className="text-xs text-muted" onClick={() => setReload((value) => value + 1)}>{t('common.refresh')}</button></div>
    {creationError && <div role="alert" className="px-3 py-2 text-xs text-red-500">{t('workflow.createdUnlinked')}</div>}
    {(error || loading || table?.hasMore) && <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted" role="status">
      {error ? t('workflow.loadFailed') : loading ? t('common.loading') : t('workflow.partialData')}
      {error && <button type="button" onClick={() => setReload((value) => value + 1)}>{t('workflow.retry')}</button>}
      {table?.hasMore && !error && <button type="button" disabled={loading} onClick={() => void loadMore()}>{t('workflow.loadMore')}</button>}
    </div>}
    {table && <div className="min-h-0 flex-1"><WorkflowView
      sharedCanvas={sharedCanvas} onSharedCanvasChange={onSharedCanvasChange}
      databaseId={databaseId} records={records} properties={table.properties} items={table.items}
      repositoryId={databaseIdForRelations} onOpenRecord={onOpenRecord}
      onChangeRelation={changeRelation} onCreateRecord={createRecord}
      onChangeOption={changeOption} itemsComplete={!table.hasMore}
    /></div>}
  </div>
}

function workflowTableFromCache(
  cached: CachedRepoTable | null,
  target: LibraryRepoTarget,
): LibraryRepoTableData | null {
  if (!cached) return null
  return {
    items: cached.items,
    properties: cached.properties,
    repoName: cached.repoName ?? target.repoName ?? target.repo,
    ...(cached.repoId ? { repoId: cached.repoId } : {}),
    ...(cached.databaseId ? { databaseId: cached.databaseId } : {}),
    hasMore: cached.nextPage !== null,
    ...(cached.nextPage === null ? {} : { nextPage: cached.nextPage }),
    ...(cached.totalItems === null ? {} : { totalItems: cached.totalItems }),
  }
}

function cacheTable(table: LibraryRepoTableData): CachedRepoTable {
  return {
    items: table.items.slice(0, libraryPageSize()),
    properties: table.properties,
    nextPage: table.nextPage ?? null,
    totalItems: table.totalItems ?? null,
    ...(table.repoId ? { repoId: table.repoId } : {}),
    ...(table.databaseId ? { databaseId: table.databaseId } : {}),
    repoName: table.repoName,
  }
}
