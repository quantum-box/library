import { DndContext, useDraggable, useDroppable, type DraggableSyntheticListeners } from '@dnd-kit/core'
import { useCallback, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { pageDrop } from '../lib/ui/sidebarPageDrag'
import { repositoryCollisions, useSidebarRepositorySensors } from '../lib/ui/sidebarRepositoryOrder'
import { PageDragFeedback, PageDropIndicator } from './SidebarPageTree'

const ignoreExpand = () => {}

export function SidebarRepositoryList({ children, mobile, onMove, onDraggingChange }: {
  children: ReactNode
  mobile?: boolean
  onMove: (sourceId: string, targetId: string, after: boolean) => void
  onDraggingChange?: (dragging: boolean) => void
}) {
  const { t } = useI18n()
  const sensors = useSidebarRepositorySensors()
  const [reordered, setReordered] = useState<string | null>(null)
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={repositoryCollisions}
      autoScroll={{ acceleration: 5, interval: 10, threshold: { x: 0.01, y: 0.08 } }}
      onDragStart={() => setReordered(null)}
      onDragEnd={({ active, collisions }) => {
        const drop = pageDrop(collisions)
        if (!drop) return
        onMove(String(active.id), drop.id, drop.position === 'after')
        setReordered(String(active.data.current?.name ?? ''))
      }}
      accessibility={{
        screenReaderInstructions: { draggable: '' },
        announcements: {
          onDragStart: ({ active }) => t('sidebar.tree.pickedUp', { name: String(active.data.current?.name ?? '') }),
          onDragOver: () => undefined,
          onDragEnd: () => undefined,
          onDragCancel: () => t('sidebar.tree.moveCancelled'),
        },
      }}
    >
      {children}
      <PageDragFeedback mobile={mobile} onExpand={ignoreExpand} onDraggingChange={onDraggingChange} />
      {reordered !== null && (
        <p role="status" className="sr-only">{t('sidebar.tree.reordered', { name: reordered })}</p>
      )}
    </DndContext>
  )
}

/** Only the element given `listeners` starts a drag, so pages below keep their own. */
export function SidebarRepositoryItem({ id, name, children }: {
  id: string
  name: string
  children: (listeners: DraggableSyntheticListeners) => ReactNode
}) {
  const { listeners, isDragging, setNodeRef: setDragRef } = useDraggable({ id, data: { name } })
  const { isOver, setNodeRef: setDropRef } = useDroppable({ id, data: { name } })
  const setRef = useCallback((node: HTMLDivElement | null) => {
    setDragRef(node)
    setDropRef(node)
  }, [setDragRef, setDropRef])
  return (
    <div ref={setRef} data-repository-row={name} className={`relative ${isDragging ? 'opacity-40' : ''}`}>
      {isOver && <PageDropIndicator pageId={id} />}
      {children(listeners)}
    </div>
  )
}
