let nextPreviewId = 0

function positionPreview(anchor: HTMLAnchorElement, preview: HTMLElement, viewport: Window) {
  const anchorRect = anchor.getBoundingClientRect()
  const { width, height } = preview.getBoundingClientRect()
  const margin = 8
  const gap = 4
  const below = anchorRect.bottom + gap
  const above = anchorRect.top - gap - height
  preview.style.left = `${Math.max(margin, Math.min(anchorRect.left, viewport.innerWidth - width - margin))}px`
  preview.style.top = `${below + height <= viewport.innerHeight - margin ? below : Math.max(margin, above)}px`
}

export function attachChildPagePreview(anchor: HTMLAnchorElement, getParentPath: () => string | undefined) {
  const document = anchor.ownerDocument
  const viewport = document.defaultView
  if (!viewport) return

  const preview = document.createElement('a')
  preview.className = 'library-child-page-preview'
  preview.href = anchor.href
  preview.tabIndex = -1
  const previewId = ++nextPreviewId
  const path = document.createElement('span')
  path.id = `child-page-path-${previewId}`
  const title = document.createElement('strong')
  title.id = `child-page-title-${previewId}`
  preview.setAttribute('aria-labelledby', title.id)
  preview.setAttribute('aria-describedby', path.id)
  preview.append(path, title)

  const controller = new AbortController()
  const { signal } = controller
  let timer: number | undefined
  let focused = false
  let openEvents: AbortController | undefined

  const close = () => {
    viewport.clearTimeout(timer)
    if (!openEvents) return
    openEvents.abort()
    openEvents = undefined
    anchor.removeAttribute('aria-describedby')
    preview.remove()
  }

  const open = () => {
    viewport.clearTimeout(timer)
    const parentPath = getParentPath()
    if (!parentPath) return
    path.textContent = parentPath
    if (!preview.isConnected) {
      document.body.append(preview)
      anchor.setAttribute('aria-describedby', path.id)
      openEvents = new AbortController()
      const options = { signal: openEvents.signal }
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') close()
      }, options)
      preview.addEventListener('blur', close, options)
      viewport.addEventListener('resize', close, options)
      document.addEventListener('scroll', close, { ...options, capture: true })
    }
    positionPreview(anchor, preview, viewport)
  }

  const leave = () => {
    viewport.clearTimeout(timer)
    if (!focused) timer = viewport.setTimeout(close, 140)
  }

  anchor.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'touch') return
    viewport.clearTimeout(timer)
    timer = viewport.setTimeout(open, 200)
  }, { signal })
  anchor.addEventListener('pointerleave', leave, { signal })
  anchor.addEventListener('focus', () => {
    if (!anchor.matches(':focus-visible')) return
    focused = true
    open()
  }, { signal })
  anchor.addEventListener('blur', (event) => {
    focused = false
    if (event.relatedTarget !== preview && !preview.matches(':hover')) close()
  }, { signal })
  preview.addEventListener('pointerenter', () => viewport.clearTimeout(timer), { signal })
  preview.addEventListener('pointerleave', leave, { signal })
  preview.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    close()
    // The original link handles navigation inside the editor and in Storybook.
    anchor.click()
  }, { signal })

  return {
    setTitle(name: string) {
      title.textContent = name
      if (preview.isConnected) positionPreview(anchor, preview, viewport)
    },
    destroy() {
      controller.abort()
      close()
    },
  }
}
