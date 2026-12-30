/**
 * The local-first store, on top of `@quantum-box/photon`.
 *
 * This file used to be a 1,552-line reimplementation of that package: its own
 * PGlite schema, operation log, projection, cursor handling, push/pull cycle
 * and decision handling, plus four runtime paths. All of it now comes from the
 * published engine; what is left here is the wiring that is genuinely this
 * app's — which collections exist, where the data lives, and how a request is
 * authorized.
 *
 * The exported functions keep the shapes their callers already use, so
 * `recordsApi`, `docsApi`, `attachmentsApi` and the sync dashboard did not have
 * to change alongside the swap.
 */

import {
  createPhotonClient,
  createSharedLocalStore,
  newId,
  sharedStoreSupported,
  type AckResult,
  type Conflict,
  type LocalStore,
  type MutationHandle,
  type PhotonClient,
  type PhotonRecord,
  type SyncTransport,
} from '@quantum-box/photon'
import type { PhotonKernelModule } from '@quantum-box/photon'
import { loadPhotonKernel } from '@quantum-box/photon/wasm'

import { appKitConfig } from '../../app/kitConfig'
import { withTimeout } from '../withTimeout'
import { openPGliteStore } from './openPGliteStore'
import {
  LAZY_LIBRARY_COLLECTIONS,
  LIBRARY_REPOSITORIES_COLLECTION,
  type LibraryRecordsRepository,
  rememberLibraryRepositories,
  resolveLibraryCollection,
} from './libraryCollections'
import {
  LEGACY_ENGINE_DATA_DIR,
  isCarriedCollection,
  migrateLegacyEngineData,
} from './legacyMigration'

export type PhotonEngineMutationKind = 'upsert' | 'patch' | 'delete'

export interface PhotonEngineRecord<T = unknown> {
  scope: string
  collection: string
  recordId: string
  value: T
  deleted: boolean
  updatedAt: string
}

export interface ClientEngineDebugState {
  scope: string
  records: number
  cursor: {
    remote: string
    position: number
    updatedAtMs: number
  } | null
  operations: {
    pending: number
    accepted: number
    rejected: number
    conflict: number
    total: number
  }
  recentOperations: Array<{
    operationId: string
    collection: string
    recordId: string
    status: string
    localSequence: number
    createdAt: string
    kind: string
    remoteSequence: number | null
    error: unknown | null
  }>
}

const engineScope = appKitConfig.workspace.scope
const engineActorId = `${appKitConfig.tenant.id}:${appKitConfig.workspace.id}:${appKitConfig.app.id}-client`

/**
 * A new data directory, not the one the old implementation used.
 *
 * The two schemas share table names but not columns — the old
 * `photon_engine_records` declares `value_json` and `updated_at` NOT NULL and
 * the engine writes neither, so its first insert into a pre-existing table
 * fails, and `CREATE TABLE IF NOT EXISTS` does not repair that. Opening a
 * fresh directory and carrying the data across leaves the old one intact to
 * roll back to. See `legacyMigration.ts`.
 */
const engineDataDir = `${LEGACY_ENGINE_DATA_DIR}-v2`

let clientPromise: Promise<PhotonClient> | null = null
// After a failed open, every cache miss on the page used to start Postgres
// again. Share that result for the startup burst, then allow a fresh attempt.
const OPEN_RETRY_MS = 10_000
let retryAt = 0

/**
 * The same client, once `clientPromise` has settled on one.
 *
 * Held so a read can be answered in the render that asks for it. A screen
 * that awaits even an in-memory answer draws one frame of "loading" first,
 * and a screen that is revisited is exactly the one that should not.
 */
let builtClient: PhotonClient | null = null

/**
 * The carry-over, running alongside the client rather than in front of it.
 *
 * `migrateLegacyEngineData` never rejects, so awaiting this adds no failure
 * mode — only the wait, and only where the wait is owed. See `engineFor`.
 */
let legacyCarryOver: Promise<void> | null = null

/**
 * Test seam. A test supplies an in-memory store and its own transport rather
 * than opening IndexedDB and talking to a server; nothing else about the
 * client changes, so the code under test is the code that ships.
 */
interface EngineOverrides {
  storage?: LocalStore
  kernel?: PhotonKernelModule
  transport?: SyncTransport
  skipLegacyMigration?: boolean
}
let overrides: EngineOverrides | null = null

async function engine(): Promise<PhotonClient> {
  if (!clientPromise || (retryAt && Date.now() >= retryAt)) {
    retryAt = 0
    const building = build().then(
      (client) => {
        // A reset while this was building has already moved on to another
        // client, or to none.
        if (clientPromise === building) builtClient = client
        return client
      },
      (error: unknown) => {
        if (clientPromise === building) retryAt = Date.now() + OPEN_RETRY_MS
        throw error
      }
    )
    clientPromise = building
  }
  return clientPromise
}

/**
 * The client, ready for this collection.
 *
 * The carry-over used to be awaited inside `build`, which meant the first read
 * or write of *any* collection queued behind it — `records` included, which
 * the carry-over never touches and which the first screen is drawn from. On a
 * browser with no old store to carry that was a `MIGRATION_TIMEOUT_MS` stall
 * bolted onto the front of hydration and of every create, and the Library API
 * request it was attached to had already returned.
 *
 * So only `documents` and `attachments` wait: they are what the carry-over
 * writes, and a read that overtook it would report a document the user still
 * has as missing.
 */
async function engineFor(collection: string): Promise<PhotonClient> {
  const client = await engine()
  if (isCarriedCollection(collection)) await legacyCarryOver
  return client
}

async function prepareStore(store: LocalStore): Promise<LocalStore> {
  try {
    await store.migrate()
    return store
  } catch (error) {
    await store.close().catch(() => undefined)
    throw error
  }
}

async function openEngineStore(): Promise<LocalStore> {
  const open = () => openPGliteStore(engineDataDir)
  if (!globalThis.navigator?.locks || !sharedStoreSupported()) return open()

  // Only the tab holding the Web Lock opens PGlite. A follower can take
  // over long after bootstrap, so replay the journal before serving it.
  const shared = await createSharedLocalStore({
    key: engineDataDir,
    open: async () => prepareStore(await open()),
  })
  // A shared handle can be returned while its owner is still starting.
  // Wait for that open to succeed before Photon registers a live client:
  // an aborted start during bootstrap would block the next attempt.
  return shared.isOwner ? shared : prepareStore(shared)
}

async function build(): Promise<PhotonClient> {
  const kernel = overrides?.kernel ?? await loadPhotonKernel()
  const storage = overrides?.storage ?? await openEngineStore()

  const client = await createPhotonClient({
    scope: engineScope,
    actorId: engineActorId,
    storage,
    kernel,
    // No engine transport: library-api no longer serves `/api/engine/*`.
    //
    // Only `attachments` is still an engine-native collection, and it has
    // never had a server side worth reaching -- its upload half was never
    // written, so the bytes have always stayed in the browser. Pointing a
    // transport at a route that no longer exists would just 404 on a timer.
    // Repository data is unaffected: `resolveLibraryCollection` marks it
    // `rest-backed`, which keeps the durable log, the offline queue and
    // rollback, and pushes through the app's own REST API.
    transport: overrides?.transport,
    // Records are partitioned one collection per repository, and the set of
    // repositories is only known at runtime — so the collections cannot be
    // named when the client is built. The resolver is asked for each one as it
    // is encountered instead. See `libraryCollections`.
    resolveCollection: resolveLibraryCollection,
    // Declared by name, not resolved: `bootstrap` can only skip a lazy
    // collection it knows the name of before it starts.
    collections: Object.fromEntries(
      LAZY_LIBRARY_COLLECTIONS.map((collection) => [
        collection,
        { mode: 'engine-native', hydration: 'lazy' } as const,
      ])
    ),
    // Sync runs when a caller asks for it, as it did before — except while
    // something is queued, which `followQueue` handles.
    sync: { autoStart: false },
  }).catch(async (error: unknown) => {
    // A failed bootstrap must not leave this tab holding the shared store.
    await storage.close().catch(() => undefined)
    throw error
  })

  // Stop as soon as the queue drains. Started in `followQueue`, and the pair
  // is what keeps the loop's cost proportional to there being unsent work.
  client.sync.subscribe(() => {
    if (client.pendingCount() === 0) client.sync.stop()
  })

  // Before the client is handed out, and so before anything can ask
  // `resolveCollection` about a `data:` collection: the resolver is consulted
  // once per name and its answer is kept, so a repository learned later than
  // its own collection would be learned too late.
  await restoreKnownRepositories(client).catch(async (error: unknown) => {
    await client.close().catch(() => undefined)
    throw error
  })

  legacyCarryOver = overrides?.skipLegacyMigration
    ? Promise.resolve()
    // `migrateLegacyEngineData` reports its own failures and resolves anyway;
    // the catch keeps that true here, where the promise is held and may never
    // be awaited, rather than resting on a promise made in another file.
    : migrateLegacyEngineData(client).catch(() => undefined)
  return client
}

/**
 * Re-learn the repositories a previous session recorded.
 *
 * This is the whole reason the repository list is stored locally: it names the
 * collections, and an offline start cannot ask the Library API what they are.
 * Without it a cold offline load would find no collection to read and show an
 * empty workspace while holding every record on disk.
 */
async function restoreKnownRepositories(client: PhotonClient): Promise<void> {
  await client.hydrateCollection(LIBRARY_REPOSITORIES_COLLECTION)
  const query = client.query<LibraryRecordsRepository>({
    collection: LIBRARY_REPOSITORIES_COLLECTION,
  })
  try {
    rememberLibraryRepositories(
      query
        .getSnapshot()
        .data.filter((record) => record.deletedAt == null)
        .map((record) => record.value)
    )
  } finally {
    query.destroy()
  }
}

function toEngineRecord<T>(record: PhotonRecord<T>): PhotonEngineRecord<T> {
  return {
    scope: engineScope,
    collection: record.key.collection,
    recordId: record.key.record_id,
    value: record.value,
    deleted: record.deletedAt != null,
    updatedAt: String(record.version.wall_time_ms),
  }
}

/**
 * A verdict that arrived after the write reporting it had already returned.
 *
 * Carries what the server said and which record it said it about, and
 * deliberately not the record itself. The engine's own value is not
 * authoritative at this moment:
 *
 * - `reproject` rebuilds a rolled-back record from its **accepted local
 *   operations**, and a record that reached this client through `ingest` has
 *   none — the Library API is its author, not this client. Replaying nothing
 *   produces nothing, so a rejected edit of an ordinary listed record removes
 *   it from the projection outright.
 * - The value that is authoritative arrives with the pull, and
 *   `createRestTransport.pull` serves one collection per cycle round-robin.
 *   Waiting for the cycle to end therefore says nothing about whether *this*
 *   record's collection was among the ones refreshed.
 *
 * So the verdict is what gets announced, and reconciling is left to whoever
 * can ask the record's actual authority.
 */
export interface ClientEngineSettlement {
  status: 'accepted' | 'rejected' | 'conflict'
  collection: string
  recordId: string
  reason?: string
  conflictId?: string
}

type ClientEngineSettlementListener = (
  settlement: ClientEngineSettlement
) => void

/**
 * Held here rather than on the client, because a listener outlives one.
 *
 * The client is built lazily and rebuilt after a `__testOnly.reset`, and a
 * subscriber has no way to know when either happens — subscribing through the
 * client would mean either forcing a build (a WASM fetch and an IndexedDB
 * open) at subscribe time, or losing the subscription on the next rebuild.
 */
const settlementListeners = new Set<ClientEngineSettlementListener>()

/**
 * Watch the verdicts that arrive after the write has returned.
 *
 * Every write here reports what the server said, and its caller acts on that
 * return value — except one. A write made offline, or while the server is
 * down, is reported `queued`: the operation is durable and the record is on
 * screen, and the verdict comes a sync cycle later, once the network is back.
 * By then the call that made it is long gone, so the rejection, the conflict
 * or the server-assigned identifier reaches Photon's projection and stops
 * there, leaving every projection built on top of it holding what the write
 * optimistically drew.
 *
 * Only queued writes are announced. A verdict that arrives inside the call is
 * already the caller's to handle, and announcing it again would report a
 * failure the caller has just reported more precisely.
 */
export function subscribeClientEngineSettlements(
  listener: ClientEngineSettlementListener
): () => void {
  settlementListeners.add(listener)
  return () => {
    settlementListeners.delete(listener)
  }
}

/**
 * Wait out a queued write and tell the subscribers what became of it.
 *
 * `handle.settled` resolves whenever the verdict lands, which for a write made
 * offline is the cycle after the network returns. Nothing is awaiting it by
 * then — `pushMutation` reported `queued` and returned — so this is where that
 * promise is finally read.
 */
async function announceSettlement(
  handle: MutationHandle<unknown>,
  collection: string,
  recordId: string
): Promise<void> {
  const decision = await handle.settled.then(
    (result) => result,
    () => null
  )
  if (!decision) return

  const settlement: ClientEngineSettlement = {
    status: decision.status,
    collection,
    recordId,
    ...(decision.status === 'rejected' ? { reason: decision.reason } : {}),
    ...(decision.status === 'conflict' ? { conflictId: decision.conflictId } : {}),
  }
  for (const listener of settlementListeners) listener(settlement)
}

/**
 * The records in a collection carrying a local write the server has not
 * acknowledged.
 *
 * A listing from the record's authority cannot mention a record that has never
 * reached it, so reconciling against one would delete a create made offline.
 * `pending` is the projection's own account of which records those are.
 */
export async function pendingClientEngineRecordIds(
  collection: string
): Promise<string[]> {
  const client = await engineFor(collection)
  await client.hydrateCollection(collection)
  const query = client.query({ collection })
  try {
    return query
      .getSnapshot()
      .data.filter((record) => record.pending)
      .map((record) => record.key.record_id)
  } finally {
    query.destroy()
  }
}

export async function listClientEngineRecords<T>(
  collection: string
): Promise<PhotonEngineRecord<T>[]> {
  const client = await engineFor(collection)
  await client.hydrateCollection(collection)
  const query = client.query<T>({ collection })
  try {
    return query
      .getSnapshot()
      .data.filter((record) => record.deletedAt == null)
      .map((record) => toEngineRecord<T>(record))
  } finally {
    query.destroy()
  }
}

export async function getClientEngineRecord<T>(
  collection: string,
  recordId: string
): Promise<PhotonEngineRecord<T> | null> {
  const client = await engineFor(collection)
  await client.hydrateCollection(collection)
  const query = client.liveRecord<T>(collection, recordId)
  try {
    const record = query.getSnapshot().data
    if (!record || record.deletedAt != null) return null
    return toEngineRecord<T>(record)
  } finally {
    query.destroy()
  }
}

/**
 * Load a lazily hydrated collection into the projection, without reading it.
 *
 * For a screen that will want to `peekClientEngineRecord` from it soon: the
 * peek only answers once the collection is in, and this is how it gets there
 * before it is asked rather than after.
 */
export async function hydrateClientEngineCollection(collection: string): Promise<void> {
  const client = await engineFor(collection)
  await client.hydrateCollection(collection)
}

/**
 * A record, read without waiting — or null when that would mean waiting.
 *
 * Answers only from a client that is already built, and only for a
 * collection whose records are already in the projection. Anything else
 * (the first read of a session, a carried collection still being carried)
 * is reported as absent rather than awaited: this is for drawing what is
 * already known in the render that asks, and `getClientEngineRecord` is the
 * read for everything else.
 */
export function peekClientEngineRecord<T>(
  collection: string,
  recordId: string
): PhotonEngineRecord<T> | null {
  const client = builtClient
  if (!client || isCarriedCollection(collection)) return null
  const query = client.liveRecord<T>(collection, recordId)
  try {
    const record = query.getSnapshot().data
    if (!record || record.deletedAt != null) return null
    return toEngineRecord<T>(record)
  } finally {
    query.destroy()
  }
}

/**
 * Photon projects an ingested value immediately and marks it durable after
 * the commit. A reload in between can still see the previous value. Only
 * acknowledged edits wait here, and a broken cache must not block them.
 */
export async function waitForCachedRecord(collection: string, recordId: string): Promise<void> {
  const query = builtClient?.liveRecord(collection, recordId)
  if (!query) return
  try {
    if (query.getSnapshot().data?.durable !== false) return
    const committed = new Promise<void>((resolve) => {
      query.subscribe(() => {
        if (query.getSnapshot().data?.durable !== false) resolve()
      })
    })
    await withTimeout(committed, 3_000)
  } finally {
    query.destroy()
  }
}

export async function upsertClientEngineRecord<T>(
  collection: string,
  recordId: string,
  value: T
): Promise<PhotonEngineRecord<T>> {
  const client = await engineFor(collection)
  const handle = client.upsert<T>(collection, recordId, value)
  const stored = (await handle.local) ?? handle.optimistic
  if (!stored) throw new Error(`upsert produced no record for ${collection}/${recordId}`)
  return toEngineRecord<T>(stored)
}

export async function patchClientEngineRecord<T>(
  collection: string,
  recordId: string,
  fields: Partial<T>
): Promise<PhotonEngineRecord<T> | null> {
  const client = await engineFor(collection)
  const existing = await getClientEngineRecord<T>(collection, recordId)
  if (!existing) return null
  const handle = client.patch<T>(collection, recordId, fields)
  const stored = (await handle.local) ?? handle.optimistic
  return stored ? toEngineRecord<T>(stored) : null
}

export async function deleteClientEngineRecord(
  collection: string,
  recordId: string
): Promise<void> {
  const client = await engineFor(collection)
  await client.remove(collection, recordId).local
}

/**
 * What became of a write that was pushed as well as stored.
 *
 * `queued` is the interesting one and it is not a failure: the operation is in
 * the durable log and will go out on a later cycle. It is what an offline
 * write looks like, and what a write looks like while the server is down.
 * Callers show the record and move on.
 *
 * `rejected` means the server refused it and Photon has already replayed the
 * record back to what it was, so `record` is the rolled-back value — `null`
 * when the write was the record's creation. `conflict` means the server had a
 * competing version; the local value is kept on the conflict row in
 * `listClientEngineConflicts`, and the projection returns to the server's.
 */
export interface ClientEngineWriteResult<T> {
  status: 'accepted' | 'queued' | 'rejected' | 'conflict'
  /** The record as it now stands locally, after any rollback. */
  record: PhotonEngineRecord<T> | null
  reason?: string
  conflictId?: string
}

/**
 * Push one just-issued mutation and report what the server said.
 *
 * The verdict is captured before the cycle starts rather than awaited after
 * it, because `handle.settled` only ever resolves when a decision exists —
 * awaiting it directly would hang forever on the offline write this function
 * exists to support. Photon resolves it from inside `handleDecision`, which
 * runs while `syncNow` is still going, so by the time the cycle's promise
 * resumes us the listener below has already run: microtasks queued earlier
 * run first. No decision by then means there was none to have.
 *
 * The whole cycle is awaited, push and pull both. Returning as soon as the
 * decision landed would leave the pull running against a store the caller is
 * free to close, and would report a record the same cycle is about to
 * refresh — the server-assigned identifier arrives on that pull.
 *
 * A transport failure is swallowed: it is not the write's verdict. The
 * operation stays queued and the caller keeps its record.
 */
async function pushMutation<T>(
  handle: MutationHandle<T>
): Promise<ClientEngineWriteResult<T>> {
  const stored = (await handle.local) ?? handle.optimistic

  // A holder rather than a bare `let`: the assignment happens inside a
  // callback, which TypeScript's flow analysis does not follow, so a plain
  // variable would still read as `null` below.
  const settled: { decision: AckResult | null } = { decision: null }
  void handle.settled.then(
    (result) => {
      settled.decision = result
    },
    () => undefined
  )
  await syncClientEngineOperations().catch(() => undefined)
  const decision = settled.decision
  followQueue(await engine())

  const collection = stored?.key.collection
  const recordId = stored?.key.record_id
  const current =
    collection && recordId
      ? await getClientEngineRecord<T>(collection, recordId)
      : stored
        ? toEngineRecord<T>(stored)
        : null

  if (!decision) {
    // The one write whose verdict nobody is holding on to. Everything else
    // here returns a decision the caller acts on; this one is decided on a
    // later cycle, so the wait is handed to `announceSettlement` rather than
    // abandoned.
    if (collection && recordId) {
      void announceSettlement(handle as MutationHandle<unknown>, collection, recordId)
    }
    return { status: 'queued', record: current }
  }
  if (decision.status === 'rejected') {
    return { status: 'rejected', record: current, reason: decision.reason }
  }
  if (decision.status === 'conflict') {
    return { status: 'conflict', record: current, conflictId: decision.conflictId }
  }
  return { status: 'accepted', record: current }
}

/**
 * Run the sync loop while, and only while, something is waiting to go out.
 *
 * `sync.start()` is what installs the `online` listener, the visibility
 * handler and the backoff retry. Without it a write that could not be pushed
 * sits in the durable log until the user happens to make another one — which
 * is not what "it goes out when the network returns" means, and was the gap
 * between what a queued write promised and what it did.
 *
 * Tied to the queue rather than left running, because the loop also polls, and
 * a poll pulls: an idle client would re-list a repository every interval for
 * no reason. Started here when a push leaves something behind, stopped in
 * `build` as soon as the queue drains.
 */
function followQueue(client: PhotonClient): void {
  if (client.pendingCount() > 0) client.sync.start()
}

/**
 * Write a record and push it in one call.
 *
 * The `upsert` kind specifically, not `patch`: it is the only one a
 * `rest-backed` collection routes to `RestResource.upsert`, and therefore the
 * only one whose first write reaches a create-or-update endpoint instead of an
 * update-only one. See `createLibraryRecordsResource` in `recordsApi`.
 */
export async function upsertAndPushClientEngineRecord<T>(
  collection: string,
  recordId: string,
  value: T
): Promise<ClientEngineWriteResult<T>> {
  const client = await engineFor(collection)
  return pushMutation<T>(client.upsert<T>(collection, recordId, value))
}

/**
 * Merge fields into a record and push it.
 *
 * Reports `rejected` with a null record when there is nothing to patch, rather
 * than inventing a base: a patch against an absent record merges into `{}` and
 * would push a record made of nothing but the changed fields.
 */
export async function patchAndPushClientEngineRecord<T>(
  collection: string,
  recordId: string,
  fields: Partial<T>
): Promise<ClientEngineWriteResult<T>> {
  const client = await engineFor(collection)
  const existing = await getClientEngineRecord<T>(collection, recordId)
  if (!existing) {
    return { status: 'rejected', record: null, reason: 'record not found' }
  }
  return pushMutation<T>(client.patch<T>(collection, recordId, fields))
}

export async function deleteAndPushClientEngineRecord<T = unknown>(
  collection: string,
  recordId: string
): Promise<ClientEngineWriteResult<T>> {
  const client = await engineFor(collection)
  return pushMutation<T>(client.remove<T>(collection, recordId))
}

/** Unresolved conflict rows, for a collection or for the whole scope. */
export async function listClientEngineConflicts(
  collection?: string
): Promise<readonly Conflict[]> {
  const client = collection ? await engineFor(collection) : await engine()
  return client.conflicts(collection)
}

/** A record id this client can use before it has ever reached a server. */
export function newClientEngineRecordId(prefix?: string): string {
  return newId(prefix)
}

/**
 * Store records fetched from an authority elsewhere, without writing
 * operations for them.
 *
 * The Library API owns `records`, so caching one is not a local edit and must
 * not enter the push queue. The old implementation used `upsert` here, which
 * meant every cached row became a pending operation that the next `documents`
 * save tried to push to the Engine — the pending set is scope-wide, not
 * per-collection.
 *
 * `deleted` is how a row leaves such a collection. `remove()` would queue a
 * delete for the authority to carry out, which is backwards when the authority
 * is the one that has just carried it out.
 *
 * `complete` says `items` is the *whole* collection, which is the only thing
 * that makes "deleted upstream" distinguishable from "not on this page", so
 * pass it only for a listing that paged to the end. Records carrying an
 * unpushed local write are never reconciled away, so a create made offline
 * survives a refetch that predates it.
 */
export async function ingestClientEngineRecords<T>(
  collection: string,
  items: readonly { recordId: string; value: T; deleted?: boolean }[],
  options?: { complete?: boolean }
): Promise<void> {
  const client = await engineFor(collection)
  client.ingest<T>(collection, items, options)
}

/**
 * Run one durable sync cycle: push what is queued, then pull.
 *
 * Takes no arguments any more. The base URL, the auth header and the request
 * timeout are the transport's, set once where the client is built, rather than
 * re-supplied by each caller.
 */
export async function syncClientEngineOperations(): Promise<{
  pushed: number
  accepted: number
}> {
  const client = await engine()
  const summary = await client.sync.syncNow('manual')
  return { pushed: summary.pushed, accepted: summary.pushed - summary.rejected }
}

export async function getClientEngineDebugState(): Promise<ClientEngineDebugState> {
  const client = await engine()
  const status = client.sync.getStatus()
  const conflicts = client.conflicts()
  const pending = client.pendingCount()

  return {
    scope: engineScope,
    records: 0,
    cursor:
      status.cursor == null
        ? null
        : { remote: 'photon-server', position: status.cursor, updatedAtMs: 0 },
    operations: {
      pending,
      accepted: 0,
      rejected: 0,
      conflict: conflicts.length,
      total: pending + conflicts.length,
    },
    recentOperations: conflicts.map((conflict) => ({
      operationId: conflict.operationId,
      collection: conflict.key.collection,
      recordId: conflict.key.record_id,
      status: 'conflict',
      localSequence: 0,
      createdAt: new Date(conflict.createdAtMs).toISOString(),
      kind: 'conflict',
      remoteSequence: null,
      error: conflict.reason,
    })),
  }
}

export const __testOnly = {
  /** Drop the memoized client so a test can build a fresh one. */
  async reset(): Promise<void> {
    const existing = clientPromise
    clientPromise = null
    retryAt = 0
    builtClient = null
    legacyCarryOver = null
    overrides = null
    if (!existing) return
    await existing.then((client) => client.close()).catch(() => undefined)
  },
  /** Build the next client from these instead of IndexedDB and the network. */
  configure(next: EngineOverrides): void {
    overrides = next
  },
  /** The live client, for a test that needs to watch the sync loop itself. */
  client(): Promise<PhotonClient> {
    return engine()
  },
  engineScope,
  engineActorId,
  engineDataDir,
}
