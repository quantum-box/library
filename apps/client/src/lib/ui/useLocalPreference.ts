import { useCallback, useSyncExternalStore } from 'react'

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

export function useLocalPreference(key: string) {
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
      // Keep the preference in memory if storage is unavailable.
      unsaved.set(key, next)
    }
    window.dispatchEvent(new Event(key))
  }, [key])
  return [value, update] as const
}
