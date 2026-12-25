import { useCallback, useEffect, useState } from 'react'
import { MacOSWindowTabs, isDesktopWindowTabOpenClick } from '@tachyon-sdk/native-ui'
import {
  activateWindowTab,
  closeWindowTab,
  createWindowTab,
  listWindowTabs,
  listenWindowTabsChanged,
  markWindowTabContentReady,
  tabTitleForPath,
  updateWindowTabTitle,
  type WindowTab,
} from '../../lib/desktop/windowTabs'
import { useMacosDesktopShell } from '../../lib/desktop/useMacosDesktopShell'
import { useI18n } from '../../i18n'
import { HistoryButtons } from './HistoryButtons'

/** Traffic lights (76px), then the two 28px history buttons and a gap. */
const WINDOW_CONTROLS_INSET = 140

/**
 * Turns ⌘-click (Ctrl-click off macOS) on an in-app link into a background tab.
 * Without this the WebView would follow its default and open a second window.
 * The listener runs in the capture phase so it wins over the router's own link
 * handling.
 */
function useModifierClickOpensTab(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return

    const onClick = (event: MouseEvent) => {
      if (!isDesktopWindowTabOpenClick(event)) return

      const target = event.target
      if (!(target instanceof Element)) return
      const anchor = target.closest('a[href]')
      if (!(anchor instanceof HTMLAnchorElement)) return
      if (anchor.target && anchor.target !== '_self') return
      if (anchor.hasAttribute('download')) return

      const href = anchor.getAttribute('href')
      if (!href?.startsWith('/') || href.startsWith('//')) return

      event.preventDefault()
      event.stopPropagation()
      createWindowTab(href, false).catch(console.error)
    }

    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [enabled])
}

export function WindowTabStrip({ pathname, beforeNavigate }: {
  pathname: string
  /** Runs before back / forward leaves the page, e.g. to offer to save. */
  beforeNavigate?: (proceed: () => void) => void
}) {
  const { t, locale } = useI18n()
  const enabled = useMacosDesktopShell()
  const [tabs, setTabs] = useState<WindowTab[]>([])

  useModifierClickOpensTab(enabled)

  const refreshTabs = useCallback(async () => {
    const next = await listWindowTabs()
    setTabs((current) => {
      // A tab that is still painting reports no selection yet. Keep showing the
      // previous one instead of briefly rendering a strip with nothing active.
      if (next.some((tab) => tab.selected)) return next
      const selected = current.find((tab) => tab.selected)?.label
      return next.map((tab) => ({ ...tab, selected: tab.label === selected }))
    })
  }, [])

  useEffect(() => {
    if (!enabled) return

    let secondFrame = 0
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        markWindowTabContentReady().catch(console.error)
      })
    })

    return () => {
      cancelAnimationFrame(firstFrame)
      cancelAnimationFrame(secondFrame)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return

    let disposed = false
    let unlisten: (() => void) | undefined
    // Subscribe before the first read so a tab opened while this one was still
    // mounting cannot slip between the two.
    listenWindowTabsChanged(() => {
      refreshTabs().catch(console.error)
    })
      .then((stop) => {
        if (disposed) {
          stop()
          return
        }
        unlisten = stop
        return refreshTabs()
      })
      .catch(console.error)

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [enabled, refreshTabs])

  // `locale` is a dependency even though it is not read here: the native
  // title comes from `tabTitleForPath`, which translates, so a language
  // switch has to push the retitled tab back to the shell even when the
  // route has not moved.
  useEffect(() => {
    if (!enabled) return
    updateWindowTabTitle(tabTitleForPath(pathname))
      .then(refreshTabs)
      .catch(console.error)
  }, [enabled, locale, pathname, refreshTabs])

  // Render as soon as the shell is known to be macOS, before the first tab list
  // arrives. The window has no titlebar of its own, so a late strip would drop
  // the content under the traffic lights and then push it down 38px.
  if (!enabled) return null

  // `MacOSWindowTabs` has no slot before its tabs, so the history buttons sit on
  // top of the inset it leaves for the window controls.
  return (
    <div className="relative shrink-0">
      <MacOSWindowTabs
        windowControlsInset={WINDOW_CONTROLS_INSET}
        data-testid="window-tab-strip"
        tabs={tabs.map((tab) => ({ id: tab.label, title: tab.title }))}
        activeTabId={tabs.find((tab) => tab.selected)?.label ?? ''}
        onTabSelect={(label) => void activateWindowTab(label).catch(console.error)}
        onTabClose={(label) => void closeWindowTab(label).catch(console.error)}
        onNewTab={() => void createWindowTab(null, true).catch(console.error)}
        tabListLabel={t('windowTabs.listLabel')}
        newTabLabel={t('windowTabs.newTab')}
        closeTabLabel={(tab: { title: string }) => t('windowTabs.closeTab', { title: tab.title })}
      />
      <HistoryButtons className="absolute inset-y-0 left-[76px]" beforeNavigate={beforeNavigate} />
    </div>
  )
}
