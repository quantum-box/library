import { invoke } from '@tauri-apps/api/core'
import { isDesktopApp } from '../appUpdate'
import { isTauriRuntime } from './windowTabs'

export interface LocalFolder {
  path: string
  name: string
}

export interface LocalNote {
  path: string
  markdown: string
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

export function listLocalNotes(folder: LocalFolder, query: string) {
  return invoke<string[]>('local_workspace', { request: { action: 'list', folder: folder.path, query } })
}

export function readLocalNote(folder: LocalFolder, path: string) {
  return invoke<LocalNote>('local_workspace', { request: { action: 'read', folder: folder.path, path } })
}
