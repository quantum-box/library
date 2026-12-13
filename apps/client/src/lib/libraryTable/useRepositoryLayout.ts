import { useCallback, useMemo, useState, type SetStateAction } from 'react'
import type { SortingState } from '@tanstack/react-table'
import type { LibraryProperty } from '../recordsApi'
import { getBodyProperty } from './bodyProperty'
import { emptyTableLayout, loadTableLayout, saveTableLayout, type LibraryTableLayout } from './tableLayout'

/** Preserve the old storage key for the original view. Other views start
 * independently, including views made before per-view layouts existed. */
export function useRepositoryLayout(org: string, repo: string, viewId: string | undefined, properties: LibraryProperty[]) {
  const key = viewId?.endsWith(':table') ? undefined : viewId
  const [local, setLocal] = useState<Record<string, LibraryTableLayout>>({})
  const initial = useMemo(() => loadTableLayout(org, repo, key), [org, repo, key])
  const stored = local[key ?? ''] ?? initial
  const layout = useMemo(() => {
    if (stored.sort?.id.startsWith('property:')) {
      const id = stored.sort.id.slice('property:'.length)
      if (stored.hidden.includes(id) || !properties.some((p) => p.id === id)) return { ...stored, sort: undefined }
    }
    if (stored !== emptyTableLayout || properties.length < 5) return stored
    const body = getBodyProperty(properties)
    const hidden = properties.filter((p) => p.id === body?.id || p.typ === 'Parent')
    // Preserve a human-readable identifier in shorter tables. On wider
    // tables keep it in search results without displacing the date columns.
    if (properties.length - hidden.length > 5) hidden.push(...properties.filter((p) => p.typ === 'Id'))
    return { ...stored, hidden: hidden.map((p) => p.id) }
  }, [properties, stored])

  const setLayout = useCallback((next: SetStateAction<LibraryTableLayout>) => {
    setLocal((current) => ({
      ...current,
      [key ?? '']: typeof next === 'function' ? next(current[key ?? ''] ?? layout) : next,
    }))
  }, [key, layout])

  const updateLayout = useCallback((next: LibraryTableLayout) => {
    setLayout(next)
    saveTableLayout(org, repo, next, key)
  }, [key, org, repo, setLayout])

  const sorting = useMemo<SortingState>(() => layout.sort ? [layout.sort] : [], [layout.sort])
  const setSorting = useCallback((next: SetStateAction<SortingState>) => {
    const order = typeof next === 'function' ? next(sorting) : next
    updateLayout({ ...layout, sort: order[0] })
  }, [layout, sorting, updateLayout])

  return { layout, setLayout, updateLayout, sorting, setSorting }
}
