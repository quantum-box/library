import type { LiveBodySaveState } from '../photonLive/liveBody'

export type RecordSaveStatus = 'failed' | 'offline' | 'saving' | 'unsaved' | 'saved'

export interface RecordSaveInput {
  /** Title, properties and ordinary body saves, which share one queue. */
  saveState: 'idle' | 'saving' | 'saved' | 'failed'
  /** The editor holds body input it has not handed to any save yet. */
  bodyPending: boolean
  /** The body holds changes waiting for the person to save them. */
  bodyUnsaved?: boolean
  /** What Live says about the body; `idle` when Live does not carry it. */
  liveBody: LiveBodySaveState
  /** Live has lost its room. */
  offline: boolean
  /** The record on screen is what the Library holds, with no save needed. */
  clean: boolean
}

/**
 * The one thing the data screen header says about saving.
 *
 * `saved` is the last answer, given only when no part of the record is still
 * on its way. A failure comes first: it needs the person, and a later edit
 * to another field must not cover it.
 */
export function recordSaveStatus({
  saveState, bodyPending, bodyUnsaved = false, liveBody, offline, clean,
}: RecordSaveInput): RecordSaveStatus | null {
  if (saveState === 'failed') return 'failed'
  // The offline message promises the edits will sync. A draft in conflict
  // may not, so it is not covered by that promise.
  if (offline && liveBody !== 'unsaved' && !bodyUnsaved) return 'offline'
  if (saveState === 'saving' || bodyPending || liveBody === 'saving') return 'saving'
  if (liveBody === 'unsaved' || bodyUnsaved) return 'unsaved'
  if (saveState === 'saved' || liveBody === 'saved' || clean) return 'saved'
  return null
}
