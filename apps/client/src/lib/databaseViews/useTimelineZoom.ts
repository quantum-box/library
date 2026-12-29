import { useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import type { TimelinePointer } from './useTimelinePointer'

type WebKitGesture = Event & { scale: number; clientX?: number }
export type TimelineAnchor = { day: number; offset: number }
const clampWidth = (width: number) => Math.max(3, Math.min(128, width))

export function useTimelineZoom(
  track: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  source: string,
  pointer: TimelinePointer,
  onZoom: (width: number, anchor: TimelineAnchor, finished: boolean) => void,
) {
  const begin = useEffectEvent((clientX?: number) => {
    pointer.cancelDrag()
    const { day, offset, pxPerDay } = pointer.point(clientX)
    return { anchor: { day, offset }, width: pxPerDay }
  })
  const offsetAt = useEffectEvent((x: number) => pointer.point(x).offset)
  const zoom = useEffectEvent(onZoom)

  useLayoutEffect(() => {
    const element = track.current
    if (!enabled || !element) return

    // Keep the original fractional date for the entire gesture. Sampling it
    // again from integer scrollLeft on every frame would accumulate drift.
    let pinch: { input: 'touch' | 'gesture'; distance: number; anchor: TimelineAnchor; width: number } | undefined
    let contacts: AbortController | undefined
    let scroll: { anchor: TimelineAnchor; width: number; target: number; x: number; last: number } | undefined
    let frame = 0
    let idle = 0

    function reset() {
      cancelAnimationFrame(frame)
      window.clearTimeout(idle)
      contacts?.abort()
      contacts = undefined
      frame = 0
      pinch = undefined
      scroll = undefined
    }

    function start(input: 'touch' | 'gesture', distance: number, clientX?: number) {
      reset()
      if (distance > 0) pinch = { ...begin(clientX), input, distance }
    }

    function move(distance: number) {
      if (!pinch || !Number.isFinite(distance) || distance <= 0) return
      pinch.width = clampWidth(pinch.width * distance / pinch.distance)
      pinch.distance = distance
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        if (pinch) zoom(pinch.width, pinch.anchor, false)
      })
    }

    function finish() {
      // A short gesture may end before its last animation frame.
      if (pinch) zoom(pinch.width, pinch.anchor, true)
      reset()
    }

    function touch(event: Event) {
      const { touches } = event as TouchEvent
      if (event.type === 'touchend' || event.type === 'touchcancel' || touches.length !== 2) {
        if (pinch?.input === 'touch') finish()
        return
      }
      const [a, b] = touches
      const distance = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY)
      if (event.type === 'touchstart') {
        // touches includes contacts that started outside this calendar.
        if ([a, b].some((point) => point.target instanceof Node && !element?.contains(point.target))) return
        if (!distance) return
        start('touch', distance, (a.clientX + b.clientX) / 2)
        // Touch events keep their initial target, even if a date cell or
        // resize handle has since been removed during a change of scale.
        contacts = new AbortController()
        const options = { passive: false, signal: contacts.signal }
        for (const target of new Set([a.target ?? event.target, b.target ?? event.target])) {
          target?.addEventListener('touchmove', touch, options)
          target?.addEventListener('touchend', touch, options)
          target?.addEventListener('touchcancel', touch, options)
        }
      }
      if (pinch?.input !== 'touch') return
      if (event.cancelable) event.preventDefault()
      if (event.type === 'touchmove') {
        // If one finger stays still, the midpoint moves as well as the span.
        pinch.anchor = { day: pinch.anchor.day, offset: offsetAt((a.clientX + b.clientX) / 2) }
        move(distance)
      }
    }

    // WebKit may emit both touch and gesture events for the same pinch.
    function gesture(event: Event) {
      event.preventDefault()
      if (pinch?.input === 'touch') return
      const { scale, clientX } = event as WebKitGesture
      if (event.type === 'gesturestart') start('gesture', 1, clientX)
      else if (event.type === 'gesturechange') move(scale)
      else if (pinch) finish()
    }

    // Trackpads send fine deltas. Ease coarse mouse-wheel notches over a
    // few frames in logarithmic space so the speed is independent of zoom.
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    function animate(now: number) {
      frame = 0
      if (!scroll) return
      const { width, target, anchor, last } = scroll
      const gap = Math.log(target / width)
      const fraction = 1 - Math.exp(-Math.max(1, now - last) / 32)
      scroll.width = reducedMotion.matches || Math.abs(gap) < 0.012 ? target : width * Math.exp(gap * fraction)
      scroll.last = now
      zoom(scroll.width, anchor, false)
      if (scroll.width !== target) frame = requestAnimationFrame(animate)
      else idle = window.setTimeout(stopWheel, 90)
    }

    function wheel(event: WheelEvent) {
      if (!event.ctrlKey || !event.deltaY) {
        stopWheel()
        return
      }
      event.preventDefault()
      if (pinch) return
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 100 : 1
      const now = performance.now()
      window.clearTimeout(idle)
      if (!scroll || scroll.x !== event.clientX) {
        const { anchor, width } = begin(event.clientX)
        scroll = { anchor, width, target: scroll?.target ?? width, x: event.clientX, last: now - 16 }
      }
      scroll.target = clampWidth(scroll.target * Math.exp(-event.deltaY * unit / 100))
      if (!frame) frame = requestAnimationFrame(animate)
    }

    // Let a new edit or a preset button take over from a settling wheel.
    function stopWheel() {
      if (!scroll) return
      zoom(scroll.width, scroll.anchor, true)
      reset()
    }

    // React delegates wheel and touch events passively. Only the scrollable
    // calendar needs non-passive listeners to keep page zoom out of the gesture.
    const controller = new AbortController()
    const options = { passive: false, signal: controller.signal }
    element.addEventListener('wheel', wheel, options)
    element.parentElement?.addEventListener('pointerdown', stopWheel, options)
    element.parentElement?.addEventListener('keydown', stopWheel, options)
    element.addEventListener('touchstart', touch, options)
    element.addEventListener('gesturestart', gesture, options)
    element.addEventListener('gesturechange', gesture, options)
    element.addEventListener('gestureend', gesture, options)
    return () => {
      reset()
      controller.abort()
    }
  }, [track, enabled, source])
}
