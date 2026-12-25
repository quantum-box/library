import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { t, type MessageKey } from '../../i18n'
import { isDesktopApp } from '../appUpdate'
import type { Execution, NotebookContents } from '../notebook'
import { isTauriRuntime } from './windowTabs'

export interface LocalFolder {
  id: string
  path: string
  name: string
  last: LocalSelection | null
}

export type LocalNote = { path: string; revision: string; handle: string } & (
  | { markdown: string }
  | { notebook: NotebookContents }
)

type CellResult = Pick<Execution, 'outputs' | 'execution_count' | 'formats'>
export type NotebookEdit =
  | { kind: 'existing'; index: number; source?: string; result?: CellResult }
  | { kind: 'code'; source: string; result?: CellResult }
  | { kind: 'markdown'; source: string }

export type LocalRoot = 'files' | 'notes'
export type LocalDocumentKind = 'markdown' | 'notebook'
export type OpenNote = LocalNote & { root: LocalRoot; created?: boolean }
export type LocalSelection = { path: string; root: LocalRoot }
export type LocalLocation = LocalFolder | LocalNote

export interface LocalHistory {
  places: { id: string; kind: 'folder' | 'file'; path: string; files: LocalSelection[] }[]
  saved: boolean
}

export interface LocalListing {
  entries: { path: string; directory: boolean }[]
  limited: boolean
}

export interface LocalPreview {
  path: string
  text: string | null
  truncated: boolean
}

const errors = new Map<unknown, MessageKey>([
  ['invalid_path', 'local.invalidPath'],
  ['missing', 'local.missing'],
  ['too_large', 'local.tooLarge'],
  ['invalid_encoding', 'local.invalidEncoding'],
  ['invalid_notebook', 'notebook.invalid'],
  ['notebook_too_large', 'notebook.tooLarge'],
  ['already_exists', 'local.alreadyExists'],
  ['create_failed', 'local.createFailed'],
  ['document_conflict', 'notebook.conflict'],
  ['document_save', 'notebook.saveFailed'],
  ['invalid_manifest', 'local.invalidManifest'],
  ['folder_changed', 'local.folderChanged'],
  ['history', 'local.historyError'],
])

export function localWorkspaceError(reason: unknown): MessageKey {
  return errors.get(reason) ?? 'local.unavailable'
}

export function supportsLocalWorkspace() {
  return isDesktopApp() && isTauriRuntime()
}

export function isLocalWorkspaceEntry(pathname: string) {
  return supportsLocalWorkspace() && ['/', '/local', '/local/'].includes(pathname)
}

export function chooseLocalFolder() {
  return invoke<LocalFolder | null>('local_workspace', { request: { action: 'choose_folder' } })
}

export function chooseLocalNote() {
  return invoke<LocalNote | null>('local_workspace', { request: { action: 'choose_file' } })
}

export function createLocalDocument(kind: LocalDocumentKind, destination?: LocalSelection & { folder: string }) {
  const target = destination ?? { suggested_name: t('common.untitled') }
  return invoke<LocalNote | null>('local_workspace', { request: { action: 'create', kind, destination: target } })
}

export function restoreLocalWorkspace() {
  return invoke<LocalLocation | null>('local_workspace', { request: { action: 'restore' } })
}

export function recentLocalWorkspaces() {
  return invoke<LocalHistory>('local_workspace', { request: { action: 'recent' } })
}

export function reopenLocalWorkspace(id: string) {
  return invoke<LocalLocation>('local_workspace', { request: { action: 'reopen', id } })
}

export function clearLocalHistory() {
  return invoke<void>('local_workspace', { request: { action: 'clear_recent' } })
}

export function returnToLocalNote(folder: LocalFolder, { path, root }: LocalSelection) {
  return invoke<void>('local_workspace', { request: { action: 'back_to_note', folder: folder.id, path, root } })
}

export async function listLocalFiles(folder: LocalFolder, root: LocalRoot, path: string, query: string): Promise<LocalListing> {
  if (root === 'notes') {
    const notes = await invoke<string[]>('local_workspace', { request: { action: 'list', folder: folder.id, query } })
    return { entries: notes.map((path) => ({ path, directory: false })), limited: false }
  }
  return invoke<LocalListing>('local_workspace', { request: { action: 'explore', folder: folder.id, path, query } })
}

export function readLocalNote(folder: LocalFolder, path: string, root: LocalRoot) {
  return invoke<LocalNote>('local_workspace', { request: { action: 'read', folder: folder.id, path, root } })
}

export function saveLocalNotebook(handle: string, revision: string, cells: NotebookEdit[]) {
  return invoke<{ revision: string }>('local_workspace', {
    request: { action: 'save_notebook', handle, revision, cells },
  })
}

export function saveLocalMarkdown(handle: string, revision: string, markdown: string) {
  return invoke<{ revision: string }>('local_workspace', {
    request: { action: 'save_markdown', handle, revision, markdown },
  })
}

export function markDocumentDirty(handle: string, dirty: boolean) {
  return invoke<void>('local_workspace', { request: { action: 'document_dirty', handle, dirty } })
}

export function onDocumentClose(callback: (handle: string) => void) {
  return listen<string>('library-document-close', ({ payload }) => callback(payload))
}

export function finishDocumentClose(handle: string, confirmed: boolean) {
  return invoke<void>('local_workspace', { request: { action: 'finish_document_close', handle, confirmed } })
}

export function previewLocalFile(folder: LocalFolder, path: string) {
  return invoke<LocalPreview>('local_workspace', { request: { action: 'preview', folder: folder.id, path } })
}
