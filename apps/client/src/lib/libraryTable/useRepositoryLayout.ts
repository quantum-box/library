import { useCallback, useMemo, useState, type SetStateAction } from 'react'
import type { SortingState } from '@tanstack/react-table'
import type { DatabaseViewDefinition } from '../databaseViews/types'
import type { LibraryProperty } from '../recordsApi'
import { useLocalPreference } from '../ui/useLocalPreference'
import { getBodyProperty } from './bodyProperty'
import { boardLayout, defaultListLayout, emptyTableLayout, loadTableLayout, NAME_COLUMN_ID, readPinnedColumns, saveTableLayout, tableLayoutStorageKey, type LibraryTableLayout } from './tableLayout'

export function useRepositoryLayout(
  org: string, repo: string, view: DatabaseViewDefinition | undefined, properties: LibraryProperty[],
  list: boolean, onChangeView?: (view: DatabaseViewDefinition) => void,
) {
  const viewId = view?.id
  const shared = view?.shared
  const board = view?.type === 'board'
  const boardOwner = Boolean(view?.visibleProperties.includes('assignee'))
  const key = tableLayoutStorageKey(org, repo, viewId)
  // Pinning depends on the reader's screen, even in a shared view.
  const [legacyNamePin] = useLocalPreference(`${key}:pin-name`)
  const [pins, updatePins] = useLocalPreference(`${key}:pinned-columns`)
  const pinnedColumns = useMemo(() => readPinnedColumns(pins, legacyNamePin), [pins, legacyNamePin])
  const toggleColumnPin = (id: string) => updatePins((current) => {
    const next = readPinnedColumns(current, legacyNamePin)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return JSON.stringify([...next])
  })
  const resetColumnPins = () => updatePins(() => JSON.stringify([NAME_COLUMN_ID]))
  const [local, setLocal] = useState<Record<string, LibraryTableLayout>>({})
  const initial = useMemo(() => shared
    ? shared.layout ?? emptyTableLayout
    : loadTableLayout(org, repo, viewId), [org, repo, shared, viewId])
  const saved = local[key] ?? initial
  const layout = useMemo(() => {
    // Hiding a property keeps its sort. Deleting the property drops it.
    const sortId = saved.sort?.id.startsWith('property:') && saved.sort.id.slice('property:'.length)
    const stored = sortId && !properties.some((p) => p.id === sortId) ? { ...saved, sort: undefined } : saved
    if (board) return boardLayout(properties, stored, boardOwner)
    if (stored !== emptyTableLayout) return stored
    if (list) return defaultListLayout(properties)
    if (properties.length < 5) return stored
    const body = getBodyProperty(properties)
    const hidden = properties.filter((p) => p.id === body?.id || p.typ === 'Parent')
    // Preserve a human-readable identifier in shorter tables. On wider
    // tables keep it in search results without displacing the date columns.
    if (properties.length - hidden.length > 5) hidden.push(...properties.filter((p) => p.typ === 'Id'))
    return { ...stored, hidden: hidden.map((p) => p.id) }
  }, [board, boardOwner, list, properties, saved])

  const setLayout = useCallback((next: SetStateAction<LibraryTableLayout>) => {
    setLocal((current) => ({
      ...current,
      [key]: typeof next === 'function' ? next(current[key] ?? layout) : next,
    }))
  }, [key, layout])

  const updateLayout = useCallback((next: LibraryTableLayout) => {
    if (view?.shared) {
      // Only a transient width preview lives here. Save/Discard controls
      // the whole shared arrangement together with its filters.
      setLocal((current) => {
        if (!(key in current)) return current
        const copy = { ...current }
        delete copy[key]
        return copy
      })
      onChangeView?.({ ...view, shared: { ...view.shared, layout: next } })
      return
    }
    setLayout(next)
    saveTableLayout(org, repo, next, viewId)
  }, [key, onChangeView, org, repo, setLayout, view, viewId])

  const sorting = useMemo<SortingState>(() => layout.sort ? [layout.sort] : [], [layout.sort])
  const setSorting = useCallback((next: SetStateAction<SortingState>) => {
    const order = typeof next === 'function' ? next(sorting) : next
    updateLayout({ ...layout, sort: order[0] })
  }, [layout, sorting, updateLayout])

  return { layout, setLayout, updateLayout, sorting, setSorting, pinnedColumns, toggleColumnPin, resetColumnPins }
}
