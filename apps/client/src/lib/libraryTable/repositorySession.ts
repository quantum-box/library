import type { DatabaseRecord } from '../../data/mock'
import type { TimelinePosition } from '../databaseViews/timelineLayout'
import { RowEdits } from './rowEdits'

export type RepositoryPosition = { top: number; left: number; opened: Set<string> }

export class RepositorySession {
  readonly edits = new RowEdits()
  readonly positions = new Map<string, RepositoryPosition>()
  readonly boards = new Map<string, number>()
  readonly timelines = new Map<string, TimelinePosition>()
  private drafts = new Map<string, string>()
  private listeners = new Set<() => void>()

  // Keep unsubmitted titles in the signed-in workspace. Only the input
  // subscribes so typing does not render the entire table on every key.
  subscribeToDrafts = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  draft(view: string) {
    return this.drafts.get(view) ?? null
  }

  setDraft(view: string, name: string | null) {
    if (name === null) this.drafts.delete(view)
    else this.drafts.set(view, name)
    for (const listener of this.listeners) listener()
  }

  hasChanges() {
    return this.edits.snapshot().size > 0 || [...this.drafts.values()].some((name) => name.trim())
  }
}

/** One in-memory registry per signed-in workspace. A failed edit remains
 * available after going to another repository and back, never across logins. */
export class RepositorySessions {
  private sessions = new Map<string, RepositorySession>()

  get(database: string, operator?: string) {
    const key = JSON.stringify([operator, database])
    let session = this.sessions.get(key)
    if (!session) {
      session = new RepositorySession()
      this.sessions.set(key, session)
    }
    return session
  }

  beforeUnload = (event: BeforeUnloadEvent) => {
    for (const session of this.sessions.values()) {
      if (!session.hasChanges()) continue
      event.preventDefault()
      event.returnValue = true
      break
    }
  }
}

export function recordRevision(record: DatabaseRecord) {
  return JSON.stringify([record.updatedAt, record.title])
}

export function sameRevisions(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>) {
  if (left.size !== right.size) return false
  for (const [id, revision] of left) {
    if (right.get(id) !== revision) return false
  }
  return true
}
