import { appKitConfig } from '../../app/kitConfig'

/**
 * Which destinations the shell offers. The routes themselves stay open: a
 * `/chat` or `/sync` address works whether or not anything links to it.
 */

/** Demo chat answers with canned text, so nothing leads people into it. */
export function offersChat(): boolean {
  return appKitConfig.chat.stream.mode !== 'mock'
}

/** Engine diagnostics are for people developing the app. */
export function offersSyncStatus(): boolean {
  return !import.meta.env.PROD
}
