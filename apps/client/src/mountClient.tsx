import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import { AppUpdateNotice } from './components/AppUpdateNotice'
import { NativeMenuLabels } from './components/desktop/NativeMenuLabels'
import { PreviewFeatures } from './components/desktop/PreviewFeatures'
import { supportsJupyter } from './lib/desktop/jupyter'
import { clearServerMetadata } from './components/public/clearServerMetadata'
import { ThemeProvider } from './contexts/ThemeContext'
import { I18nProvider, preloadInitialLocale } from './i18n'
import { reloadWhenActiveAccountChanges } from './lib/auth'
import './index.css'

export function mountClient(application: ReactNode, { automaticUpdates = true } = {}) {
  // A switch to another account in another tab reloads this one too, so no
  // page keeps writing into an account it no longer runs as.
  reloadWhenActiveAccountChanges()
  // Resolve the starting language before the first paint.
  void preloadInitialLocale().then((locale) => {
    clearServerMetadata(window.location.pathname)
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <I18nProvider initial={locale}>
          <ThemeProvider>
            <TooltipProvider delayDuration={350}>
              {application}
              <AppUpdateNotice automatic={automaticUpdates} />
              <NativeMenuLabels />
              {supportsJupyter() && <PreviewFeatures />}
            </TooltipProvider>
          </ThemeProvider>
        </I18nProvider>
      </StrictMode>,
    )
  })
}
