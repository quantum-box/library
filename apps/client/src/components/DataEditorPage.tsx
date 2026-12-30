import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@tachyon-sdk/native-ui'
import {
  ArrowLeft,
  ChevronRight,
  Database,
  FileText,
  GitBranch,
  History,
  Network,
  Link2,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { appKitConfig } from '../app/kitConfig'
import type { DatabaseRecord } from '../data/mock'
import {
  RecordApiError,
  canDeleteLibraryData,
  fetchLibraryDataDetail,
  fetchLibraryDataName,
  fetchLibraryDataRelations,
  fetchLibraryRepoTableData,
  libraryDataToRecord,
  type LibraryDataItem,
  type LibraryProperty,
} from '../lib/recordsApi'
import {
  forgetData,
  forgetDataPages,
  peekDataDetail,
  readDataDetail,
  rememberDataDetail,
  subscribeToDataName,
  type CachedDataDetail,
} from '../lib/libraryReadCache'
import {
  bodyPropertyFormat,
  bodyPropertyValue,
  getBodyProperty,
  isArtifactHtml,
} from '../lib/libraryTable/bodyProperty'
import {
  checkpointLiveBodyOutlivingPage,
  deleteLibraryData,
  updateLibraryData,
  type LibraryRepoTarget,
} from '../lib/libraryTable/libraryDataCrud'
import { getLibraryDataPropertyValue, propertyValueEditText } from '../lib/libraryTable/libraryPropertyFormat'
import { mergeLibraryDataProperty } from '../lib/libraryTable/libraryPropertyInput'
import { createLibraryChildData, loadLibraryDataAncestors, moveLibraryDataToParent, selectLibraryDataParent } from '../lib/libraryTable/childData'
import { libraryPageTarget, repositoryDataId, repositoryPagePath, type LibraryPageTarget } from '../lib/libraryTable/childPageLink'
import { openExternalUrl } from '../lib/desktop/openExternalUrl'
import { RecordSaveQueue, versionAfterOwnWrites } from '../lib/libraryTable/recordSaveQueue'
import { pageWithDraft, savedRow, type RowEdits } from '../lib/libraryTable/rowEdits'
import type { LiveBodySaveState } from '../lib/photonLive/liveBody'
import { useWorkspaceAttachments } from '../lib/attachments/useWorkspaceAttachments'
import { useDocumentTitle } from '../lib/ui/useDocumentTitle'
import { withTimeout } from '../lib/withTimeout'
import { toFileAttachment } from '../lib/attachments/presentation'
import type { FileAttachment } from './files/types'
import { PageProperties } from './PageProperties'
import { FilePreviewModal } from './files/FilePreviewModal'
import { DataEditorSaveStatus } from './DataEditorSaveStatus'
import { DataEditorHeader } from './DataEditorHeader'
import { LibraryDeleteDataDialog } from './LibraryDeleteDataDialog'
import { UnsavedChangesGuard } from './UnsavedChangesGuard'
import { RecordBodyEditor } from './RecordBodyEditor'
import { RecordContextDialog } from './RecordContextDialog'
import { BranchDialog } from './branches/BranchDialog'
import type { BranchSource } from '../lib/recordBranches'
import { PageTitle } from './PageTitle'
import { ShareLinkDialog } from './ShareLinkDialog'
import { useMemberProperties } from '../lib/libraryTable/useMemberProperties'
import { useI18n, t as translate } from '../i18n'

type SaveState = 'idle' | 'saving' | 'saved' | 'failed'

// The server has already answered. Give a healthy cache time to catch up
// before navigating back or reloading offline, but a stalled local open
// must not keep the editor read-only or stuck on Saving. The queued work
// continues in order even if the UI stops waiting for it.
const PAGE_CACHE_WAIT_MS = 8_000

interface DataEditorPageProps {
  dataId: string
  edits?: RowEdits
  sideActions?: ReactNode
  onDeleted?: () => void
  org: string
  repo: string
  operatorId?: string
  repoLabel?: string
  /** The repository's immutable id, which names its cached pages when known. */
  databaseId?: string
  /** Open with the title selected, as a record that was just created does. */
  autoFocusTitle?: boolean
  onBack: () => void
  onOpenData?: (dataId: string) => void | Promise<void>
  /** Open a record of another repository that a link in the body points at. */
  onOpenLibraryPage?: (target: LibraryPageTarget) => void | Promise<void>
  onRecordSaved?: (record: DatabaseRecord) => void
}

function isMissingDataId(error: unknown) {
  return error instanceof RecordApiError && (error.status === 404 || error.status === 400)
}

/** Older routes may carry a human-readable identifier instead of a record id. */
async function findDataByIdentifier(target: LibraryRepoTarget, identifier: string) {
  let page = 1
  for (;;) {
    const payload = await fetchLibraryRepoTableData(target, page)
    const item = payload.items.find((candidate) =>
      candidate.id === identifier ||
      libraryDataToRecord(candidate, payload.properties, payload.repoName).identifier === identifier,
    )
    if (item || !payload.nextPage) return { item, properties: payload.properties }
    page = payload.nextPage
  }
}

/**
 * One page per record.
 *
 * Keyed, so that opening another record starts from what this device
 * remembers of *that* record rather than from the last one's page.
 */
export function DataEditorPage(props: DataEditorPageProps) {
  return (
    <RecordPage
      key={`${props.databaseId ?? ''}:${props.org}/${props.repo}/${props.dataId}:${props.operatorId ?? ''}`}
      {...props}
    />
  )
}

function RecordPage({
  dataId,
  edits,
  sideActions,
  onDeleted,
  org,
  repo,
  operatorId,
  repoLabel,
  databaseId,
  autoFocusTitle = false,
  onBack,
  onOpenData,
  onOpenLibraryPage,
  onRecordSaved,
}: DataEditorPageProps) {
  const { t } = useI18n()
  // Read once: the flag is cleared from history as soon as the page opens,
  // and the title mounts only after the record has loaded.
  const [focusTitleOnOpen] = useState(autoFocusTitle)
  /** What names this record's remembered pages. */
  const cacheTarget = useMemo(() => ({ org, repo, databaseId }), [databaseId, org, repo])
  // Read in the render that mounts the page, so a record this device has
  // shown before -- or has a row for, in the table it was opened from -- is
  // on screen in the first frame.
  const [cached] = useState<CachedDataDetail | null>(() => peekDataDetail(cacheTarget, dataId))
  const [opening] = useState(() => edits?.opening(dataId))
  const fullPage = !sideActions
  const [item, setItem] = useState<LibraryDataItem | null>(() =>
    opening?.merge(cached?.item ?? null) ?? cached?.item ?? null,
  )
  const [properties, setProperties] = useState<LibraryProperty[]>(() => cached?.properties ?? [])
  const displayProperties = useMemberProperties(properties, org, operatorId)
  /** Nothing on screen yet, and a request out for it. */
  const [loading, setLoading] = useState(() => !item)
  const [loadError, setLoadError] = useState<{ message: string; missing?: boolean } | null>(null)
  /**
   * Whether what is on screen is what the detail request returned.
   *
   * Until then the page is this device's memory of the record, and it is
   * read-only. Do not edit a stale preview while a fresh copy is in flight.
   */
  const [confirmed, setConfirmed] = useState(false)
  /**
   * Whether the body on screen is the body.
   *
   * A page drawn from a listing row has a preview of it instead, which is
   * neither shown nor -- worse -- handed to the editor to save.
   */
  const [bodyKnown, setBodyKnown] = useState(() => cached?.complete ?? false)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  // A successful change to another field must never hide an earlier failure.
  // The title is the only save without a property id.
  const failures = useRef(new Map<string | undefined, string>())
  const conflictFields = useRef(new Set<string | undefined>())
  const fieldRevisions = useRef(new Map<string | undefined, number>())
  const [liveOffline, setLiveOffline] = useState(false)
  const [bodyPending, setBodyPending] = useState(false)
  const [bodyUnsaved, setBodyUnsaved] = useState(false)
  const [livePending, setLivePending] = useState(false)
  const [liveSaveState, setLiveSaveState] = useState<LiveBodySaveState>('idle')
  const [contextPanel, setContextPanel] = useState<'relations' | 'history'>()
  const [branchSource, setBranchSource] = useState<BranchSource>()
  const [conflicted, setConflicted] = useState(false)
  const handleLiveOfflineChange = useCallback((offline: boolean) => {
    setLiveOffline(offline)
  }, [])
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [canDeleteData, setCanDeleteData] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [previewFile, setPreviewFile] = useState<FileAttachment | null>(null)
  const itemRef = useRef<LibraryDataItem | null>(item)
  // A failed edit rolls back to the last acknowledged value, which may
  // have arrived after the edit was queued.
  const lastSaved = useRef<LibraryDataItem | null>(null)
  const bodyRef = useRef<HTMLElement>(null)
  const propertiesRef = useRef<LibraryProperty[]>(cached?.properties ?? [])
  const [saveQueue] = useState(() => new RecordSaveQueue())
  const revisionRef = useRef(0)
  /** Record versions this page's own writes produced. */
  const ownVersionsRef = useRef(new Set<string>())
  const { createAttachment, attachmentsForSurface } = useWorkspaceAttachments()

  const repoTarget = useMemo<LibraryRepoTarget>(
    () => ({ org, repo, operatorId, repoName: repoLabel }),
    [operatorId, org, repo, repoLabel],
  )
  const dataPath = repositoryPagePath(repoTarget)
  const currentId = item?.id
  const parent = item ? selectLibraryDataParent(item, properties) : undefined
  const parentId = parent?.id
  const parentPropertyId = parent?.propertyId
  const [ancestorTrail, setAncestorTrail] = useState<{
    parentId: string
    propertyId: string
    pages: Pick<LibraryDataItem, 'id' | 'name'>[]
  }>()
  useEffect(() => {
    if (!currentId || !parentId || !parentPropertyId) return
    const request = new AbortController()
    void loadLibraryDataAncestors(repoTarget, currentId, parentId, parentPropertyId, request.signal).then((pages) => {
      if (!request.signal.aborted) setAncestorTrail({ parentId, propertyId: parentPropertyId, pages })
    })
    return () => request.abort()
  }, [currentId, parentId, parentPropertyId, repoTarget])
  const ancestors = ancestorTrail && ancestorTrail.parentId === parentId && ancestorTrail.propertyId === parentPropertyId
    ? ancestorTrail.pages
    : []

  const watchChildPageTitle = useCallback((href: string, display: (name: string) => void) => {
    const childId = repositoryDataId(href, dataPath)
    if (!childId) return
    const cached = peekDataDetail(cacheTarget, childId)
    if (cached?.item.name) display(cached.item.name)
    let active = true
    let receivedSavedName = false
    const unsubscribe = subscribeToDataName(cacheTarget, childId, (name) => {
      receivedSavedName = true
      if (name) display(name)
    })
    void fetchLibraryDataName(childId, repoTarget).then((name) => {
      if (active && !receivedSavedName && name) display(name)
    }).catch(() => {
      // Keep the last known title when the record cannot be read.
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [cacheTarget, dataPath, repoTarget])

  const createChildPage = async (childId: string, name: string) => {
    const parent = itemRef.current
    if (!parent) throw new Error(t('route.recordLoadFailed'))
    const child = await createLibraryChildData(repoTarget, parent.id, childId, name)
    propertiesRef.current = child.properties
    setProperties(child.properties)
    try {
      onRecordSaved?.(libraryDataToRecord(child.item, child.properties, repoLabel ?? repo, {
        orgUsername: org,
        repoUsername: repo,
        operatorId,
      }))
    } catch (error) {
      console.warn('Could not refresh the Data list after creation', error)
    }
    void rememberDataDetail(cacheTarget, child.item.id, child).catch((error) => {
      console.warn('Could not cache the created Data', error)
    })
    return { name: child.item.name, href: `${dataPath}${encodeURIComponent(child.item.id)}` }
  }

  useEffect(() => {
    let cancelled = false
    void canDeleteLibraryData(operatorId).then((allowed) => {
      if (!cancelled) setCanDeleteData(allowed)
    })
    return () => {
      cancelled = true
    }
  }, [operatorId])

  const resolvePastedPage = useCallback(async (identifier: string) => {
    const item = await fetchLibraryDataRelations(identifier, repoTarget).catch((error: unknown) => {
      if (isMissingDataId(error)) return null
      throw error
    })
    return item ?? (await findDataByIdentifier(repoTarget, identifier)).item
  }, [repoTarget])

  /** The detail request has said what the record is, or that there is none. */
  const answered = useRef(false)
  /**
   * Set once the record is deleted. A detail request or a save still in flight
   * then answers about a record that is gone, and must not put it back in the
   * cache -- the table, and this URL, would draw it again.
   */
  const deletedRef = useRef(false)
  const loadGeneration = useRef(0)

  const reload = useCallback(async () => {
    // The complete workspace can arrive after this page opened. A refresh
    // it triggers must not race an earlier reply or undo an intervening edit.
    const generation = ++loadGeneration.current
    const revision = revisionRef.current
    const stale = () => generation !== loadGeneration.current || revision !== revisionRef.current || deletedRef.current
    // A page with something on it stays up while the record is asked for.
    if (!itemRef.current) setLoading(true)
    setLoadError(null)
    try {
      // The record itself, not the row it appears in. The listing carries a
      // preview of a rich text body rather than the body, so an editor fed
      // from it would save the preview over the document -- and reading the
      // whole repository to display one record was never worth it either.
      if (edits?.snapshot().has(dataId)) await edits.whenSettled(dataId)
      const payload = await fetchLibraryDataDetail(dataId, repoTarget).catch(
        async (error: unknown) => {
          // Only "no such record" sends us looking, which is also what an
          // identifier looks like to a query expecting an id. An expired
          // session or an API that is down is the answer, and walking the
          // listing behind it would turn one failed request into a page of
          // them.
          if (!isMissingDataId(error)) throw error
          const { item, properties } = await findDataByIdentifier(repoTarget, dataId)
          return item ? fetchLibraryDataDetail(item.id, repoTarget) : { item: null, properties }
        }
      )
      if (stale()) return
      answered.current = true
      // Refresh a visible cached row before confirming it. On a cold open
      // there is no row to replace: show the server answer without waiting
      // for PGlite. Writes and invalidations still go through the same queue.
      const caching = payload.item
        ? rememberDataDetail(cacheTarget, dataId, {
          item: payload.item,
          properties: payload.properties,
        })
        : forgetData(cacheTarget, dataId)
      const report = (error: unknown) => console.warn('Could not update the cached page', error)
      if (itemRef.current) await withTimeout(caching, PAGE_CACHE_WAIT_MS).catch(report)
      else void caching.catch(report)
      if (stale()) return
      setProperties(payload.properties)
      propertiesRef.current = payload.properties
      lastSaved.current = payload.item
      const restored = payload.item && edits ? edits.restoreFailed(payload.item, failures.current) : payload.item
      itemRef.current = restored
      setItem(restored)
      if (failures.current.size) {
        if (edits?.snapshot().get(dataId)?.conflicted) {
          conflictFields.current = new Set(failures.current.keys())
          setConflicted(true)
        }
        setSaveState('failed')
        setSaveError(failures.current.values().next().value ?? null)
      }
      if (payload.item) {
        setConfirmed(true)
        setBodyKnown(true)
        // A table unmounted during a save no longer receives the commit.
        // Publish only the confirmed record, never a restored failed draft.
        if (opening && fullPage) {
          try {
            onRecordSaved?.(libraryDataToRecord(payload.item, payload.properties, repoLabel ?? repo, {
              orgUsername: org, repoUsername: repo, operatorId,
            }))
          } catch (error) {
            console.warn('Could not update the Data list after opening a pending edit', error)
          }
        }
      } else {
        setLoadError({
          missing: true,
          message: translate('dataEditor.notInRepository', { dataId, path: `${org}/${repo}` }),
        })
      }
    } catch (error: unknown) {
      if (stale()) return
      // Whatever is on screen stays, read-only, under the error.
      setLoadError({ message: error instanceof Error ? error.message : translate('route.recordLoadFailed') })
    } finally {
      if (generation === loadGeneration.current) setLoading(false)
    }
  }, [cacheTarget, dataId, edits, fullPage, onRecordSaved, opening, operatorId, org, repo, repoLabel, repoTarget])

  useEffect(() => {
    void reload()
    return () => {
      loadGeneration.current += 1
    }
  }, [reload])

  // A restored document is a new editing session. Drop the old seed and
  // Live room even if refetching fails, so neither can write the old body back.
  function afterRestore() {
    const recordId = itemRef.current?.id ?? dataId
    setContextPanel(undefined)
    setConfirmed(false)
    setBodyKnown(false)
    setItem(null)
    itemRef.current = null
    setSaveState('idle')
    setConflicted(false)
    setSaveError(null)
    setLivePending(false)
    setLiveSaveState('idle')
    setBodyPending(false)
    ownVersionsRef.current.clear()
    conflictFields.current.clear()
    failures.current.clear()
    edits?.discard(recordId)
    // The old document cannot be used as a seed if the refresh fails.
    void forgetDataPages(cacheTarget, recordId).catch(() => undefined)
    void reload()
  }

  /**
   * The remembered record, for the mount that could not have it at once.
   *
   * `peekDataDetail` answers only once the store is open, and from the record
   * pages only once they are loaded -- until then it may have had the table
   * row, which is everything but the body. Whichever of this and the detail
   * request lands first is drawn, and the request always wins: a record it has
   * reported missing is not brought back from memory.
   */
  useEffect(() => {
    if (cached?.complete) return
    let cancelled = false
    void readDataDetail(cacheTarget, dataId).then((remembered) => {
      if (cancelled || !remembered || answered.current || deletedRef.current) return
      // Over the row only with the record itself: the row is already drawn.
      if (itemRef.current && !remembered.complete) return
      setProperties(remembered.properties)
      propertiesRef.current = remembered.properties
      const visible = opening?.merge(remembered.item) ?? remembered.item
      setItem(visible)
      itemRef.current = visible
      setBodyKnown(remembered.complete)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [cacheTarget, cached, dataId, opening])

  /**
   * Save the record. Resolves `true` once this save is durable, `false` if it
   * failed. The Live body session waits on this before opening a room: a
   * room authorized before the save lands would still hold the older body.
   */
  const persistItem = useCallback((
    next: LibraryDataItem,
    options?: { carriesBody?: boolean; keepalive?: boolean; editedPropertyId?: string; baseVersion?: string },
  ): Promise<boolean> => {
    if (conflicted) return Promise.resolve(false)
    const properties = propertiesRef.current
    const bodyProperty = getBodyProperty(properties)
    const liveBodyConfigured = Boolean(
      appKitConfig.dataLive.baseUrl &&
      bodyProperty &&
      (bodyProperty.typ === 'Markdown' || bodyProperty.typ === 'RichText'),
    )
    // A listing may carry a truncated document and other writers can change
    // a parent or schedule at any time. Only the field being edited travels
    // with the required data name, even on a retry.
    const field = options?.carriesBody ? bodyProperty?.id : options?.editedPropertyId
    const durableNext = {
      ...next,
      propertyData: next.propertyData.filter((entry) => entry.propertyId === field),
    }
    const nameChanged = next.name !== itemRef.current?.name || failures.current.has(undefined)
    const revision = ++revisionRef.current
    fieldRevisions.current.set(field, revision)
    const previous = lastSaved.current ?? itemRef.current ?? next
    const finish = edits?.beginPageWrite(previous, next)
    itemRef.current = next
    setItem(next)
    setSaveState('saving')
    setSaveError(null)

    // A save made as the page is hidden or unloads starts now rather than
    // behind network work the page may not outlive. Keep earlier writes in
    // the queue whenever the urgent save leaves a property out.
    const urgent = Boolean(options?.carriesBody && options.keepalive)
    const baseVersion = options?.baseVersion ?? next.recordVersion
    return saveQueue.push(() => updateLibraryData(repoTarget, propertiesRef.current, durableNext, {
      ...options,
      nameChanged,
      // A Live room advances its own version independently of this page.
      // Ordinary edits follow only the intervening versions we produced.
      expectedRecordVersion: !liveBodyConfigured && baseVersion
        ? versionAfterOwnWrites(baseVersion, ownVersionsRef.current)
        : undefined,
    })
      .then((saved) => {
        if (saved.recordVersion) ownVersionsRef.current.add(saved.recordVersion)
        lastSaved.current = savedRow(lastSaved.current ?? previous, durableNext, saved)
        if (fieldRevisions.current.get(field) === revision) {
          failures.current.delete(field)
          conflictFields.current.delete(field)
        }
        if (saved.name === itemRef.current?.name) failures.current.delete(undefined)
        return true
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : translate('dataEditor.saveFailed')
        if (fieldRevisions.current.get(field) === revision) {
          failures.current.set(field, message)
          if (error instanceof RecordApiError && error.status === 409) conflictFields.current.add(field)
        }
        return false
      }), { urgent, supersedes: false }).then(async (ok) => {
        if (revision !== revisionRef.current) return ok
        const accepted = lastSaved.current ?? previous
        // Cache successful work once the queue drains, even if the final
        // edit failed. Only the editor and the session see failed values.
        if (accepted !== previous && !deletedRef.current) {
          const caching = rememberDataDetail(cacheTarget, dataId, {
            item: accepted,
            properties: propertiesRef.current,
          }, { waitForStorage: true })
          await withTimeout(caching, PAGE_CACHE_WAIT_MS)
            .catch((error: unknown) => console.warn('Could not cache the saved page', error))
        }
        if (revision !== revisionRef.current) return ok
        const visible = pageWithDraft(accepted, next, failures.current)
        itemRef.current = visible
        setItem(visible)
        const outstanding = failures.current.values().next().value
        setSaveState(outstanding === undefined ? 'saved' : 'failed')
        setSaveError(outstanding ?? null)
        const conflict = [...failures.current.keys()].some((id) => conflictFields.current.has(id))
        setConflicted(conflict)
        finish?.(accepted, failures.current, conflict)
        return ok
      })
  }, [cacheTarget, conflicted, dataId, edits, repoTarget, saveQueue])

  function retryFailedEdits() {
    const current = itemRef.current
    if (!current) return
    const body = getBodyProperty(propertiesRef.current)
    for (const id of failures.current.keys()) {
      void persistItem(current, { editedPropertyId: id, carriesBody: Boolean(body && id === body.id) })
    }
  }

  useEffect(() => {
    if (saveState !== 'failed') return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [saveState])

  /**
   * A Live body checkpointed as the page goes away while its room is out of
   * reach. It is compare-and-set on the version the room last saw, and this
   * page's own title and property saves move that version too: so it goes
   * through the save queue, on the version as moved by those writes. Sent at
   * once, and again after any of them still on their way.
   */
  const checkpointLiveBody = useCallback((
    propertyId: string,
    format: 'markdown' | 'richText',
    body: string,
    roomVersion: string,
  ) => saveQueue.push(async () => {
    const produced = await checkpointLiveBodyOutlivingPage(
      { org: repoTarget.org, repo: repoTarget.repo, dataId, operatorId: repoTarget.operatorId },
      {
        propertyId,
        expectedRecordVersion: versionAfterOwnWrites(roomVersion, ownVersionsRef.current),
        format,
        body,
      },
    )
    if (produced) ownVersionsRef.current.add(produced)
    return produced !== null
  }, { urgent: true, supersedes: false }), [dataId, repoTarget, saveQueue])

  const handleAttachFiles = useCallback((files: FileList | File[]) => {
    if (!item) return
    setAttachmentError(null)
    void Promise.all(
      Array.from(files).map((file) =>
        createAttachment({
          file,
          links: [{ surfaceType: 'record', surfaceId: item.id }],
        }),
      ),
    ).catch((error: unknown) => {
      setAttachmentError(error instanceof Error ? error.message : translate('dataEditor.attachFailed'))
    })
  }, [createAttachment, item])

  const handleDelete = useCallback(async () => {
    if (!item) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await deleteLibraryData(repoTarget, item.id)
      deletedRef.current = true
      edits?.discard(item.id)
      // Before leaving: the table this goes back to draws from the cache in
      // its first frame, and the row must be gone from it by then.
      await forgetData(cacheTarget, item.id)
      setDeleteOpen(false)
      onDeleted?.()
      onBack()
    } catch (error: unknown) {
      setDeleteError(error instanceof RecordApiError && error.status === 409
        ? translate('recordContext.referenced')
        : error instanceof Error ? error.message : translate('dataEditor.deleteFailed'))
    } finally {
      setDeleteBusy(false)
    }
  }, [cacheTarget, edits, item, onBack, onDeleted, repoTarget])

  useDocumentTitle(item?.name)
  const PageRoot = sideActions ? 'div' : 'main'

  if (!item) {
    return (
      <PageRoot className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="data-editor-page">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
          <Button variant="ghost" size="icon" className="size-7" onClick={onBack} aria-label={t('detail.backToData')}>
            <ArrowLeft className="size-4" aria-hidden="true" />
          </Button>
          <Database className="size-4 text-primary" aria-hidden="true" />
          <span className="truncate text-sm text-muted-foreground">{org}/{repo}</span>
        </header>
        <div className="flex flex-1 items-center justify-center p-6 text-center">
          <div>
            {loading ? (
              <RefreshCw className="mx-auto size-5 animate-spin text-primary" aria-hidden="true" />
            ) : (
              <TriangleAlert className="mx-auto size-5 text-muted-foreground" aria-hidden="true" />
            )}
            <h1 className="mt-3 text-sm font-semibold">
              {loading ? t('detail.opening') : loadError?.missing ? t('detail.notFound') : t('route.error')}
            </h1>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              {loading ? t('detail.openingHint') : loadError?.message}
            </p>
            {!loading && (
              <Button variant="secondary" size="sm" className="mt-4" onClick={() => void reload()}>
                <RefreshCw aria-hidden="true" />
                {t('common.tryAgain')}
              </Button>
            )}
          </div>
        </div>
      </PageRoot>
    )
  }

  const bodyProperty = getBodyProperty(properties)
  const liveBodyConfigured = Boolean(
    appKitConfig.dataLive.baseUrl &&
    bodyProperty &&
    (bodyProperty.typ === 'Markdown' || bodyProperty.typ === 'RichText'),
  )
  // A preview is not the body, so a page drawn from a listing row has none
  // to show yet; see `bodyKnown`.
  const bodyValue = bodyProperty && bodyKnown
    ? propertyValueEditText(bodyProperty, getLibraryDataPropertyValue(item, bodyProperty.id) ?? {}) ?? ''
    : ''
  const pageProperties = displayProperties.filter((property) => property.id !== bodyProperty?.id)
  const attachments = attachmentsForSurface({ surfaceType: 'record', surfaceId: item.id }).map(toFileAttachment)
  // An HTML artifact is a page in its own right, so it gets the whole
  // region rather than a fixed box inside the article column. What used
  // to sit above it -- title, properties, attachments -- folds into one
  // row instead of being dropped.
  const artifact = bodyProperty?.typ === 'Html' && isArtifactHtml(bodyValue)

  // A record of this repository opens in place and one of another
  // repository through the router. Returns whether it opened the link.
  const openLibraryLink = (href: string) => {
    const page = libraryPageTarget(href, window.location.href)
    const open = page && page.org === org && page.repo === repo
      ? onOpenData && (() => onOpenData(page.dataId))
      : page && onOpenLibraryPage && (() => onOpenLibraryPage(page))
    if (!open) return false
    void open()
    return true
  }

  // Rendered in both layouts: inside the article column normally, inside the
  // folded row when an artifact has taken the region. One definition so the
  // two cannot drift.
  // Same body in both layouts; only the box around it changes.
  const bodySection = (
    <section
      ref={bodyRef}
      className={artifact ? 'flex min-h-0 flex-1 flex-col' : 'mt-6'}
      aria-labelledby="data-page-body"
      onClickCapture={(event) => {
        if (event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
          !(event.target instanceof Element)) return
        const anchor = event.target.closest('a[href]')
        const href = anchor?.getAttribute('href')
        // An editable body opens its own links (onOpenLink) on mouseup; a
        // child page link is not one of them and still comes here.
        if (!href || (anchor?.matches('a[data-inline-content-type="link"]') &&
          anchor.closest('[contenteditable="true"]'))) return
        // Anything that is not a Library page goes to the default browser on
        // the desktop, where a WebView link would do nothing.
        if (openLibraryLink(href) || (!libraryPageTarget(href, window.location.href) && openExternalUrl(href))) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
    <h2 id="data-page-body" className="sr-only">{t('detail.body')}</h2>
    {!bodyKnown && (bodyProperty || (opening && !confirmed)) ? (
    <div className="space-y-2.5 py-1" data-testid="data-editor-body-pending" aria-busy="true">
    <span className="sr-only">{t('detail.openingHint')}</span>
    <div className="h-4 w-11/12 animate-pulse rounded bg-muted motion-reduce:animate-none" aria-hidden="true" />
    <div className="h-4 w-4/5 animate-pulse rounded bg-muted motion-reduce:animate-none" aria-hidden="true" />
    <div className="h-4 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none" aria-hidden="true" />
    </div>
    ) : bodyProperty ? (
    <RecordBodyEditor
    // Remounted when the record is confirmed: a seeded editor keeps its own
    // document from then on, so the remembered body it showed read-only
    // would otherwise stay in front of the one the request returned.
    key={`${item.id}:${bodyProperty.id}:${confirmed ? 'confirmed' : 'remembered'}`}
    value={bodyValue}
    format={bodyPropertyFormat(bodyProperty)}
    editable={confirmed && !conflicted}
    surface={artifact ? 'fill' : 'page'}
    imageTarget={{ org, repo, operatorId }}
    onCreateChildPage={confirmed && bodyProperty.typ === 'RichText' ? createChildPage : undefined}
    childPageLinkTarget={confirmed && bodyProperty.typ === 'RichText' ? { org, repo, operatorId, dataId: item.id } : undefined}
    onResolvePastedPage={resolvePastedPage}
    onMovePastedPage={(childId) => moveLibraryDataToParent({ ...repoTarget, databaseId }, childId, item.id)}
    watchChildPageTitle={bodyProperty.typ === 'RichText' ? watchChildPageTitle : undefined}
    childPageParentPath={bodyProperty.typ === 'RichText' ? [org, repoLabel ?? repo, item.name].join(' / ') : undefined}
    onOpenLink={openLibraryLink}
    onLiveOfflineChange={handleLiveOfflineChange}
    onPendingChange={setBodyPending}
    onUnsavedChange={setBodyUnsaved}
    onLivePendingChange={setLivePending}
    onLiveSaveStateChange={setLiveSaveState}
    liveTarget={
    confirmed &&
    appKitConfig.dataLive.baseUrl &&
    (bodyProperty.typ === 'Markdown' || bodyProperty.typ === 'RichText')
    ? { org, repo, dataId: item.id, propertyId: bodyProperty.id, operatorId }
    : undefined
    }
    onLiveCheckpoint={(value, expectedRecordVersion) => checkpointLiveBody(
    bodyProperty.id,
    bodyProperty.typ === 'RichText' ? 'richText' : 'markdown',
    value,
    expectedRecordVersion,
    )}
    onCommit={(value, options) => {
    const current = itemRef.current
    if (!current) return Promise.resolve(false)
    return persistItem(mergeLibraryDataProperty(
    current,
    bodyProperty.id,
    bodyPropertyValue(bodyProperty, value),
    ), { ...options, carriesBody: true })
    }}
    />
    ) : (
    <div className="py-10 text-sm text-muted-foreground">
    {t('dataEditor.noBodyProperty')}
    </div>
    )}
    </section>
  )

  const titleAndProperties = (
    <>
      <PageTitle
        value={item.name}
        disabled={!confirmed || conflicted}
        onCommit={(name) => persistItem({ ...itemRef.current!, name })}
        autoFocus={focusTitleOnOpen}
        onContinue={() => {
          bodyRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus()
        }}
      />
      <PageProperties
        key={`${org}/${repo}`}
        repository={`${org}/${repo}`}
        target={repoTarget}
        item={item}
        properties={pageProperties}
        attachments={attachments}
        confirmed={confirmed && !conflicted}
        compact={Boolean(bodyProperty && !artifact && pageProperties.length > 2)}
        onSave={(next, property, baseVersion) => persistItem(next, { editedPropertyId: property.id, baseVersion })}
        onAttach={handleAttachFiles}
        onPreview={setPreviewFile}
      />
    </>
  )

  const pendingSave = saveState === 'saving' || (!confirmed && opening?.saving && !loadError)
  return (
    <PageRoot className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="data-editor-page">
      <LibraryDeleteDataDialog
        open={deleteOpen}
        dataName={item.name}
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => {
          if (deleteBusy) return
          setDeleteOpen(false)
          setDeleteError(null)
        }}
        onConfirm={() => void handleDelete()}
      />

      {branchSource && (
        <BranchDialog target={repoTarget} source={branchSource} onClose={() => setBranchSource(undefined)} onMerged={afterRestore} />
      )}

      {contextPanel && (
        <RecordContextDialog
          panel={contextPanel}
          target={repoTarget}
          dataId={item.id}
          name={item.name}
          properties={properties}
          restoreBlocked={!confirmed || liveOffline || livePending || bodyPending || bodyUnsaved || saveState === 'saving' || saveState === 'failed'}
          onClose={() => setContextPanel(undefined)}
          onRestored={afterRestore}
          onBranch={(version) => {
            setContextPanel(undefined)
            setBranchSource({ dataId: item.id, name: version.name, baseVersion: version.recordVersion })
          }}
        />
      )}

      {shareOpen ? (
        <ShareLinkDialog
          org={org}
          repo={repo}
          dataId={item.id}
          operatorId={operatorId}
          onClose={() => setShareOpen(false)}
        />
      ) : null}

      <DataEditorHeader
        sideActions={sideActions}
        organization={<Link to="/organizations/$organization" params={{ organization: org }}>{org}</Link>}
        repository={<Link to="/$organization/$repository" params={{ organization: org, repository: repo }}>{repo}</Link>}
        item={item}
        dataPath={dataPath}
        ancestors={ancestors}
        onBack={onBack}
        onOpenData={onOpenData}
      >
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <DataEditorSaveStatus
            saveState={pendingSave ? 'saving' : saveState}
            bodyPending={bodyPending}
            bodyUnsaved={bodyUnsaved}
            liveBody={liveSaveState}
            offline={liveOffline}
            clean={confirmed && !liveBodyConfigured}
            error={saveError}
          />
          <Button variant="ghost" size="icon" className="size-7 text-muted-foreground"
            disabled={!confirmed || liveOffline || livePending || bodyPending || bodyUnsaved || saveState === 'saving' || saveState === 'failed'}
            onClick={() => setBranchSource({ dataId: item.id, name: item.name, baseVersion: item.recordVersion })}
            aria-label={t('branch.branches')} title={t('branch.branches')}>
            <GitBranch className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            disabled={!confirmed}
            onClick={() => setContextPanel('relations')}
            aria-label={t('recordContext.relations')}
            title={t('recordContext.relations')}
          >
            <Network className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-1.5 text-muted-foreground"
            disabled={!confirmed}
            onClick={() => setContextPanel('history')}
            aria-label={t('recordContext.history')}
            title={t('recordContext.history')}
          >
            <History className="size-3.5" aria-hidden="true" />
            {item.recordVersion && !liveBodyConfigured && (
              <span className="hidden font-mono text-xs md:inline">
                {t('recordContext.version', { version: item.recordVersion })}
              </span>
            )}
          </Button>
          <Button
            data-testid="data-editor-share"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            // Every action that writes waits for the record to be confirmed:
            // the one on screen may be a memory of a record since deleted.
            disabled={!confirmed}
            onClick={() => setShareOpen(true)}
            aria-label={t('share.shareData')}
            title={t('share.shareData')}
          >
            <Link2 className="size-3.5" aria-hidden="true" />
          </Button>
          {canDeleteData ? (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-destructive"
              disabled={!confirmed || saveState === 'saving'}
              onClick={() => setDeleteOpen(true)}
              aria-label={t('dataEditor.deleteData')}
              title={t('dataEditor.deleteData')}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </DataEditorHeader>

      {conflicted && saveState === 'failed' && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-sm">
          <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
          <p className="flex-1">{t('recordContext.unsavedConflict')}</p>
          <Button size="sm" variant="ghost" onClick={afterRestore}>{t('viewTabs.discard')}</Button>
          <Button size="sm" variant="secondary" onClick={() => setContextPanel('history')}>
            {t('recordContext.history')}
          </Button>
        </div>
      )}
      {!conflicted && saveState === 'failed' && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border bg-destructive/5 px-4 py-2 text-xs">
          <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
          <p className="min-w-0 flex-1 break-words">{t('dataEditor.saveFailed')}{saveError && saveError !== t('dataEditor.saveFailed') ? ` · ${saveError}` : ''}</p>
          <Button size="sm" variant="secondary" data-testid="data-editor-retry-save" onClick={retryFailedEdits}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {attachmentError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-xs">
          <p className="min-w-0 flex-1 text-destructive">{attachmentError}</p>
          <Button size="sm" variant="ghost" onClick={() => setAttachmentError(null)}>{t('common.close')}</Button>
        </div>
      )}

      {loadError ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground md:px-4"
          data-testid="data-editor-stale-notice"
        >
          <TriangleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            <span className="text-destructive">{loadError.message}</span>
            {confirmed ? null : ` ${t('common.showingCachedCopy')}`}
          </p>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 shrink-0"
            onClick={() => void reload()}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {t('common.tryAgain')}
          </Button>
        </div>
      ) : null}

      {artifact ? (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="data-editor-artifact">
          {/* Everything the article column used to stack above the body,
              folded into one row. The artifact takes the rest of the region
              and nothing it displaced is gone. */}
          <details className="group shrink-0 border-b border-border">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/40 md:px-4">
              <ChevronRight
                className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                aria-hidden="true"
              />
              <FileText className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="truncate font-medium">{item.name || t('common.untitled')}</span>
            </summary>
            <div className="max-h-[45vh] overflow-y-auto px-3 pb-4 md:px-4">
              <div className="mx-auto w-full max-w-3xl">
                {titleAndProperties}
              </div>
            </div>
          </details>
          {bodySection}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <article className="min-w-0">
            <div className={`mx-auto w-full max-w-[832px] px-5 pb-24 pt-8 sm:px-8 ${sideActions ? '' : 'md:pt-14'}`}>
              {titleAndProperties}

              {bodySection}
            </div>
          </article>
        </div>
      )}

      {bodyUnsaved ? <UnsavedChangesGuard /> : null}
      {previewFile ? <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} /> : null}
    </PageRoot>
  )
}
