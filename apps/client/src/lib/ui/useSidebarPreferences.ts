import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { appKitConfig } from '../../app/kitConfig'

const prefix = appKitConfig.storage.sidebarPreferencesKeyPrefix
const unsaved = new Map<string, string>()
const emptySnapshot = () => null

function readPreference(key: string): string | null {
  const inMemory = unsaved.get(key)
  if (inMemory !== undefined) return inMemory
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function useSidebarPreference(key: string) {
  const subscribe = useCallback((notify: () => void) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) notify()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener(key, notify)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(key, notify)
    }
  }, [key])
  const getSnapshot = useCallback(() => readPreference(key), [key])
  const value = useSyncExternalStore(subscribe, getSnapshot, emptySnapshot)
  const update = useCallback((change: (current: string | null) => string) => {
    const current = readPreference(key)
    const next = change(current)
    if (next === current) return
    try {
      window.localStorage.setItem(key, next)
      unsaved.delete(key)
    } catch {
      // The desktop sidebar and the mobile drawer still share an in-memory preference.
      unsaved.set(key, next)
    }
    window.dispatchEvent(new Event(key))
  }, [key])
  return [value, update] as const
}

export function useSidebarPinned(viewerId: string | undefined) {
  const [value, update] = useSidebarPreference(`${prefix}:pinned:${JSON.stringify(viewerId ?? null)}`)
  const setPinned = useCallback((pinned: boolean) => update(() => String(pinned)), [update])
  return [value !== 'false', setPinned] as const
}

interface TreeExpansion {
  open?: boolean
  openedPageIds: string[]
}

interface SidebarOrderPage {
  id: string
  createdAt?: string
}

function parseTreeExpansion(value: string | null): TreeExpansion {
  try {
    const stored = JSON.parse(value ?? 'null') as { open?: unknown; openedPageIds?: unknown } | null
    return {
      open: typeof stored?.open === 'boolean' ? stored.open : undefined,
      openedPageIds: Array.isArray(stored?.openedPageIds)
        ? stored.openedPageIds.filter((id): id is string => typeof id === 'string')
        : [],
    }
  } catch {
    return { openedPageIds: [] }
  }
}

function parseTreeOrders(value: string | null): Record<string, string[]> {
  try {
    const stored = JSON.parse(value ?? 'null') as Record<string, unknown> | null
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
    const orders: Record<string, string[]> = {}
    for (const [key, ids] of Object.entries(stored)) {
      if (Array.isArray(ids)) orders[key] = ids.filter((id): id is string => typeof id === 'string')
    }
    return orders
  } catch {
    return {}
  }
}

const treeOrderKey = (parentId: string | null | undefined) => JSON.stringify(parentId ?? null)

export function useSidebarTreeOrder({ viewerId, operatorId, databaseId, org, repo }: {
  viewerId?: string
  operatorId?: string
  databaseId?: string
  org: string
  repo: string
}) {
  const identity = JSON.stringify([viewerId ?? null, operatorId ?? null, databaseId || [org, repo]])
  const [value, update] = useSidebarPreference(`${prefix}:tree-order:${identity}`)
  const orders = useMemo(() => parseTreeOrders(value), [value])

  const sortPages = useCallback(<T extends SidebarOrderPage>(parentId: string | null | undefined, items: T[]) => {
    const positions = new Map((orders[treeOrderKey(parentId)] ?? []).map((id, index) => [id, index]))
    const dated = items.map((item, index) => ({
      item,
      index,
      position: positions.get(item.id),
      createdAt: item.createdAt ? Date.parse(item.createdAt) : Number.NaN,
    }))
    const byDate = (left: typeof dated[number], right: typeof dated[number]) => {
      if (Number.isFinite(left.createdAt) && Number.isFinite(right.createdAt) && left.createdAt !== right.createdAt) {
        return left.createdAt - right.createdAt
      }
      return left.index - right.index
    }
    const manuallyOrdered = dated.filter((entry) => entry.position !== undefined)
      .sort((left, right) => (left.position ?? 0) - (right.position ?? 0))
    const notYetOrdered = dated.filter((entry) => entry.position === undefined).sort(byDate)
    if (manuallyOrdered.length === 0) return notYetOrdered.map(({ item }) => item)

    const manualDates = manuallyOrdered.map(({ createdAt }) => createdAt).filter(Number.isFinite)
    if (manualDates.length === 0) {
      return [...manuallyOrdered, ...notYetOrdered].map(({ item }) => item)
    }
    const oldestManualDate = manualDates.reduce((oldest, createdAt) => Math.min(oldest, createdAt), Number.POSITIVE_INFINITY)
    const isOlder = ({ createdAt }: typeof dated[number]) => Number.isFinite(createdAt) && createdAt < oldestManualDate
    const older = notYetOrdered.filter(isOlder)
    const remaining = notYetOrdered.filter((entry) => !isOlder(entry))
    return [...older, ...manuallyOrdered, ...remaining].map(({ item }) => item)
  }, [orders])

  const reorderPages = useCallback((
    parentId: string | null | undefined,
    sourceId: string,
    targetId: string,
    after: boolean,
    siblingIds: string[],
  ) => update((current) => {
    const currentOrders = parseTreeOrders(current)
    const key = treeOrderKey(parentId)
    const knownIds = currentOrders[key] ?? []
    const ids = [...new Set([...knownIds, ...siblingIds])]
    const next = ids.filter((id) => id !== sourceId)
    const targetIndex = next.indexOf(targetId)
    if (targetIndex < 0 || sourceId === targetId) return current ?? JSON.stringify(currentOrders)
    next.splice(targetIndex + (after ? 1 : 0), 0, sourceId)
    return JSON.stringify({ ...currentOrders, [key]: next })
  }), [update])

  return { sortPages, reorderPages }
}

export function useSidebarTreeExpansion({ viewerId, operatorId, databaseId, org, repo }: {
  viewerId?: string
  operatorId?: string
  databaseId?: string
  org: string
  repo: string
}) {
  const identity = JSON.stringify([viewerId ?? null, operatorId ?? null, databaseId || [org, repo]])
  const [value, update] = useSidebarPreference(`${prefix}:tree:${identity}`)
  const { open, opened } = useMemo(() => {
    const expansion = parseTreeExpansion(value)
    return { open: expansion.open, opened: new Set(expansion.openedPageIds) }
  }, [value])
  return {
    open,
    opened,
    toggleRepository: () => update((current) => {
      const expansion = parseTreeExpansion(current)
      return JSON.stringify({ ...expansion, open: !expansion.open })
    }),
    updatePage: (id: string, action: 'toggle' | 'open') => update((current) => {
      const expansion = parseTreeExpansion(current)
      const openedPageIds = new Set(expansion.openedPageIds)
      if (action === 'toggle' && openedPageIds.has(id)) openedPageIds.delete(id)
      else openedPageIds.add(id)
      return JSON.stringify({ ...expansion, openedPageIds: [...openedPageIds] })
    }),
  }
}
