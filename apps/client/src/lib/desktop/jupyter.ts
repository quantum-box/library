import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useEffect, useSyncExternalStore } from 'react'
import type { MessageKey } from '../../i18n'
import { isDesktopApp } from '../appUpdate'
import { isTauriRuntime } from './windowTabs'
import type { Execution } from '../notebook'

interface Connected {
  id: string
  port: number
  source: 'detected' | 'managed' | 'manual'
}

interface Preview {
  enabled: boolean
  connection?: string
  port?: number
  source?: Connected['source']
  pending?: 'auto' | 'setup' | 'manual' | 'disconnect'
  error?: MessageKey
  reconnected?: boolean
  running?: string
}

// BlockNote node views live in independent React roots. Share only the
// WebView's connection handle, never its token or any execution results.
let preview: Preview = { enabled: false }
const documents = new WeakMap<object, string>()
const listeners = new Set<() => void>()
let nextDocument = 0
let generation = 0

export function supportsJupyter() {
  return isDesktopApp() && isTauriRuntime()
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

function publish(next: Preview) {
  preview = next
  listeners.forEach((notify) => notify())
}

export function useJupyterPreview() {
  return useSyncExternalStore(subscribe, () => preview)
}

export function jupyterError(reason: unknown): MessageKey {
  switch (reason) {
    case 'auth': return 'jupyter.auth'
    case 'no_python': return 'jupyter.noPython'
    case 'missing': return 'jupyter.missing'
    case 'setup_required': return 'jupyter.setupRequired'
    case 'launch': return 'jupyter.launchFailed'
    case 'invalid_code': return 'jupyter.invalidCode'
    case 'preference': return 'jupyter.preferenceError'
    case 'stopped': return 'jupyter.stopped'
    case 'timeout': return 'jupyter.timeout'
    default: return 'jupyter.unavailable'
  }
}

function request<T>(action: string, fields: Record<string, unknown> = {}) {
  if (!supportsJupyter()) return Promise.reject('disabled')
  return invoke<T>('local_jupyter', { request: { action, ...fields } })
}

function applyFlag(enabled: boolean) {
  if (enabled === preview.enabled) return
  generation++
  publish({ enabled })
  if (enabled) void autoConnectJupyter()
}

export function watchJupyterPreview() {
  let active = true
  const unlisten = listen<boolean>('jupyter-preview-changed', ({ payload }) => {
    if (active) applyFlag(payload)
  })
  void unlisten.then(async () => {
    if (!active) return
    const atStart = generation
    const enabled = await request<boolean>('enabled')
    if (active && generation === atStart) applyFlag(enabled)
  }).catch(() => { if (active) applyFlag(false) })
  return () => {
    active = false
    void unlisten.then((stop) => stop()).catch(() => {})
  }
}

export async function setJupyterEnabled(enabled: boolean) {
  applyFlag(await request<boolean>('set_enabled', { enabled }))
}

async function connect(mode: 'auto' | 'setup' | 'manual', fields: Record<string, unknown>, reconnected = false) {
  if (!preview.enabled || preview.connection || preview.pending) return
  const attempt = ++generation
  publish({ enabled: true, pending: mode })
  try {
    const { id, port, source } = await request<Connected>(mode === 'manual' ? 'connect' : 'auto_connect', fields)
    if (attempt === generation) publish({ enabled: true, connection: id, port, source, reconnected })
  } catch (error) {
    if (attempt !== generation) return
    if (error === 'disabled') applyFlag(false)
    else publish({ enabled: true, error: jupyterError(error) })
  }
}

export function autoConnectJupyter(download = false) {
  return connect(download ? 'setup' : 'auto', { download })
}

export function connectJupyter(port: number, token: string) {
  return connect('manual', { port, token })
}

export async function disconnectJupyter(recover = false) {
  if (!preview.enabled) return
  const attempt = ++generation
  publish({ enabled: true, pending: 'disconnect' })
  try {
    await request('disconnect')
    if (attempt !== generation) return
    publish({ enabled: true })
    if (recover) await connect('auto', { download: false }, true)
  } catch (error) {
    if (attempt === generation) publish({ enabled: true, error: jupyterError(error) })
  }
}

export function openPreviewFeatures() {
  window.dispatchEvent(new Event('library-open-preview-features'))
}

// Only explicitly registered editors, local Markdown notes and notebooks are eligible.
// An opaque mount ID keeps kernel identity out of shared page data.
export function useJupyterDocument(owner: object | null) {
  useEffect(() => {
    if (!owner || !supportsJupyter()) return
    // Scoped to a single WebView and its native connection. A counter also
    // works in WebViews where the custom scheme lacks crypto.randomUUID.
    const document = String(++nextDocument)
    documents.set(owner, document)
    publish({ ...preview })
    return () => {
      documents.delete(owner)
      publish({ ...preview })
      if (preview.connection) void releaseKernel(document).catch(() => {})
    }
  }, [owner])
}

export function jupyterDocument(owner: object) {
  return documents.get(owner)
}

export async function releaseKernel(document: string) {
  const { connection } = preview
  if (connection) await request('release', { connection, document })
}

export async function executePython(owner: object, connection: string, code: string) {
  const document = documents.get(owner)
  if (!preview.enabled || !document || connection !== preview.connection || preview.running) {
    throw new Error('disconnected')
  }
  publish({ ...preview, running: document, reconnected: false })
  try {
    return await request<Execution>('execute', { connection, document, code })
  } catch (error) {
    if (preview.connection === connection) {
      if (error === 'disabled') applyFlag(false)
      else if (error === 'disconnected' || error === 'unavailable' || error === 'auth') {
        // The kernel might already have run this code. Reconnect, but
        // leave it to the user to review and explicitly run it again.
        await disconnectJupyter(preview.source !== 'manual')
      }
    }
    throw error
  } finally {
    if (preview.connection === connection) publish({ ...preview, running: undefined })
  }
}
