import { afterEach, describe, expect, it, vi } from 'vitest'

const desktop = vi.hoisted(() => ({ openExternalUrl: vi.fn<(url: string | null | undefined) => boolean>(() => false) }))
vi.mock('../../lib/desktop/openExternalUrl', () => desktop)

const { openBodyLink } = await import('./openBodyLink')

function clickOn(href: string, init: MouseEventInit = {}) {
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.target = '_blank'
  const text = document.createElement('span')
  anchor.append(text)
  document.body.append(anchor)
  const event = new MouseEvent('click', { button: 0, ...init })
  Object.defineProperty(event, 'target', { value: text })
  return event
}

describe('openBodyLink', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    desktop.openExternalUrl.mockReset().mockReturnValue(false)
    document.body.replaceChildren()
  })

  it('lets the page open a link it knows, and opens nothing else', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const onOpenLink = vi.fn(() => true)
    expect(openBodyLink(clickOn('/other-org/kb/data/data-3'), onOpenLink)).toBe(true)
    expect(onOpenLink).toHaveBeenCalledWith('/other-org/kb/data/data-3')
    expect(open).not.toHaveBeenCalled()
    expect(desktop.openExternalUrl).not.toHaveBeenCalled()
  })

  it('hands a link the page leaves to the desktop bridge', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    desktop.openExternalUrl.mockReturnValue(true)
    expect(openBodyLink(clickOn('https://example.com/page'), () => false)).toBe(true)
    expect(desktop.openExternalUrl).toHaveBeenCalledWith('https://example.com/page')
    expect(open).not.toHaveBeenCalled()
  })

  it('opens a link in a new tab on the web, also when a modifier key is held', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const onOpenLink = vi.fn(() => true)
    expect(openBodyLink(clickOn('https://example.com/page'), () => false)).toBe(true)
    expect(openBodyLink(clickOn('/other-org/kb/data/data-3', { metaKey: true }), onOpenLink)).toBe(true)
    expect(onOpenLink).not.toHaveBeenCalled()
    expect(open).toHaveBeenNthCalledWith(1, 'https://example.com/page', '_blank', 'noopener,noreferrer')
    expect(open).toHaveBeenNthCalledWith(2, `${window.location.origin}/other-org/kb/data/data-3`, '_blank', 'noopener,noreferrer')
  })

  it('leaves a click outside a link to the editor', () => {
    const event = new MouseEvent('click', { button: 0 })
    Object.defineProperty(event, 'target', { value: document.body })
    expect(openBodyLink(event, () => true)).toBe(false)
  })
})
