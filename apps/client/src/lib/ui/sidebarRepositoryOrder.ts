import { useCallback, useMemo } from 'react'
import { MouseSensor, TouchSensor, useSensor, useSensors, type CollisionDetection } from '@dnd-kit/core'
import { appKitConfig } from '../../app/kitConfig'
import type { PageDrop } from './sidebarPageDrag'
import { useLocalPreference } from './useLocalPreference'

interface SidebarRepository {
  id: string
  databaseId?: string
}

// Usernames can be renamed, so prefer the immutable Library id.
export const sidebarRepositoryId = ({ databaseId, id }: SidebarRepository) => databaseId ?? id

function parseOrder(value: string | null): string[] {
  try {
    const stored: unknown = JSON.parse(value ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** This viewer's repository order. Repositories never placed by hand follow in their default order. */
export function useSidebarRepositoryOrder(viewerId: string | undefined) {
  const [value, update] = useLocalPreference(
    `${appKitConfig.storage.sidebarPreferencesKeyPrefix}:repository-order:${JSON.stringify(viewerId ?? null)}`,
  )
  const order = useMemo(() => parseOrder(value), [value])

  const sortRepositories = useCallback(<T extends SidebarRepository>(repositories: T[]): T[] => {
    const positions = new Map(order.map((id, index) => [id, index]))
    const position = (repository: T) => positions.get(sidebarRepositoryId(repository)) ?? order.length
    return [...repositories].sort((left, right) => position(left) - position(right))
  }, [order])

  /** `repositoryIds` is every loaded repository, including those the organization filter hides. */
  const moveRepository = useCallback((
    sourceId: string, targetId: string, after: boolean, repositoryIds: string[],
  ) => update((current) => {
    const ids = [...new Set([...parseOrder(current), ...repositoryIds])]
    const next = ids.filter((id) => id !== sourceId)
    const targetIndex = next.indexOf(targetId)
    if (sourceId === targetId || targetIndex < 0) return current ?? '[]'
    next.splice(targetIndex + (after ? 1 : 0), 0, sourceId)
    return JSON.stringify(next)
  }), [update])

  return { sortRepositories, moveRepository }
}

export const repositoryCollisions: CollisionDetection = ({
  active, pointerCoordinates, droppableContainers, droppableRects,
}) => {
  if (!pointerCoordinates) return []
  // Match what is visible beneath the pointer, never a row clipped by the scrollport.
  const element = document.elementFromPoint(pointerCoordinates.x, pointerCoordinates.y)
  const hit = droppableContainers.find(({ node }) => node.current?.contains(element))
  const rect = hit && droppableRects.get(hit.id)
  if (!hit || !rect || hit.id === active.id) return []
  const drop: PageDrop = {
    id: String(hit.id),
    name: String(hit.data.current?.name ?? ''),
    // An open repository includes its pages, so its lower half can be long.
    position: pointerCoordinates.y < rect.top + rect.height / 2 ? 'before' : 'after',
    parent: null,
    siblingIds: [],
    ancestors: [],
    collapsed: false,
  }
  return [{ id: hit.id, data: { drop } }]
}

// Space and Enter open the repository; keyboard users reorder from its menu.
export function useSidebarRepositorySensors() {
  return useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
  )
}
