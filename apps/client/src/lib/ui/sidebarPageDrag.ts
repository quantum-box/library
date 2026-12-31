import {
  KeyboardCode, KeyboardSensor, MouseSensor, TouchSensor, rectIntersection, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type KeyboardCoordinateGetter, type KeyboardSensorOptions,
  type MouseSensorOptions, type SensorProps, type UniqueIdentifier,
} from '@dnd-kit/core'
import type { LibraryDataTreeEntry } from '../recordsApi'

export const canDropOn = (source: UniqueIdentifier, target: UniqueIdentifier, ancestors: readonly string[]) =>
  source !== target && !ancestors.includes(String(source))

export type PageReference = Pick<LibraryDataTreeEntry, 'id' | 'name'>
export type PageDrop = PageReference & {
  position: 'before' | 'after' | 'under'
  parent: PageReference | null
  siblingIds: string[]
  ancestors: readonly string[]
  collapsed: boolean
}

// MouseSensor consumes the move that crosses the activation threshold. For a
// quick flick between adjacent rows that can be the only move before release.
class PageMouseSensor extends MouseSensor {
  constructor(props: SensorProps<MouseSensorOptions>) {
    const owner = props.activeNode.node.current?.ownerDocument ?? document
    let point: { x: number; y: number } | undefined
    const capture = (event: MouseEvent) => { point = { x: event.clientX, y: event.clientY } }
    const stop = () => owner.removeEventListener('mousemove', capture, true)
    super({
      ...props,
      onStart(initial) {
        stop()
        props.onStart(initial)
        if (point) props.onMove(point)
      },
      onAbort(id) {
        stop()
        props.onAbort(id)
      },
    })
    owner.addEventListener('mousemove', capture, true)
  }
}

const pageKeyboardCodes = {
  start: [KeyboardCode.Space],
  cancel: [KeyboardCode.Esc],
  end: [KeyboardCode.Space, KeyboardCode.Enter, KeyboardCode.Tab],
}
const pageDragKeys = new Set<string>([
  KeyboardCode.Up, KeyboardCode.Down, ...pageKeyboardCodes.cancel, ...pageKeyboardCodes.end,
])

// KeyboardSensor starts the drag at once but listens for keys only from a later
// timer. Hold the drag keys pressed in between, then replay them in order, one
// per task so each sees the position left by the previous one.
class PageKeyboardSensor extends KeyboardSensor {
  constructor(props: SensorProps<KeyboardSensorOptions>) {
    super(props)
    const owner = props.activeNode.node.current?.ownerDocument ?? document
    const held: KeyboardEvent[] = []
    const hold = (event: KeyboardEvent) => {
      if (!pageDragKeys.has(event.code)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      held.push(event)
    }
    const replay = () => {
      owner.removeEventListener('keydown', hold, true)
      const event = held.shift()
      if (!event) return
      event.target?.dispatchEvent(new KeyboardEvent('keydown', event))
      owner.addEventListener('keydown', hold, true)
      setTimeout(replay)
    }
    owner.addEventListener('keydown', hold, true)
    // Queued after the timer in super(), so its listener is ready by then.
    setTimeout(replay)
  }
}

export function pageDrop(collisions: DragEndEvent['collisions']): PageDrop | undefined {
  return collisions?.[0]?.data?.drop
}

export const pageCollisions: CollisionDetection = (args) => {
  const { active, pointerCoordinates, droppableContainers, droppableRects } = args
  // Rectangles extend past the scrollport. Only accept a row that's actually
  // visible beneath the pointer, never a clipped row behind the header/footer.
  const element = pointerCoordinates && document.elementFromPoint(pointerCoordinates.x, pointerCoordinates.y)
  const keyboardTarget = pointerCoordinates ? undefined : rectIntersection(args)[0]?.id
  const hit = droppableContainers.find(({ id, node }) =>
    pointerCoordinates ? node.current?.contains(element) : id === keyboardTarget,
  )
  const target = hit?.data.current
  if (!hit || !target || !canDropOn(active.id, hit.id, target.ancestors)) return []
  const rect = droppableRects.get(hit.id)
  if (!rect?.height) return []

  // onDragOver only fires when the row changes. Keep the exact drop zone on
  // the collision so the indicator and the eventual drop always agree.
  const drop: PageDrop = {
    id: String(hit.id), name: target.name, position: 'under',
    ancestors: target.ancestors, collapsed: target.collapsed, parent: target.parent, siblingIds: target.siblingIds,
  }
  if (pointerCoordinates) {
    const fraction = (pointerCoordinates.y - rect.top) / rect.height
    if (fraction < 1 / 3) drop.position = 'before'
    else if (fraction > 2 / 3) drop.position = 'after'
  } else if (active.data.current?.parentId === drop.parent?.id) {
    const siblings = drop.siblingIds
    drop.position = siblings.indexOf(String(active.id)) < siblings.indexOf(drop.id) ? 'after' : 'before'
  }
  return [{ id: hit.id, data: { drop } }]
}

const getPageDragCoordinates: KeyboardCoordinateGetter = (event, { active, context }) => {
  if (event.code !== 'ArrowUp' && event.code !== 'ArrowDown') return
  event.preventDefault()
  const current = context.over?.rect ?? context.collisionRect
  if (!current) return
  const direction = event.code === 'ArrowDown' ? 1 : -1
  const next = context.droppableContainers.getEnabled()
    .filter(({ id, data }) => canDropOn(active, id, data.current?.ancestors ?? []))
    .flatMap(({ id }) => {
      const rect = context.droppableRects.get(id)
      return rect && direction * (rect.top - current.top) > 0 ? [rect] : []
    })
    .sort((first, second) => direction * (first.top - second.top))[0]
  if (next) return { x: next.left, y: next.top }
}

export function useSidebarPageSensors() {
  return useSensors(
    useSensor(PageMouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(PageKeyboardSensor, {
      coordinateGetter: getPageDragCoordinates,
      keyboardCodes: pageKeyboardCodes,
    }),
  )
}
