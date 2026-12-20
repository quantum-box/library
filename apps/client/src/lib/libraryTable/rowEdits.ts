import { RecordApiError, type LibraryDataItem } from '../recordsApi'

type Item = LibraryDataItem
type Patch = Pick<Item, 'propertyData'> & { name?: string }
type Write = (patch: Item, nameChanged: boolean) => Promise<Item>
type Entry = {
  confirmed: Item
  draft: Item
  queued: Patch
  error?: Error
  conflicted?: boolean
  pageWrite?: symbol
  write?: Write
}

function mergeValues(base: Item['propertyData'], changes: Item['propertyData']) {
  const values = new Map(base.map((entry) => [entry.propertyId, entry]))
  for (const entry of changes) values.set(entry.propertyId, entry)
  return [...values.values()]
}

function apply(base: Item, patch: Patch): Item {
  return {
    ...base,
    name: patch.name ?? base.name,
    propertyData: mergeValues(base.propertyData, patch.propertyData),
  }
}

function combine(first: Patch, last: Patch): Patch {
  return { ...first, ...last, propertyData: mergeValues(first.propertyData, last.propertyData) }
}

/** A mutation can return only part of the record. Accumulate confirmations
 * separately from unsaved changes, including explicit clears. */
export function savedRow(previous: Item, sent: Pick<Item, 'propertyData'>, result: Item): Item {
  return {
    ...previous, ...result,
    propertyData: mergeValues(previous.propertyData, [...sent.propertyData, ...result.propertyData]),
  }
}

type FailedFields = ReadonlyMap<string | undefined, string>

function rejectedFields(draft: Item, failures: FailedFields): Patch {
  return {
    ...(failures.has(undefined) ? { name: draft.name } : {}),
    propertyData: draft.propertyData.filter(({ propertyId }) => failures.has(propertyId)),
  }
}

export function pageWithDraft(confirmed: Item, draft: Item, failures: FailedFields) {
  return failures.size ? apply(confirmed, rejectedFields(draft, failures)) : confirmed
}

function changes(previous: Item, next: Item): Patch {
  const byId = new Map(previous.propertyData.map((entry) => [entry.propertyId, entry.value]))
  return {
    ...(previous.name !== next.name ? { name: next.name } : {}),
    propertyData: next.propertyData.filter(({ propertyId, value }) => {
      const old = byId.get(propertyId)
      return old !== value && JSON.stringify(old) !== JSON.stringify(value)
    }),
  }
}

/**
 * A separate lane per row. Only send the cells that actually changed. While a
 * write is in flight, later edits overlay its answer and form one more patch.
 * Keep failed edits in memory, separate from the confirmed read cache.
 */
export class RowEdits {
  private rows = new Map<string, Entry>()
  private listeners = new Set<() => void>()
  private commits = new Set<(saved: Item, previous: Item) => void>()
  // The table can wrap a row with tree metadata but keeps its propertyData.
  // A fetch creates a different array, so a refresh cannot pass as our write.
  private acknowledgements = new WeakMap<Item['propertyData'], {
    from: string; to: string; fields: Set<string>
  }>()

  snapshot = (): ReadonlyMap<string, Entry> => this.rows

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  onCommit(listener: (saved: Item, previous: Item) => void) {
    this.commits.add(listener)
    return () => { this.commits.delete(listener) }
  }

  /** A second cell may open before our first save is acknowledged. Use the
   * confirmed version only when that exact save left the second cell alone. */
  canCommit(previous: Item, next: Item, baseVersion = previous.recordVersion) {
    if (baseVersion === previous.recordVersion) return true
    const own = this.acknowledgements.get(previous.propertyData)
    if (!own || own.from !== baseVersion || own.to !== previous.recordVersion) return false
    const patch = changes(previous, next)
    return patch.name === undefined && patch.propertyData.every(({ propertyId }) => !own.fields.has(propertyId))
  }

  private publish(id: string, entry?: Entry) {
    this.rows = new Map(this.rows)
    if (entry) this.rows.set(id, entry)
    else this.rows.delete(id)
    for (const listener of this.listeners) listener()
  }

  edit(previous: Item, next: Item, write: Write) {
    const patch = changes(previous, next)
    if (patch.name === undefined && !patch.propertyData.length) return
    const current = this.rows.get(next.id)
    if (current?.conflicted) return
    this.publish(next.id, {
      confirmed: current?.confirmed ?? previous,
      draft: apply(current?.draft ?? previous, patch),
      queued: current ? combine(current.queued, patch) : patch,
      pageWrite: current?.pageWrite,
      write,
    })
    if (!current || current.error) void this.flush(next.id, write)
  }

  /** The page editor already serializes its saves, including Live checkpoints.
   * Mirror its pending values here so returning to any view is immediate.
   * Later table edits can queue behind it without racing the editor. */
  beginPageWrite(previous: Item, draft: Item) {
    const { id } = draft
    const current = this.rows.get(id)
    const pageWrite = Symbol()
    this.publish(id, {
      confirmed: current?.confirmed ?? previous,
      draft,
      pageWrite,
      queued: { propertyData: [] },
    })
    return (confirmed: Item, failures: FailedFields, conflicted = false) => {
      const entry = this.rows.get(id)
      if (entry?.pageWrite !== pageWrite) return
      if (!failures.size) {
        this.commit(confirmed, entry)
        return
      }
      // Discard returns to what succeeded, even for two quick changes to
      // the same field. A later edit in the table still takes precedence.
      const queued = combine(rejectedFields(draft, failures), entry.queued)
      for (const listener of this.commits) listener(confirmed, entry.confirmed)
      this.publish(id, {
        confirmed, queued, draft: apply(confirmed, queued), conflicted,
        error: new Error(failures.values().next().value),
      })
    }
  }

  /** Capture what the reader just edited, even if the save finishes while
   * the cache opens. A listing's truncated body must never replace a full
   * document the device remembers. */
  opening(id: string) {
    const entry = this.rows.get(id)
    if (!entry) return
    const { confirmed, draft, error } = entry
    const delta = changes(confirmed, draft)
    return {
      saving: !error,
      merge: (cached: Item | null) => cached ? apply(cached, delta) : draft,
    }
  }

  /** History navigation can reopen a page before its last save has settled. */
  whenSettled(id: string) {
    const settled = () => !this.rows.has(id) || this.rows.get(id)?.error
    if (settled()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const unsubscribe = this.subscribe(() => {
        if (!settled()) return
        unsubscribe()
        resolve()
      })
    })
  }

  restoreFailed(item: Item, failures: Map<string | undefined, string>) {
    const entry = this.rows.get(item.id)
    if (!entry?.error) return item
    const { queued, error } = entry
    if (queued.name !== undefined) failures.set(undefined, error.message)
    for (const { propertyId } of queued.propertyData) failures.set(propertyId, error.message)
    // The newly opened page can include someone else's title or an entire
    // body missing from the listing. Retry only our patch over this version.
    const draft = apply(item, queued)
    for (const listener of this.commits) listener(item, entry.confirmed)
    this.publish(item.id, { ...entry, confirmed: item, draft })
    return draft
  }

  retry(id: string, write: Write) {
    const entry = this.rows.get(id)
    if (entry?.error && !entry.conflicted) void this.flush(id, write)
  }

  discard(id: string) {
    if (this.rows.get(id)?.error) this.publish(id)
  }

  private async flush(id: string, write: Write) {
    const entry = this.rows.get(id)!
    const sent = entry.queued
    this.publish(id, { ...entry, error: undefined, queued: { propertyData: [] } })
    let result: Item
    try {
      // Only advance the base once the preceding write has been confirmed.
      result = await write({
        id, name: entry.draft.name, propertyData: sent.propertyData, recordVersion: entry.confirmed.recordVersion,
      }, sent.name !== undefined)
    } catch (error) {
      const current = this.rows.get(id)!
      this.publish(id, {
        ...current,
        queued: combine(sent, current.queued),
        conflicted: error instanceof RecordApiError && error.status === 409,
        error: error instanceof Error ? error : new Error(String(error)),
      })
      return
    }
    const current = this.rows.get(id)!
    const saved = savedRow(entry.confirmed, sent, result)
    if (entry.confirmed.recordVersion && saved.recordVersion) {
      this.acknowledgements.set(saved.propertyData, {
        from: entry.confirmed.recordVersion, to: saved.recordVersion,
        fields: new Set(changes(entry.confirmed, saved).propertyData.map(({ propertyId }) => propertyId)),
      })
    }
    this.commit(saved, current)
  }

  private commit(confirmed: Item, current: Entry) {
    const { queued, write } = current
    const { id } = confirmed
    const final = !queued.propertyData.length && queued.name === undefined
    for (const listener of this.commits) listener(confirmed, current.confirmed)
    if (final || !write) {
      this.publish(id)
      return
    }
    this.publish(id, { confirmed, draft: apply(confirmed, queued), queued, write })
    void this.flush(id, write)
  }
}
