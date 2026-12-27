import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { LibraryDataItem as Item, LibraryProperty } from '../recordsApi'
import { getLibraryDataPropertyValue } from './libraryPropertyFormat'
import { mergeLibraryDataProperty } from './libraryPropertyInput'
import type { RowEdits } from './rowEdits'
import { hasShortcutModifier } from '../ui/platform'

type Change = { propertyId: string; key: 'date' | 'optionId'; before: string; after: string }
type Move = { id: string; scope: string; changes: Change[] }

/** Keep only the fields changed by the last gesture. In particular an
 * unscheduled page has no date entry, so undo must explicitly clear it. */
export function captureMove(previous: Item, next: Item, scope: string): Move | null {
  const changes: Change[] = []
  for (const { propertyId, value } of next.propertyData) {
    const key = value.date !== undefined ? 'date' : 'optionId'
    const after = value[key]
    if (typeof after !== 'string') continue
    const before = getLibraryDataPropertyValue(previous, propertyId)?.[key] ?? ''
    if (before !== after) changes.push({ propertyId, key, before, after })
  }
  return changes.length ? { id: next.id, scope, changes } : null
}

export function reverseMove(move: Move, current: Item, properties: LibraryProperty[]): Item | null {
  if (current.id !== move.id) return null
  let result = current
  for (const { key, propertyId, before, after } of move.changes) {
    const field = properties.find((candidate) => candidate.id === propertyId)
    if (field?.typ !== (key === 'date' ? 'Date' : 'Select')) return null
    if (key === 'optionId' && before && !field.meta?.options?.some((option) => option.id === before)) return null
    if ((getLibraryDataPropertyValue(current, propertyId)?.[key] ?? '') !== after) return null
    result = mergeLibraryDataProperty(result, propertyId, { [key]: before })
  }
  return result
}

export function useRepositoryMove(
  scope: string, items: Item[], properties: LibraryProperty[], pending: ReturnType<RowEdits['snapshot']>,
  commit: (previous: Item, next: Item) => void,
  suspended = false,
) {
  const [last, setLast] = useState<Move | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const move = useCallback((previous: Item, next: Item) => {
    setLast(captureMove(previous, next, scope))
    commit(previous, next)
  }, [commit, scope])
  const entry = last && pending.get(last.id)
  const current = last && (entry?.draft ?? items.find((item) => item.id === last.id))
  const restored = last && current && last.scope === scope && !entry?.error && reverseMove(last, current, properties)
  // A second change to the same field, a conflict or switching views
  // retires the action. Never replay a stale inverse on a later revision.
  if (last && !restored) setLast(null)
  const undo = !suspended && restored && current ? {
    name: current.name,
    run: () => {
      setLast(null)
      commit(current, restored)
    },
  } : null

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!undo || event.defaultPrevented || event.isComposing || event.repeat ||
        !hasShortcutModifier(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'z') return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    // A card moved to another column loses focus. Limit the shortcut to that
    // case and the view itself, leaving native text editing and dialogs alone.
    if (target !== document.body && !root.current?.contains(target)) return
    if (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]') ||
        document.querySelector('[role="dialog"], [role="menu"], dialog[open]')) return
    event.preventDefault()
    undo.run()
  })
  const enabled = Boolean(undo)
  useEffect(() => {
    if (!enabled) return
    const listen = (event: KeyboardEvent) => keyDown(event)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [enabled])
  return { root, move, undo }
}
