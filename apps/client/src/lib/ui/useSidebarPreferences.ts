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
