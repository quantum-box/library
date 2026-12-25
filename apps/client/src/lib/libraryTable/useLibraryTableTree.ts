import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchLibraryRepoTreeData, libraryPageSize, type LibraryDataItem, type LibraryDataTreeRow, type LibraryProperty } from '../recordsApi'
import {
  peekRepoTreeBranch,
  readRepoTreeBranch,
  rememberRepoTreeBranch,
  type ReadCacheRepository,
} from '../libraryReadCache'
import { selectLibraryDataParent } from './childData'
import type { LibraryRepoTarget } from './libraryDataCrud'

interface Branch {
  items: LibraryDataTreeRow[]
  nextPage?: number
  failedPage?: number
  loadingMore?: boolean
  cached?: boolean
}

export type BranchMap = Map<string | null, Branch>

function branchesWithCachedFlatRoot(
  branches: BranchMap,
  enabled: boolean,
  cachedItems: LibraryDataItem[],
  properties: LibraryProperty[],
): BranchMap {
  if (!enabled || branches.has(null) || cachedItems.length === 0) return branches
  const roots = cachedItems
    .filter((item) => !selectLibraryDataParent(item, properties))
    // The flat cache cannot say whether a root has children. Treat it as
    // expandable until the tree endpoint refreshes this branch.
    .map((item) => ({ item, hasChildren: true }))
  return roots.length > 0
    ? new Map(branches).set(null, { items: roots, cached: true })
    : branches
}

export interface LibraryTableRow extends LibraryDataItem {
  hasChildren?: boolean
  children?: LibraryTableRow[]
}

export function useLibraryTableTree(
  target: LibraryRepoTarget & ReadCacheRepository,
  enabled: boolean,
  setProperties: (properties: LibraryProperty[]) => void,
  cachedItems: LibraryDataItem[],
  properties: LibraryProperty[],
  initialOpened?: Set<string>,
  viewId?: string,
) {
  const [storedBranches, setStoredBranches] = useState<BranchMap>(() => {
    const root = peekRepoTreeBranch(target, null)
    return root
      ? new Map<string | null, Branch>([[null, {
          items: root.items,
          ...(root.nextPage === null ? {} : { nextPage: root.nextPage }),
          cached: true,
        }]])
      : new Map<string | null, Branch>()
  })
  const branches = useMemo(
    () => branchesWithCachedFlatRoot(storedBranches, enabled, cachedItems, properties),
    [cachedItems, enabled, properties, storedBranches],
  )
  const setBranches = useCallback((update: BranchMap | ((current: BranchMap) => BranchMap)) => {
    setStoredBranches((current) => {
      const currentWithCache = branchesWithCachedFlatRoot(current, enabled, cachedItems, properties)
      return typeof update === 'function' ? update(currentWithCache) : update
    })
  }, [cachedItems, enabled, properties])
  const [openingView, setOpeningView] = useState(viewId)
  const [opened, setOpened] = useState(() => initialOpened ?? new Set<string>())
  if (openingView !== viewId) {
    setOpeningView(viewId)
    setOpened(initialOpened ?? new Set<string>())
  }
  const requests = useRef(new Map<string | null, AbortController>())
  const optimisticItems = useRef(new Map<string, LibraryDataItem>())
  const deletedItems = useRef(new Set<string>())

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
    let networkAnswered = false
    if (page === 1) {
      void readRepoTreeBranch(target, parent).then((cached) => {
        if (!cached || controller.signal.aborted || networkAnswered) return
        setBranches((current) => {
          const existing = current.get(parent)
          if (existing?.cached) return current
          if (existing && existing.failedPage === undefined) return current
          const items = new Map<string, LibraryDataTreeRow>()
          for (const row of cached.items) {
            if (deletedItems.current.has(row.item.id)) continue
            const item = optimisticItems.current.get(row.item.id)
            items.set(row.item.id, item ? { ...row, item } : row)
          }
          for (const row of existing?.items ?? []) {
            const item = optimisticItems.current.get(row.item.id)
            if (item && !items.has(row.item.id)) items.set(row.item.id, { ...row, item })
          }
          return new Map(current).set(parent, {
            items: [...items.values()],
            ...(cached.nextPage === null ? {} : { nextPage: cached.nextPage }),
            ...(existing?.failedPage === undefined ? {} : { failedPage: existing.failedPage }),
            cached: existing?.failedPage === undefined,
          })
        })
        if (cached.properties.length > 0) setProperties(cached.properties)
      })
    }
    void fetchLibraryRepoTreeData(target, parent, page, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      networkAnswered = true
      if (result.properties) setProperties(result.properties)
      setBranches((current) => {
        const previous = page === 1
          ? (current.get(parent)?.items ?? []).filter((row) => optimisticItems.current.has(row.item.id))
          : current.get(parent)?.items ?? []
        const items = new Map(previous.map((row) => [row.item.id, row]))
        for (const row of result.items) {
          if (deletedItems.current.has(row.item.id)) continue
          const item = optimisticItems.current.get(row.item.id)
          items.set(row.item.id, item ? { ...row, item } : row)
        }
        return new Map(current).set(parent, {
          items: [...items.values()],
          nextPage: result.nextPage,
          cached: false,
        })
      })
    }).catch(() => {
      if (controller.signal.aborted) return
      setBranches((current) => new Map(current).set(parent, {
        ...(current.get(parent) ?? { items: [] }),
        loadingMore: false,
        failedPage: page,
        cached: false,
      }))
    }).finally(() => {
      if (requests.current.get(parent) === controller) requests.current.delete(parent)
    })
  }, [setBranches, setProperties, target])

  useEffect(() => {
    if (!enabled || properties.length === 0) return
    for (const [parent, branch] of branches) {
      if (branch.items.length === 0 && branch.nextPage === undefined) continue
      const pageSize = libraryPageSize()
      const cachedItems = branch.items.slice(0, pageSize)
      rememberRepoTreeBranch(target, parent, {
        items: cachedItems,
        properties,
        nextPage: branch.items.length > pageSize ? 2 : branch.nextPage ?? null,
      })
    }
  }, [branches, enabled, properties, target])

  useEffect(() => {
    if (!enabled) return
    for (const parent of visibleBranches) {
      const branch = branches.get(parent)
      if (!branch || branch.cached) load(parent, 1)
    }
  }, [branches, enabled, load, visibleBranches])

  const cancelLoads = useCallback(() => {
    for (const controller of requests.current.values()) controller.abort()
    requests.current.clear()
  }, [])

  useEffect(() => cancelLoads, [cancelLoads])

  const reset = useCallback(() => {
    cancelLoads()
    optimisticItems.current.clear()
    deletedItems.current.clear()
    setBranches(new Map())
  }, [cancelLoads, setBranches])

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
  }, [branches, load, setBranches])

  const updateItem = useCallback((item: LibraryDataItem) => {
    optimisticItems.current.set(item.id, item)
    deletedItems.current.delete(item.id)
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
  }, [setBranches])

  const insertRootItem = useCallback((item: LibraryDataItem, append = false) => {
    optimisticItems.current.set(item.id, item)
    deletedItems.current.delete(item.id)
    setBranches((current) => {
      const root = current.get(null) ?? { items: [] }
      if (root.items.some((row) => row.item.id === item.id)) return current
      const row = { item, hasChildren: false }
      return new Map(current).set(null, {
        ...root,
        items: append ? [...root.items, row] : [row, ...root.items],
      })
    })
  }, [setBranches])

  const replaceItem = useCallback((previousId: string, item: LibraryDataItem) => {
    optimisticItems.current.delete(previousId)
    deletedItems.current.delete(previousId)
    optimisticItems.current.set(item.id, item)
    deletedItems.current.delete(item.id)
    setBranches((current) => {
      let changed = false
      const next = new Map(current)
      for (const [parent, branch] of current) {
        if (!branch.items.some((row) => row.item.id === previousId)) continue
        next.set(parent, {
          ...branch,
          items: branch.items.map((row) => row.item.id === previousId
            ? { ...row, item }
            : row),
        })
        changed = true
      }
      return changed ? next : current
    })
  }, [setBranches])

  const removeItem = useCallback((itemId: string) => {
    optimisticItems.current.delete(itemId)
    deletedItems.current.add(itemId)
    setBranches((current) => {
      let changed = false
      const next = new Map(current)
      for (const [parent, branch] of current) {
        if (!branch.items.some((row) => row.item.id === itemId)) continue
        next.set(parent, {
          ...branch,
          items: branch.items.filter((row) => row.item.id !== itemId),
        })
        changed = true
      }
      return changed ? next : current
    })
  }, [setBranches])

  const restoreItem = useCallback((item: LibraryDataItem) => {
    deletedItems.current.delete(item.id)
    optimisticItems.current.set(item.id, item)
    const parent = selectLibraryDataParent(item, properties)?.id ?? null
    setBranches((current) => {
      const branch = current.get(parent)
      if (!branch) return current
      const exists = branch.items.some((row) => row.item.id === item.id)
      const items = exists
        ? branch.items.map((row) => row.item.id === item.id ? { ...row, item } : row)
        : [{ item, hasChildren: false }, ...branch.items]
      return new Map(current).set(parent, { ...branch, items })
    })
  }, [properties, setBranches])

  return {
    rows,
    branches,
    opened,
    toggle,
    loadMore,
    reset,
    updateItem,
    insertRootItem,
    replaceItem,
    removeItem,
    restoreItem,
  }
}
