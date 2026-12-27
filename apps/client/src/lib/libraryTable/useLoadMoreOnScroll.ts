import { useEffect, useRef } from 'react'

/** Far enough from the end that a page usually arrives before the reader does. */
const LOAD_AHEAD_PX = 800

/**
 * Ask for the next page as the reader scrolls towards the end.
 *
 * Every page takes a scroll of its own. Position alone is not enough: a local
 * search that matches little leaves the end permanently in sight, and would
 * walk the whole repository without anyone asking.
 */
export function useLoadMoreOnScroll(
  element: () => HTMLElement | null,
  /** Which element is mounted; a new key listens to the new element. */
  key: string,
  enabled: boolean,
  onLoadMore: () => void,
) {
  const elementRef = useRef(element)
  const scrolled = useRef(false)

  useEffect(() => { elementRef.current = element })
  useEffect(() => { scrolled.current = false }, [key])

  useEffect(() => {
    const target = elementRef.current()
    if (!target) return
    let requested = false
    const check = () => {
      if (!enabled || requested || !scrolled.current) return
      const remaining = target.scrollHeight - target.scrollTop - target.clientHeight
      if (target.scrollHeight <= target.clientHeight || remaining > LOAD_AHEAD_PX) return
      requested = true
      scrolled.current = false
      onLoadMore()
    }
    const onScroll = () => {
      scrolled.current = true
      check()
    }
    target.addEventListener('scroll', onScroll, { passive: true })
    // A scroll that came while the previous page was loading still counts.
    check()
    return () => target.removeEventListener('scroll', onScroll)
  }, [enabled, key, onLoadMore])
}
