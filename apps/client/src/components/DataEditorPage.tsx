import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@tachyon-sdk/native-ui'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Clock3,
  Database,
  FileText,
  GitBranch,
  Paperclip,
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
import { LibraryPropertyEditableCell } from '../lib/libraryTable/libraryPropertyEditableCell'
import { createLibraryRelationRecordLoader } from '../lib/libraryTable/relationRecords'
import { createLibraryChildData, loadLibraryDataAncestors, moveLibraryDataToParent, selectLibraryDataParent } from '../lib/libraryTable/childData'
import { repositoryDataId, repositoryPagePath } from '../lib/libraryTable/childPageLink'
import { RecordSaveQueue, versionAfterOwnWrites } from '../lib/libraryTable/recordSaveQueue'
import { useWorkspaceAttachments } from '../lib/attachments/useWorkspaceAttachments'
import { useDocumentTitle } from '../lib/ui/useDocumentTitle'
import { toFileAttachment } from '../lib/attachments/presentation'
import type { FileAttachment } from './files/types'
import { FileChip } from './files/FileChip'
import { FilePreviewModal } from './files/FilePreviewModal'
import { DataEditorOfflineIndicator } from './DataEditorOfflineIndicator'
import { DataEditorHeader } from './DataEditorHeader'
import { LibraryDeleteDataDialog } from './LibraryDeleteDataDialog'
import { RecordBodyEditor } from './RecordBodyEditor'
import { PageTitle } from './PageTitle'
import { ShareLinkDialog } from './ShareLinkDialog'
import { useI18n, t as translate, type I18nContextValue } from '../i18n'

type SaveState = 'idle' | 'saving' | 'saved' | 'failed'

interface DataEditorPageProps {
  dataId: string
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
  onChildCreated?: (record: DatabaseRecord) => void
}

function formatEditorDate(value: string | undefined, i18n: I18nContextValue) {
  if (!value) return i18n.t('home.time.recently')
  return (
    i18n.formatDate(value, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }) ?? value
  )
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
  org,
  repo,
  operatorId,
  repoLabel,
  databaseId,
  autoFocusTitle = false,
  onBack,
  onOpenData,
  onChildCreated,
}: DataEditorPageProps) {
  const relationLoader = useMemo(
    () => createLibraryRelationRecordLoader(),
    [],
  )
  const i18n = useI18n()
  const { t } = i18n
  // Read once: the flag is cleared from history as soon as the page opens,
  // and the title mounts only after the record has loaded.
  const [focusTitleOnOpen] = useState(autoFocusTitle)
  /** What names this record's remembered pages. */
  const cacheTarget = useMemo(() => ({ org, repo, databaseId }), [databaseId, org, repo])
  // Read in the render that mounts the page, so a record this device has
  // shown before -- or has a row for, in the table it was opened from -- is
  // on screen in the first frame.
  const [cached] = useState<CachedDataDetail | null>(() => peekDataDetail(cacheTarget, dataId))
  const [item, setItem] = useState<LibraryDataItem | null>(() => cached?.item ?? null)
  const [properties, setProperties] = useState<LibraryProperty[]>(() => cached?.properties ?? [])
  /** Nothing on screen yet, and a request out for it. */
  const [loading, setLoading] = useState(() => !cached)
  const [loadError, setLoadError] = useState<string | null>(null)
  /**
   * Whether what is on screen is what the detail request returned.
   *
   * Until then the page is this device's memory of the record, and it is
   * read-only: a save sends the whole record, so a save made from a
   * remembered one would put back every value someone has changed since.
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
  const [liveOffline, setLiveOffline] = useState(false)
  const handleLiveOfflineChange = useCallback((offline: boolean) => {
    setLiveOffline(offline)
  }, [])
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [canDeleteData, setCanDeleteData] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [previewFile, setPreviewFile] = useState<FileAttachment | null>(null)
  const itemRef = useRef<LibraryDataItem | null>(cached?.item ?? null)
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
      onChildCreated?.(libraryDataToRecord(child.item, child.properties, repoLabel ?? repo, {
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

  const reload = useCallback(async () => {
    // A page with something on it stays up while the record is asked for.
    if (!itemRef.current) setLoading(true)
    setLoadError(null)
    try {
      // The record itself, not the row it appears in. The listing carries a
      // preview of a rich text body rather than the body, so an editor fed
      // from it would save the preview over the document -- and reading the
      // whole repository to display one record was never worth it either.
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
      if (deletedRef.current) return
      answered.current = true
      // The cache is brought in line before the page is: the table this page
      // goes back to draws from it in its first frame, and must draw the
      // record as it now is -- or, gone upstream, not at all.
      if (payload.item) {
        await rememberDataDetail(cacheTarget, dataId, {
          item: payload.item,
          properties: payload.properties,
        })
      } else {
        await forgetData(cacheTarget, dataId)
      }
      if (deletedRef.current) return
      setProperties(payload.properties)
      propertiesRef.current = payload.properties
      setItem(payload.item)
      itemRef.current = payload.item
      if (payload.item) {
        setConfirmed(true)
        setBodyKnown(true)
      } else {
        setLoadError(`${dataId} is not available in ${org}/${repo}.`)
      }
    } catch (error: unknown) {
      // Whatever is on screen stays, read-only, under the error.
      setLoadError(error instanceof Error ? error.message : translate('route.recordLoadFailed'))
    } finally {
      setLoading(false)
    }
  }, [cacheTarget, dataId, org, repo, repoTarget])

  useEffect(() => {
    void reload()
  }, [reload])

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
      setItem(remembered.item)
      itemRef.current = remembered.item
      setBodyKnown(remembered.complete)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [cacheTarget, cached, dataId])

  /**
   * Save the record. Resolves `true` once this save is durable, `false` if it
   * failed. The Live body session waits on this before opening a room: a
   * room authorized before the save lands would still hold the older body.
   */
  const persistItem = useCallback((
    next: LibraryDataItem,
    options?: { carriesBody?: boolean; keepalive?: boolean; editedPropertyId?: string },
  ): Promise<boolean> => {
    const properties = propertiesRef.current
    const bodyProperty = getBodyProperty(properties)
    const liveBodyConfigured = Boolean(
      appKitConfig.dataLive.baseUrl &&
      bodyProperty &&
      (bodyProperty.typ === 'Markdown' || bodyProperty.typ === 'RichText'),
    )
    // Only the body editor's own commit may carry the body.
    //
    // The record this page holds is whatever the API last returned, and that
    // is older than the editor's document the moment anyone types -- whether
    // the room is still carrying it or has already handed it back. Replaying
    // it from a title or property save would overwrite their work, so a save
    // that is not about the body simply leaves the body alone.
    const protectsLiveBody = liveBodyConfigured && !options?.carriesBody
    // Another page can remove a Parent while this editor still displays its
    // old value. Send Parent only when the user edits that property.
    const excluded = new Set(properties
      .filter((property) => property.typ === 'Parent' && property.id !== options?.editedPropertyId)
      .map((property) => property.id))
    if (protectsLiveBody && bodyProperty) excluded.add(bodyProperty.id)
    const durableNext = {
      ...next,
      propertyData: next.propertyData.filter((entry) => !excluded.has(entry.propertyId)),
    }
    const nameChanged = next.name !== itemRef.current?.name
    const revision = ++revisionRef.current
    itemRef.current = next
    setItem(next)
    setSaveState('saving')
    setSaveError(null)

    // A save made as the page is hidden or unloads starts now rather than
    // behind network work the page may not outlive. Keep earlier writes in
    // the queue whenever the urgent save leaves a property out.
    const urgent = Boolean(options?.carriesBody && options.keepalive)
    return saveQueue.push(() => updateLibraryData(repoTarget, propertiesRef.current, durableNext, { ...options, nameChanged })
      .then(async (saved) => {
        if (saved.recordVersion) ownVersionsRef.current.add(saved.recordVersion)
        // Durable even when a newer save has been queued behind it; only the
        // page state below belongs to the newest one.
        if (revision !== revisionRef.current) return true
        // A patch response may omit the body field. Preserve the local value
        // for the page state while the Live editor remains the source of truth.
        const nextBody = next.propertyData.find(
          (entry) => entry.propertyId === bodyProperty?.id,
        )
        const savedHasBody = bodyProperty && saved.propertyData.some(
          (entry) => entry.propertyId === bodyProperty.id,
        )
        const savedWithBody = nextBody && !savedHasBody
          ? { ...saved, propertyData: [...saved.propertyData, nextBody] }
          : saved
        itemRef.current = savedWithBody
        setItem(savedWithBody)
        // Saved means saved everywhere this record is drawn from, the cached
        // table row included: going back straight after must not draw the
        // edit undone.
        if (!deletedRef.current) {
          await rememberDataDetail(cacheTarget, dataId, {
            item: savedWithBody,
            properties: propertiesRef.current,
          })
        }
        if (revision !== revisionRef.current) return true
        setSaveState('saved')
        return true
      })
      .catch((error: unknown) => {
        if (revision === revisionRef.current) {
          setSaveState('failed')
          setSaveError(error instanceof Error ? error.message : translate('dataEditor.saveFailed'))
        }
        return false
      }), { urgent, supersedes: excluded.size === 0 })
  }, [cacheTarget, dataId, repoTarget, saveQueue])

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
    void Promise.all(
      Array.from(files).map((file) =>
        createAttachment({
          file,
          links: [{ surfaceType: 'record', surfaceId: item.id }],
        }),
      ),
    ).catch((error: unknown) => {
      setSaveState('failed')
      setSaveError(error instanceof Error ? error.message : translate('dataEditor.attachFailed'))
    })
  }, [createAttachment, item])

  const handleDelete = useCallback(async () => {
    if (!item) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await deleteLibraryData(repoTarget, item.id)
      deletedRef.current = true
      // Before leaving: the table this goes back to draws from the cache in
      // its first frame, and the row must be gone from it by then.
      await forgetData(cacheTarget, item.id)
      setDeleteOpen(false)
      onBack()
    } catch (error: unknown) {
      setDeleteError(error instanceof Error ? error.message : translate('dataEditor.deleteFailed'))
    } finally {
      setDeleteBusy(false)
    }
  }, [cacheTarget, item, onBack, repoTarget])

  useDocumentTitle(item?.name)

  if (!item) {
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="data-editor-page">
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
              {loading ? t('detail.opening') : t('detail.notFound')}
            </h1>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              {loading ? t('detail.openingHint') : loadError}
            </p>
            {!loading && (
              <Button variant="secondary" size="sm" className="mt-4" onClick={() => void reload()}>
                <RefreshCw aria-hidden="true" />
                {t('common.tryAgain')}
              </Button>
            )}
          </div>
        </div>
      </main>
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
  const pageProperties = properties.filter((property) => property.id !== bodyProperty?.id)
  const attachments = attachmentsForSurface({ surfaceType: 'record', surfaceId: item.id }).map(toFileAttachment)
  // An HTML artifact is a page in its own right, so it gets the whole
  // region rather than a fixed box inside the article column. What used
  // to sit above it -- title, properties, attachments -- folds into one
  // row instead of being dropped.
  const artifact = bodyProperty?.typ === 'Html' && isArtifactHtml(bodyValue)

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
        if (!onOpenData || event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
          !(event.target instanceof Element)) return
        const childId = repositoryDataId(event.target.closest('a[href]')?.getAttribute('href'), dataPath)
        if (!childId) return
        event.preventDefault()
        event.stopPropagation()
        void onOpenData(childId)
      }}
    >
    <h2 id="data-page-body" className="sr-only">{t('detail.body')}</h2>
    {bodyProperty && !bodyKnown ? (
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
    editable={confirmed}
    surface={artifact ? 'fill' : 'page'}
    imageTarget={{ org, repo, operatorId }}
    onCreateChildPage={confirmed && bodyProperty.typ === 'RichText' ? createChildPage : undefined}
    childPageLinkTarget={confirmed && bodyProperty.typ === 'RichText' ? { org, repo, operatorId, dataId: item.id } : undefined}
    onResolvePastedPage={resolvePastedPage}
    onMovePastedPage={(childId) => moveLibraryDataToParent({ ...repoTarget, databaseId }, childId, item.id)}
    watchChildPageTitle={bodyProperty.typ === 'RichText' ? watchChildPageTitle : undefined}
    childPageParentPath={bodyProperty.typ === 'RichText' ? [org, repoLabel ?? repo, item.name].join(' / ') : undefined}
    onLiveOfflineChange={handleLiveOfflineChange}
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
    disabled={!confirmed}
    onCommit={(name) => persistItem({ ...itemRef.current!, name })}
    autoFocus={focusTitleOnOpen}
    onContinue={() => {
      bodyRef.current
        ?.querySelector<HTMLElement>('[contenteditable="true"], textarea')
        ?.focus()
    }}
    />

    <section className="mt-8" aria-labelledby="data-page-properties">
    <h2 id="data-page-properties" className="sr-only">{t('viewSettings.properties')}</h2>
    <div className="space-y-0.5">
    {pageProperties.length > 0 ? pageProperties.map((property) => (
    <div
    key={property.id}
    className="-mx-2 grid min-h-9 grid-cols-[112px_minmax(0,1fr)] items-start gap-3 rounded px-2 py-1.5 hover:bg-muted/40 sm:grid-cols-[132px_minmax(0,1fr)]"
    >
    <span className="truncate pt-0.5 text-sm text-muted-foreground" title={property.displayName ?? property.name}>
    {property.displayName ?? property.name}
    </span>
    <LibraryPropertyEditableCell
    item={item}
    property={property}
    disabled={!confirmed}
    activation="single"
    relationLoader={relationLoader}
    onCommit={(next) => persistItem(next, { editedPropertyId: property.id })}
    />
    </div>
    )) : (
    <p className="py-1.5 text-sm text-muted-foreground">{t('dataEditor.noProperties')}</p>
    )}

    <div className="-mx-2 grid min-h-9 grid-cols-[112px_minmax(0,1fr)] items-start gap-3 rounded px-2 py-1.5 hover:bg-muted/40 sm:grid-cols-[132px_minmax(0,1fr)]">
    <span className="truncate pt-0.5 text-sm text-muted-foreground">
    {t('table.column.updated')}
    </span>
    <span className="flex min-h-6 items-center gap-1.5 text-sm text-foreground">
    <Clock3 className="size-3.5 text-muted-foreground" aria-hidden="true" />
    {formatEditorDate(item.updatedAt, i18n)}
    </span>
    </div>

    <div className="-mx-2 grid min-h-9 grid-cols-[112px_minmax(0,1fr)] items-start gap-3 rounded px-2 py-1.5 hover:bg-muted/40 sm:grid-cols-[132px_minmax(0,1fr)]">
    <span className="truncate pt-0.5 text-sm text-muted-foreground">
    {t('detail.attachments')}
    </span>
    <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-2">
    {attachments.length > 0 ? (
    <div className="flex min-w-0 flex-wrap gap-2" data-testid="record-attachments">
    {attachments.map((attachment) => (
    <FileChip key={attachment.id} file={attachment} onPreview={setPreviewFile} />
    ))}
    </div>
    ) : null}
    <label className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground ${confirmed ? 'cursor-pointer hover:bg-selected hover:text-primary' : 'cursor-default opacity-50'}`}>
    <Paperclip className="size-3.5" aria-hidden="true" />
    {attachments.length > 0 ? t('common.add') : t('dataEditor.attachFile')}
    <input
    data-testid="record-attach-file"
    type="file"
    multiple
    disabled={!confirmed}
    accept={appKitConfig.attachments.acceptedTypes}
    className="hidden"
    onChange={(event) => {
    if (event.target.files) handleAttachFiles(event.target.files)
    event.target.value = ''
    }}
    />
    </label>
    </div>
    </div>

    </div>
    </section>
    </>
  )

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="data-editor-page">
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
        organization={<Link to="/organizations/$organization" params={{ organization: org }}>{org}</Link>}
        repository={<Link to="/$organization/$repository" params={{ organization: org, repository: repo }}>{repo}</Link>}
        item={item}
        dataPath={dataPath}
        ancestors={ancestors}
        onBack={onBack}
        onOpenData={onOpenData}
      >
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <DataEditorOfflineIndicator offline={liveOffline} />
          <span
            className={`hidden items-center gap-1 text-xs sm:flex ${saveState === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
            title={saveError ?? undefined}
          >
            {saveState === 'saving' ? <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" /> : null}
            {saveState === 'saved' ? <Check className="size-3.5 text-status-done" aria-hidden="true" /> : null}
            {saveState === 'failed' ? <TriangleAlert className="size-3.5" aria-hidden="true" /> : null}
            {saveState === 'saving'
              ? t('workflow.saving')
              : saveState === 'failed'
                ? t('dataEditor.saveFailedShort')
                : saveState === 'saved' || !liveBodyConfigured
                  ? t('common.saved')
                  : null}
          </span>
          {confirmed && (
            <Link
              to="/$organization/$repository/scenarios"
              params={{ organization: org, repository: repo }}
              search={{ dataId: item.id }}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={t('scenario.usedBy')}
              title={t('scenario.usedBy')}
            >
              <GitBranch className="size-3.5" aria-hidden="true" />
            </Link>
          )}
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
              disabled={!confirmed}
              onClick={() => setDeleteOpen(true)}
              aria-label={t('dataEditor.deleteData')}
              title={t('dataEditor.deleteData')}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </DataEditorHeader>

      {loadError ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground md:px-4"
          data-testid="data-editor-stale-notice"
        >
          <TriangleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            <span className="text-destructive">{loadError}</span>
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
            <div className="mx-auto w-full max-w-3xl px-5 pb-24 pt-8 sm:px-8 md:pt-12">
              <div className="mb-5 flex size-9 items-center justify-center rounded-md bg-selected text-primary">
                <FileText className="size-5" aria-hidden="true" />
              </div>
              {titleAndProperties}

              {bodySection}
            </div>
          </article>
        </div>
      )}

      {previewFile ? <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} /> : null}
    </main>
  )
}
