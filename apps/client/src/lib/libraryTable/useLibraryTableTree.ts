import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchLibraryRepoTreeData, type LibraryDataItem, type LibraryDataTreeRow, type LibraryProperty } from '../recordsApi'
import type { LibraryRepoTarget } from './libraryDataCrud'

interface Branch {
  items: LibraryDataTreeRow[]
  nextPage?: number
  failedPage?: number
  loadingMore?: boolean
}

export interface LibraryTableRow extends LibraryDataItem {
  hasChildren?: boolean
  children?: LibraryTableRow[]
}

export function useLibraryTableTree(
  target: LibraryRepoTarget,
  enabled: boolean,
  setProperties: (properties: LibraryProperty[]) => void,
) {
  const [branches, setBranches] = useState(new Map<string | null, Branch>())
  const [opened, setOpened] = useState(new Set<string>())
  const requests = useRef(new Map<string | null, AbortController>())

  const { rows, visibleBranches } = useMemo(() => {
    const visibleBranches: Array<string | null> = []
    // Different branches can be loaded at different revisions while a page moves.
    const seen = new Set<string>()
    function readBranch(parent: string | null): LibraryTableRow[] {
      visibleBranches.push(parent)
      return (branches.get(parent)?.items ?? []).flatMap(({ item, hasChildren }) => {
        if (seen.has(item.id)) return []
        seen.add(item.id)
        return [{
          ...item,
          hasChildren,
          children: hasChildren && opened.has(item.id) ? readBranch(item.id) : undefined,
        }]
      })
    }
    return { rows: readBranch(null), visibleBranches }
  }, [branches, opened])

  const load = useCallback((parent: string | null, page: number) => {
    if (requests.current.has(parent)) return
    const controller = new AbortController()
    requests.current.set(parent, controller)
    void fetchLibraryRepoTreeData(target, parent, page, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.properties) setProperties(result.properties)
      setBranches((current) => {
        const previous = page === 1 ? [] : current.get(parent)?.items ?? []
        const items = new Map(previous.map((row) => [row.item.id, row]))
        for (const row of result.items) items.set(row.item.id, row)
        return new Map(current).set(parent, { items: [...items.values()], nextPage: result.nextPage })
      })
    }).catch(() => {
      if (controller.signal.aborted) return
      setBranches((current) => new Map(current).set(parent, {
        items: [], ...current.get(parent), loadingMore: false, failedPage: page,
      }))
    }).finally(() => {
      if (requests.current.get(parent) === controller) requests.current.delete(parent)
    })
  }, [setProperties, target])

  useEffect(() => {
    if (!enabled) return
    for (const parent of visibleBranches) {
      if (!branches.has(parent)) load(parent, 1)
    }
  }, [branches, enabled, load, visibleBranches])

  const cancelLoads = useCallback(() => {
    for (const controller of requests.current.values()) controller.abort()
    requests.current.clear()
  }, [])
  useEffect(() => cancelLoads, [cancelLoads])

  const reset = useCallback(() => {
    cancelLoads()
    setBranches(new Map())
  }, [cancelLoads])

  const toggle = useCallback((id: string) => {
    setOpened((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const loadMore = useCallback((parent: string | null) => {
    const branch = branches.get(parent)
    const page = branch?.failedPage ?? branch?.nextPage
    if (!branch || page === undefined || requests.current.has(parent)) return
    setBranches((current) => new Map(current).set(parent, { ...branch, loadingMore: true, failedPage: undefined }))
    load(parent, page)
  }, [branches, load])

  const updateItem = useCallback((item: LibraryDataItem) => {
    setBranches((current) => {
      for (const [parent, branch] of current) {
        if (!branch.items.some((row) => row.item.id === item.id)) continue
        return new Map(current).set(parent, {
          ...branch,
          items: branch.items.map((row) => row.item.id === item.id ? { ...row, item } : row),
        })
      }
      return current
    })
  }, [])

  return { rows, branches, opened, toggle, loadMore, reset, updateItem }
}
