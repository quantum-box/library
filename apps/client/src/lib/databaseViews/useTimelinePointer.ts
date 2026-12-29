import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from 'react'
import { DAY_MS, type TimelineLayout } from './timelineLayout'

export type TimelinePointer = ReturnType<typeof useTimelinePointer>

/** One pointer can move a bar, resize it or draw a new schedule. Measure
 * against the moving calendar so dragging past an edge keeps the date under
 * the pointer, including when the axis recenters around a new month. */
export function useTimelinePointer(
  track: RefObject<HTMLDivElement | null>,
  labelWidth: number,
  layout: TimelineLayout,
  previewWidth: RefObject<number | null>,
) {
  const axis = useRef(layout)
  const interrupt = useRef<(() => void) | null>(null)
  const pan = useRef<{
    frame: number; last: number; carry: number; speed: number; x: number
    draw: (day: number) => void
  } | null>(null)
  function stopPan() {
    if (pan.current) cancelAnimationFrame(pan.current.frame)
    pan.current = null
  }
  useLayoutEffect(() => { axis.current = layout }, [layout])
  useLayoutEffect(() => stopPan, [labelWidth, layout.pxPerDay])

  // A second finger can turn either a bar drag or a new range into a pinch.
  // Cancel the original edit before a pointerup can save it.
  function capture(event: PointerEvent<HTMLButtonElement>, cancel: () => void) {
    event.currentTarget.setPointerCapture(event.pointerId)
    interrupt.current = cancel
  }
  function stop() {
    interrupt.current = null
    stopPan()
  }
  function cancelDrag() {
    interrupt.current?.()
  }

  function point(clientX?: number) {
    const element = track.current!
    const width = Math.max(1, element.clientWidth - labelWidth)
    const x = clientX === undefined ? width / 2 : clientX - element.getBoundingClientRect().left - labelWidth
    const offset = Math.max(0, Math.min(width - 1, x))
    const pxPerDay = previewWidth.current ?? axis.current.pxPerDay
    const day = axis.current.rangeStart / DAY_MS + (element.scrollLeft + offset) / pxPerDay
    const edge = Math.min(44, width / 5)
    const direction = x < edge ? -1 : x > width - edge ? 1 : 0
    const strength = direction ? 1 - Math.max(0, Math.min(x, width - x)) / edge : 0
    return { day, offset, pxPerDay, speed: direction * strength * Math.max(100, 7 * pxPerDay) }
  }

  function follow(target: HTMLElement, clientX: number, draw: (day: number) => void) {
    const { day, speed } = point(clientX)
    draw(day)
    if (!speed) return stopPan()
    if (pan.current) {
      Object.assign(pan.current, { speed, x: clientX, draw })
      return
    }
    function tick(now: number) {
      const element = track.current
      const active = pan.current
      if (!active || !element || !target.isConnected) return stopPan()
      active.carry += active.speed * Math.min(50, Math.max(0, now - active.last)) / 1000
      active.last = now
      const distance = Math.trunc(active.carry)
      if (distance) {
        const before = element.scrollLeft
        element.scrollLeft += distance
        if (before === element.scrollLeft) return stopPan()
        active.carry -= distance
        active.draw(point(active.x).day)
      }
      active.frame = requestAnimationFrame(tick)
    }
    pan.current = { frame: requestAnimationFrame(tick), last: performance.now(), carry: 0, speed, x: clientX, draw }
  }

  return { point, follow, capture, cancelDrag, stop }
}
