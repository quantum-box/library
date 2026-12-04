import { clearServerMetadata } from './components/public/clearServerMetadata'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { TooltipProvider } from '@tachyon-sdk/native-ui'
import './index.css'
import { ThemeProvider } from './contexts/ThemeContext'
import { AppUpdateNotice } from './components/AppUpdateNotice'
import { NativeMenuLabels } from './components/desktop/NativeMenuLabels'
import { I18nProvider, preloadInitialLocale } from './i18n'
import { isLocalWorkspaceEntry } from './lib/desktop/localWorkspace'

const pathname = window.location.pathname
const local = isLocalWorkspaceEntry(pathname)
// The cloud router loads the record sync runtime when imported. Keep that
// import behind the cloud entry so the local reader can start on its own.
const content = local
  ? import('./components/desktop/LocalWorkspace').then(({ LocalWorkspace }) => <LocalWorkspace />)
  : import('./router').then(({ router }) => <RouterProvider router={router} />)

// Resolve the starting language before the first paint so the shell never
// flashes English on its way to the user's locale.
void Promise.all([preloadInitialLocale(), content]).then(([locale, application]) => {
  clearServerMetadata(pathname)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <I18nProvider initial={locale}>
        <ThemeProvider>
          <TooltipProvider delayDuration={350}>
            {application}
            <AppUpdateNotice automatic={!local} />
            <NativeMenuLabels />
          </TooltipProvider>
        </ThemeProvider>
      </I18nProvider>
    </StrictMode>,
  )
})
