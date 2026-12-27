import { afterEach, expect, it, vi } from 'vitest'
import { hasShortcutModifier } from './platform'

afterEach(() => vi.restoreAllMocks())

const held = (metaKey: boolean, ctrlKey: boolean) => hasShortcutModifier({ metaKey, ctrlKey })

it('takes only ⌘ on a Mac, where Ctrl+letter edits text', () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  expect(held(true, false)).toBe(true)
  expect(held(false, true)).toBe(false)
  expect(held(true, true)).toBe(false)
  expect(held(false, false)).toBe(false)
})

it('takes Ctrl elsewhere', () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  expect(held(false, true)).toBe(true)
  expect(held(false, false)).toBe(false)
})
