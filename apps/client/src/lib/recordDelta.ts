// Deciding how much of a repository has to be fetched again.
//
// The listing is compared by id and last change, so an unchanged record costs a
// few bytes instead of its whole body.

export interface RecordStamp {
  id: string
  updatedAt: string
}

export interface RecordSyncState {
  /** Everything outside a record that changes how it is drawn. */
  schema: string
  /** When the repository was last listed in full. */
  fullAt: number
}

/** Catches any change the timestamps cannot show. */
export const FULL_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000

/** Beyond this, listing the repository again is cheaper than naming records. */
export const MAX_DELTA_RECORDS = 50

/**
 * A computed value changes when another record does, which leaves this
 * record's timestamp where it was.
 */
export function hasComputedProperty(properties: readonly { typ: string }[]): boolean {
  return properties.some((property) => /formula|rollup/i.test(property.typ))
}

/**
 * Bump when a stored record gains a field that has to be read again from the
 * server, so a device's older copies are listed in full once.
 * 2: `statusKnown`.
 */
const RECORD_FORMAT_VERSION = 2

export function recordSchemaSignature(
  repoName: string,
  properties: readonly unknown[],
): string {
  return JSON.stringify([RECORD_FORMAT_VERSION, repoName, properties])
}

export function canReuseRecords(
  state: RecordSyncState | undefined,
  schema: string,
  now: number,
): boolean {
  return Boolean(state && state.schema === schema && now - state.fullAt < FULL_SYNC_INTERVAL_MS)
}

/** Which listed records the local copy is missing or behind on. */
export function changedRecordIds(
  stamps: readonly RecordStamp[],
  local: ReadonlyMap<string, { updatedAt: string }>,
): string[] {
  return stamps
    .filter((stamp) => local.get(stamp.id)?.updatedAt !== stamp.updatedAt)
    .map((stamp) => stamp.id)
}

const storageKey = (databaseId: string) => `library-record-sync:${databaseId}`

export function readRecordSyncState(databaseId: string): RecordSyncState | undefined {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey(databaseId)) ?? 'null') as RecordSyncState | null
    return stored && typeof stored.schema === 'string' && typeof stored.fullAt === 'number'
      ? stored
      : undefined
  } catch {
    return undefined
  }
}

export function writeRecordSyncState(databaseId: string, state: RecordSyncState | undefined): void {
  try {
    if (state) localStorage.setItem(storageKey(databaseId), JSON.stringify(state))
    else localStorage.removeItem(storageKey(databaseId))
  } catch {
    // Without the state the next start lists the repository in full.
  }
}
