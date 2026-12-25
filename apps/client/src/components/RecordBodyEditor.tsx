import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BlockNoteEditor,
  createExtension,
  YCursorExtension,
  YSyncExtension,
  YUndoExtension,
  filterSuggestionItems,
  insertOrUpdateBlockForSlashMenu,
} from '@blocknote/core'
import { blocksToYDoc, blocksToYXmlFragment, yXmlFragmentToBlocks } from '@blocknote/core/yjs'
import { redoCommand, undoCommand, yUndoPlugin } from 'y-prosemirror'
import { carryIntoRoom, roomUndoManager } from '../lib/photonLive/roomUndo'
import { merge3 } from '../lib/photonLive/merge3'
import { comparableBody } from '../lib/photonLive/comparable'
import {
  SuggestionMenuController,
  getDefaultReactSlashMenuItems,
  useCreateBlockNote,
  useEditorChange,
} from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import { CodeXml, FilePlus2, Minus, Plus, RotateCcw, X } from 'lucide-react'
import '@blocknote/core/fonts/inter.css'
import '@blocknote/shadcn/style.css'
import { recordBodySchema } from './blocknote/schema'
import { ChildPageExtension, type WatchChildPageTitle } from './blocknote/paragraphBlock'
import { PastedPageLinkDialog } from './PastedPageLinkDialog'
import { HtmlArtifactEditor } from './HtmlArtifactEditor'
import { isArtifactHtml } from '../lib/libraryTable/bodyProperty'
import { newLibraryChildDataId } from '../lib/libraryTable/childData'
import {
  childPageLinkBlock, containsChildPageLink, parseRichTextDocument, registerChildPageLinkEditor,
  pastedRepositoryDataId, repositoryPagePath, richTextDocumentBlocks, type ChildPageLink, type ChildPageLinkTarget,
} from '../lib/libraryTable/childPageLink'
import { checkpointLiveBodyOutlivingPage } from '../lib/libraryTable/libraryDataCrud'
import { openBodyLink } from './blocknote/openBodyLink'
import { fetchRepositoryMembers, type RepositoryMember } from '../lib/repositorySettingsApi'
import { fetchOrganizationMembers, uploadLibraryImage, type LibraryDataItem } from '../lib/recordsApi'
import {
  takeImageWidthFragments,
  withImageWidthFragments,
} from './blocknote/imageWidthFragments'
import { getActiveLocale, t } from '../i18n'
import { bodyDictionary } from './blocknote/dictionary'
import { appKitConfig } from '../app/kitConfig'
import { useJupyterDocument } from '../lib/desktop/jupyter'
import { PhotonLiveStatus } from './PhotonLiveStatus'
import {
  LiveBodySession,
  createPhotonLiveProvider,
  defaultUser,
  type LiveBodyEditorPort,
  type LiveBodyView,
  type PhotonLiveFormat,
  type PhotonLiveProvider,
  type PhotonLiveRecordTarget,
  type PhotonLiveState,
} from '../lib/photonLive'
import * as Y from 'yjs'

export type RecordBodyFormat = 'markdown' | 'richText' | 'html'

interface ImagePreviewOffset {
  x: number
  y: number
}

interface ImagePreviewPoint {
  x: number
  y: number
}

type ImagePreviewGesture =
  | { type: 'pan'; point: ImagePreviewPoint; offset: ImagePreviewOffset }
  | {
    type: 'pinch'
    distance: number
    midpoint: ImagePreviewPoint
    zoom: number
    offset: ImagePreviewOffset
  }

const MAX_IMAGE_PREVIEW_ZOOM = 6

function clampImagePreviewZoom(zoom: number) {
  return Math.min(MAX_IMAGE_PREVIEW_ZOOM, Math.max(1, zoom))
}

function constrainImagePreviewOffset(offset: ImagePreviewOffset, zoom: number, width: number, height: number) {
  const maxX = (width * (zoom - 1)) / 2
  const maxY = (height * (zoom - 1)) / 2
  return {
    x: Math.max(-maxX, Math.min(maxX, offset.x)),
    y: Math.max(-maxY, Math.min(maxY, offset.y)),
  }
}

function imagePreviewMidpoint(first: ImagePreviewPoint, second: ImagePreviewPoint, rect: DOMRect) {
  return {
    x: (first.x + second.x) / 2 - rect.left,
    y: (first.y + second.y) / 2 - rect.top,
  }
}

/** The repository an image dropped into the body is stored against. */
export interface RecordBodyImageTarget {
  org: string
  repo: string
  operatorId?: string
}

interface ChildPageAttempt {
  id: string
  anchorId: string
  page?: ChildPageLink
}

type PastedPageRecord = Pick<LibraryDataItem, 'id' | 'name'>

export interface RecordBodyEditorProps {
  value: string
  /**
   * How `value` is encoded and what onCommit receives.
   *
   * - `markdown`: the historical mode. Lossy — Markdown cannot represent an
   *   empty paragraph, so blank lines do not survive a round trip.
   * - `richText`: `value` is the block document as JSON and the editor's own
   *   document is committed back. Lossless; this is the reason the RichText
   *   property type exists.
   * - `html`: `value` is markup, treated as an artifact: previewed in a
   *   sandboxed frame and edited as source, never parsed into blocks. The
   *   exception is a value that is really Markdown — this editor used to
   *   commit Markdown into Html Properties, so those open in the block
   *   editor exactly as before.
   */
  format?: RecordBodyFormat
  /**
   * Save the body. A Live body also needs to know when that save is durable,
   * so a caller that can tell resolves `true` once it is, `false` if it
   * failed.
   */
  onCommit: (value: string, options?: { keepalive?: boolean }) => void | Promise<boolean>
  /** Receive the current local draft without committing it to storage. */
  onDraftChange?: (value: string) => void
  /**
   * Save a Live body only if the record is still at `expectedRecordVersion`,
   * in a request that outlives the page (see LiveBodySession). A page that
   * also saves the record itself provides this, to order the two; without
   * it the checkpoint is sent directly.
   */
  onLiveCheckpoint?: (value: string, expectedRecordVersion: string) => unknown
  editable?: boolean
  surface?: 'panel' | 'page' | 'fill'
  /** Pin the read-only public reader independently of the OS theme. */
  theme?: 'light' | 'dark'
  /**
   * Where to store pasted and dropped images. Without it the editor still
   * embeds images by URL, but has nowhere to put a local file, so BlockNote
   * hides the upload tab.
   */
  imageTarget?: RecordBodyImageTarget
  /** Child pages are available when editing a stored repository's RichText. */
  onCreateChildPage?: (dataId: string, name: string) => Promise<ChildPageLink>
  /** An open RichText page can accept a sidebar move into its current draft. */
  childPageLinkTarget?: ChildPageLinkTarget
  onResolvePastedPage?: (dataId: string) => Promise<PastedPageRecord | undefined>
  onMovePastedPage?: (dataId: string) => Promise<PastedPageRecord>
  watchChildPageTitle?: WatchChildPageTitle
  childPageParentPath?: string
  /**
   * Opens a link clicked in an editable body, returning whether it did. A
   * link it leaves goes to the default browser on the desktop and to a new
   * tab on the web.
   */
  onOpenLink?: (href: string) => boolean
  /** The record/property scope used by the opt-in Photon Live adapter. */
  liveTarget?: PhotonLiveRecordTarget
  /**
   * Whether Live has lost the room. The data screen app bar shows this;
   * the editor does not, so a blip cannot shift the article.
   */
  onLiveOfflineChange?: (offline: boolean) => void
  /** Unsent editor input and unacknowledged room writes both block restore. */
  onPendingChange?: (pending: boolean) => void
  onLivePendingChange?: (pending: boolean) => void
}

export function RecordBodyEditor(props: RecordBodyEditorProps) {
  // Decided once per mount, so typing cannot flip a record between editors
  // mid-edit. Callers key this component by record id.
  const [artifact] = useState(
    () => (props.format ?? 'markdown') === 'html' && isArtifactHtml(props.value),
  )
  if (artifact) {
    return (
      <HtmlArtifactEditor
        value={props.value}
        onCommit={props.onCommit}
        onPendingChange={props.onPendingChange}
        editable={props.editable}
        surface={props.surface}
      />
    )
  }

  const liveFormat = props.format === 'markdown' || props.format === 'richText'
    ? props.format
    : undefined
  if (props.liveTarget && liveFormat && appKitConfig.dataLive.baseUrl) {
    return <PhotonLiveRecordBodyEditor {...props} format={liveFormat} />
  }
  return <BlockRecordBodyEditor {...props} />
}

/**
 * The body editor with Photon Live.
 *
 * Live is auxiliary and must never stand between the person and their body
 * text: the document is on screen, editable and saving from the first frame,
 * whether a room answers in 50ms, in 20 seconds, or never.
 *
 * The editor is a collaborative BlockNote from the start, bound to a local
 * draft seeded from the body the page loaded. It is never remounted: joining
 * a room re-points its Yjs plugins at the room's document in place, once the
 * content on screen and in the room agree -- see LiveBodySession for when
 * that loses nothing. So typing before the room answers is no longer a reason
 * to give up on sharing this body for the rest of the mount.
 */
function PhotonLiveRecordBodyEditor(props: RecordBodyEditorProps & {
  format: PhotonLiveFormat
}) {
  const { liveTarget, format, value, onCommit, onLiveCheckpoint } = props

  // One session per mount. Callers key this component by record and body
  // property, which is the scope a room is authorized for.
  const [{ session, initialBinding }] = useState(() => {
    const draftDoc = new Y.Doc()
    Y.applyUpdate(draftDoc, seedUpdate(value, format))
    const draft = draftDoc.getXmlFragment(appKitConfig.dataLive.fragmentName)
    return {
      session: new LiveBodySession({
        draft,
        createProvider: () => createPhotonLiveProvider({
          target: liveTarget!,
          format,
          seedUpdate,
        }),
      }),
      initialBinding: { fragment: draft, user: defaultUser() },
    }
  })
  const [view, setView] = useState<LiveBodyView>(() => session.getView())
  const onLiveOfflineChange = props.onLiveOfflineChange
  const liveOffline = isLiveOffline(liveStatusState(view))
  const onLivePendingChange = props.onLivePendingChange
  const livePending = view.holding || view.mode === 'conflict' ||
    Boolean(view.provider?.hasUnackedChanges) ||
    view.provider?.saveStatus === 'saving' || view.provider?.saveStatus === 'error'
  useEffect(() => {
    onLivePendingChange?.(livePending)
  }, [livePending, onLivePendingChange])

  useEffect(() => {
    onLiveOfflineChange?.(liveOffline)
  }, [liveOffline, onLiveOfflineChange])

  useEffect(() => {
    return () => onLiveOfflineChange?.(false)
  }, [onLiveOfflineChange])

  useEffect(() => {
    session.setCommitRest(onCommit)
  }, [onCommit, session])

  useEffect(() => {
    session.setCheckpointOutlivingPage(onLiveCheckpoint ?? ((body, expectedRecordVersion) =>
      checkpointLiveBodyOutlivingPage(liveTarget!, {
        propertyId: liveTarget!.propertyId,
        expectedRecordVersion,
        format,
        body,
      })))
  }, [format, liveTarget, onLiveCheckpoint, session])

  useEffect(() => {
    const unsubscribe = session.subscribe(setView)
    session.start()
    return () => {
      unsubscribe()
      // Deferred, so the editor's own unmount can still hand its last edit
      // to the room it is in.
      session.release()
    }
  }, [session])

  return (
    <>
      <PhotonLiveStatus state={liveStatusState(view)} />
      <BlockRecordBodyEditor
        {...props}
        collaboration={initialBinding}
        live={session}
        liveCollab={view.mode === 'live' ? 'on' : view.joined ? 'off' : undefined}
        editable={props.editable ?? true}
        liveTarget={undefined}
      />
    </>
  )
}

/** The body, as a Yjs update in a document of its own. */
function seedUpdate(body: string, seedFormat: PhotonLiveFormat): Uint8Array {
  const seedEditor = BlockNoteEditor.create({ schema: recordBodySchema })
  const seedDoc = blocksToYDoc(
    seedEditor,
    seedBlocks(seedEditor, body, seedFormat),
    appKitConfig.dataLive.fragmentName,
  )
  try {
    return Y.encodeStateAsUpdate(seedDoc)
  } finally {
    // This temporary document is intentionally separate from any room.
    // Applying its update to a room would make every client look seeded
    // before the server has selected the initialization winner.
    seedDoc.destroy()
  }
}

/**
 * A room that is not carrying the body, including one being reopened.
 *
 * Once a room has carried the body, the next attempt is still the outage:
 * `authorizeAndConnect` reports `authorizing` and then `connecting` before
 * the room is ready again. Treating those as online would drop the app bar
 * indicator while the handshake is still stalled. Only `connected` ends it.
 * A room that has never connected is not offline — the first join is not news.
 */
function isLiveOffline(state: PhotonLiveState | null): boolean {
  if (!state || state.status === 'connected') return false
  if (state.status === 'disconnected') return true
  if (!state.initialized) return false
  return state.status === 'authorizing'
    || state.status === 'connecting'
    || state.status === 'initializing'
}

/**
 * What the status line should say for the session as a whole.
 *
 * Only the room carrying the body speaks for it. While a room is being
 * (re)opened the line reports the session itself: unsaved edits waiting for
 * a room, a conflict left to the person. A lost room is reported as
 * `disconnected` so the app bar can say so; the editor does not print it.
 */
function liveStatusState(view: LiveBodyView): PhotonLiveState | null {
  const idle: PhotonLiveState = {
    status: 'connected',
    saveStatus: 'idle',
    error: null,
    initialized: true,
    version: 0,
    recordVersion: '',
    hasUnackedChanges: false,
    canEdit: true,
  }
  switch (view.mode) {
    case 'live': {
      const state = view.provider
      if (!state) return null
      // A retryable failure is the room reconnecting, not the end of it.
      if (state.status === 'failed' && (state.error === null || state.error.retryable)) {
        return { ...state, status: 'disconnected' }
      }
      return state
    }
    case 'joining':
      return view.holding ? { ...idle, saveStatus: 'saving' } : null
    case 'rejoining':
      return { ...idle, status: 'disconnected' }
    case 'conflict':
      return { ...idle, saveStatus: 'conflict' }
    case 'unavailable':
      return { ...idle, status: 'failed' }
  }
}

/**
 * Whether an Html Property's value should open as an artifact.
 *
 * Until this editor learned the type it committed Markdown into Html
 * Properties, so a repository can hold either dialect under the same type.
 * Running "## Heading" through the artifact preview would render the source
 * text instead of a heading, so sniff the value rather than trusting the
 * type. Every value that is actually HTML — including what apps/web writes
 * with `blocksToFullHTML` — opens with a tag. An empty value is HTML-to-be:
 * the Property's type is the only intent an empty body has.
 */
/**
 * The editor is created once per mount, so `imageTarget` is read through a
 * ref: a record that re-renders with a new object identity must not throw
 * away the document under the caret. Whether uploads exist at all is fixed
 * on the first render, because BlockNote reads `uploadFile` when it builds
 * the editor and only offers the upload tab when it is set.
 */
function useBodyEditor(
  imageTarget: RecordBodyImageTarget | undefined,
  collaboration?: InitialCollaboration,
  onUploadFailure?: (failed: boolean) => void,
  watchChildPageTitle?: WatchChildPageTitle,
  childPageParentPath?: string,
  onOpenLink?: (href: string) => boolean,
) {
  const imageTargetRef = useRef(imageTarget)
  const parentPathRef = useRef(childPageParentPath)
  const onOpenLinkRef = useRef(onOpenLink)
  const [uploads] = useState(() => imageTarget !== undefined)
  // A language change must not replace the document under the caret.
  const [dictionary] = useState(() => bodyDictionary(getActiveLocale(), t('editor.blockHint')))

  useEffect(() => {
    imageTargetRef.current = imageTarget
  }, [imageTarget])
  useEffect(() => {
    parentPathRef.current = childPageParentPath
  }, [childPageParentPath])
  useEffect(() => {
    onOpenLinkRef.current = onOpenLink
  }, [onOpenLink])

  return useCreateBlockNote({
    dictionary,
    schema: recordBodySchema,
    extensions: [ChildPageExtension({ watch: watchChildPageTitle, getParentPath: () => parentPathRef.current })],
    links: { onClick: (event) => openBodyLink(event, onOpenLinkRef.current) },
    // The local draft has no one else in it, so no awareness until a room.
    collaboration: collaboration
      ? {
        fragment: collaboration.fragment,
        user: collaboration.user,
        showCursorLabels: 'activity',
      }
      : undefined,
    uploadFile: uploads
      ? async (file: File) => {
        onUploadFailure?.(false)
        const target = imageTargetRef.current
        try {
          if (!target) throw new Error(t('editor.noImageTarget'))
          return await uploadLibraryImage(target, file)
        } catch (error) {
          onUploadFailure?.(true)
          throw error
        }
      }
      : undefined,
  }, [collaboration])
}
type BodyEditor = ReturnType<typeof useBodyEditor>

/** The document a Live body editor is created on: its local draft. */
interface InitialCollaboration {
  fragment: Y.XmlFragment
  user: { name: string; color: string }
}
/** A partial block in the record body schema — what replaceBlocks accepts. */
type BodyPartialBlock = Parameters<BodyEditor['replaceBlocks']>[1][number]

function BlockRecordBodyEditor({
  value,
  format = 'markdown',
  onCommit,
  onDraftChange,
  onPendingChange,
  editable = true,
  surface = 'panel',
  theme,
  imageTarget,
  onCreateChildPage,
  childPageLinkTarget,
  onResolvePastedPage,
  onMovePastedPage,
  watchChildPageTitle,
  childPageParentPath,
  onOpenLink,
  collaboration,
  live,
  liveCollab,
}: RecordBodyEditorProps & {
  /** Created on this document instead of seeding blocks from `value`. */
  collaboration?: InitialCollaboration
  /** Routes every commit, and rebinds the editor to its rooms. */
  live?: LiveBodySession
  /** Published as `data-live-collab`: whether a room carries the body. */
  liveCollab?: 'on' | 'off'
}) {
  const lastCommitted = useRef(value)
  const loading = useRef(true)
  const seeded = useRef(false)
  const composing = useRef(false)
  const valueBeforeComposition = useRef<string | null>(null)
  const commitTimer = useRef<number | null>(null)
  const pendingValue = useRef<string | null>(null)
  const onCommitRef = useRef(onCommit)
  const onDraftChangeRef = useRef(onDraftChange)
  const onPendingChangeRef = useRef(onPendingChange)
  const [uploadFailed, setUploadFailed] = useState(false)
  const [imagePreview, setImagePreview] = useState<{ src: string; alt: string } | null>(null)
  const [imagePreviewZoom, setImagePreviewZoom] = useState(1)
  const [imagePreviewOffset, setImagePreviewOffset] = useState<ImagePreviewOffset>({ x: 0, y: 0 })
  const imagePreviewDialogRef = useRef<HTMLDialogElement>(null)
  const imagePreviewCloseRef = useRef<HTMLButtonElement>(null)
  const imagePreviewStageRef = useRef<HTMLDivElement>(null)
  const imagePreviewPointers = useRef(new Map<number, ImagePreviewPoint>())
  const imagePreviewGesture = useRef<ImagePreviewGesture | null>(null)
  const editor = useBodyEditor(
    imageTarget, collaboration, setUploadFailed, watchChildPageTitle, childPageParentPath, onOpenLink,
  )
  useJupyterDocument(editable ? editor : null)
  const childPageAttempt = useRef<ChildPageAttempt | null>(null)
  const childPagePending = useRef(false)
  const mounted = useRef(false)
  const [creatingChildPage, setCreatingChildPage] = useState(false)
  const [childPageError, setChildPageError] = useState<string | null>(null)
  const [mentionsFailed, setMentionsFailed] = useState(false)
  const [pastedPage, setPastedPage] = useState<{ dataId: string; text: string; anchorId: string }>()

  useEffect(() => {
    const dialog = imagePreviewDialogRef.current
    if (imagePreview && dialog && !dialog.open) {
      dialog.showModal()
      imagePreviewCloseRef.current?.focus()
    }
  }, [imagePreview])

  const openImagePreview = (image: HTMLImageElement) => {
    const src = image.currentSrc || image.src
    if (!src) return
    imagePreviewPointers.current.clear()
    imagePreviewGesture.current = null
    setImagePreviewZoom(1)
    setImagePreviewOffset({ x: 0, y: 0 })
    setImagePreview({ src, alt: image.alt })
  }

  const closeImagePreview = () => {
    const dialog = imagePreviewDialogRef.current
    if (dialog?.open) dialog.close()
    else setImagePreview(null)
  }

  const handleImageClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return
    const image = event.target.closest<HTMLImageElement>('img.bn-visual-media')
    if (image && event.currentTarget.contains(image)) openImagePreview(image)
  }

  const handleImageKeyDownCapture = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.key !== 'Enter' && event.key !== ' ') || !(event.target instanceof HTMLImageElement)) return
    if (!event.target.matches('img.bn-visual-media')) return
    event.preventDefault()
    openImagePreview(event.target)
  }

  const zoomImageAt = (zoom: number, clientX?: number, clientY?: number) => {
    const stage = imagePreviewStageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    const nextZoom = clampImagePreviewZoom(zoom)
    if (nextZoom === 1) {
      setImagePreviewOffset({ x: 0, y: 0 })
    } else {
      const focusX = (clientX ?? rect.left + rect.width / 2) - rect.left
      const focusY = (clientY ?? rect.top + rect.height / 2) - rect.top
      const nextOffset = {
        x: focusX - rect.width / 2 - ((focusX - rect.width / 2 - imagePreviewOffset.x) / imagePreviewZoom) * nextZoom,
        y: focusY - rect.height / 2 - ((focusY - rect.height / 2 - imagePreviewOffset.y) / imagePreviewZoom) * nextZoom,
      }
      setImagePreviewOffset(constrainImagePreviewOffset(nextOffset, nextZoom, rect.width, rect.height))
    }
    setImagePreviewZoom(nextZoom)
  }

  const handleImagePreviewPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const stage = event.currentTarget
    stage.setPointerCapture(event.pointerId)
    const pointers = imagePreviewPointers.current
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const points = [...pointers.values()]
    if (points.length >= 2) {
      const rect = stage.getBoundingClientRect()
      imagePreviewGesture.current = {
        type: 'pinch',
        distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
        midpoint: imagePreviewMidpoint(points[0], points[1], rect),
        zoom: imagePreviewZoom,
        offset: imagePreviewOffset,
      }
    } else {
      imagePreviewGesture.current = {
        type: 'pan',
        point: { x: event.clientX, y: event.clientY },
        offset: imagePreviewOffset,
      }
    }
  }

  const handleImagePreviewPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = imagePreviewPointers.current
    if (!pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const gesture = imagePreviewGesture.current
    const stage = event.currentTarget
    const rect = stage.getBoundingClientRect()
    const points = [...pointers.values()]

    if (points.length >= 2 && gesture?.type === 'pinch') {
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
      const nextZoom = clampImagePreviewZoom(gesture.zoom * distance / Math.max(gesture.distance, 1))
      const midpoint = imagePreviewMidpoint(points[0], points[1], rect)
      const nextOffset = nextZoom === 1
        ? { x: 0, y: 0 }
        : {
          x: midpoint.x - rect.width / 2 - ((gesture.midpoint.x - rect.width / 2 - gesture.offset.x) / gesture.zoom) * nextZoom,
          y: midpoint.y - rect.height / 2 - ((gesture.midpoint.y - rect.height / 2 - gesture.offset.y) / gesture.zoom) * nextZoom,
        }
      setImagePreviewZoom(nextZoom)
      setImagePreviewOffset(constrainImagePreviewOffset(nextOffset, nextZoom, rect.width, rect.height))
    } else if (points.length === 1 && gesture?.type === 'pan' && imagePreviewZoom > 1) {
      const nextOffset = {
        x: gesture.offset.x + event.clientX - gesture.point.x,
        y: gesture.offset.y + event.clientY - gesture.point.y,
      }
      setImagePreviewOffset(constrainImagePreviewOffset(nextOffset, imagePreviewZoom, rect.width, rect.height))
    }
  }

  const finishImagePreviewPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const stage = event.currentTarget
    const pointers = imagePreviewPointers.current
    pointers.delete(event.pointerId)
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId)
    const remaining = [...pointers.values()]
    if (remaining.length === 1) {
      imagePreviewGesture.current = {
        type: 'pan',
        point: remaining[0],
        offset: imagePreviewOffset,
      }
    } else {
      imagePreviewGesture.current = null
    }
  }

  const handleImagePreviewWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault()
    zoomImageAt(imagePreviewZoom * Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY)
  }
  const getMentionItems = useCallback(async (query: string) => {
    if (!imageTarget) return []
    try {
      const results = await Promise.allSettled([
        fetchRepositoryMembers({
          orgUsername: imageTarget.org,
          repoUsername: imageTarget.repo,
          operatorId: imageTarget.operatorId,
        }),
        ...(imageTarget.operatorId
          ? [fetchOrganizationMembers(imageTarget.org, imageTarget.operatorId)
            .then((users) => users.map((user) => ({ userId: user.id, user })))]
          : []),
      ])
      const members = results.flatMap<Pick<RepositoryMember, 'userId' | 'user'>>((result) => result.status === 'fulfilled' ? result.value : [])
      if (results.every((result) => result.status === 'rejected')) throw new Error('Member lookup failed')
      setMentionsFailed(false)
      const seen = new Set<string>()
      return filterSuggestionItems(members.flatMap(({ userId, user }) => {
        if (seen.has(userId)) return []
        seen.add(userId)
        const name = user?.name || user?.email || userId
        return [{
          title: name,
          subtext: user?.email || undefined,
          aliases: [user?.email || '', userId],
          onItemClick: () => editor.insertInlineContent([
            { type: 'userMention', props: { userId, name } },
            ' ',
          ]),
        }]
      }), query)
    } catch {
      setMentionsFailed(true)
      return []
    }
  }, [editor, imageTarget])

  useEffect(() => {
    onCommitRef.current = onCommit
  }, [onCommit])

  useEffect(() => {
    onDraftChangeRef.current = onDraftChange
  }, [onDraftChange])

  useEffect(() => {
    onPendingChangeRef.current = onPendingChange
  }, [onPendingChange])

  useEffect(() => {
    if (!live) return
    const port: LiveBodyEditorPort = {
      serializeFragment: (fragment) =>
        serializeBlocks(editor, yXmlFragmentToBlocks(editor, fragment), format),
      comparable: (body) => comparableBody(body, format),
      writeInto: (target, from) => {
        blocksToYXmlFragment(editor, yXmlFragmentToBlocks(editor, from), target)
      },
      mergeInto: (target, from, base) => {
        const blockKey = (block: BodyEditor['document'][number]) =>
          comparableBody(serializeBlocks(editor, [block], format), format)
        const merged = merge3(
          fullBlocks(editor, seedBlocks(editor, base, format)),
          yXmlFragmentToBlocks(editor, from),
          yXmlFragmentToBlocks(editor, target),
          blockKey,
        )
        blocksToYXmlFragment(editor, withUniqueBlockIds(merged), target)
      },
      bind: (provider, change) => {
        // Rebinding re-renders the document from the room. That is not an
        // edit, and must not come back as a checkpoint of the room's body.
        const wasLoading = loading.current
        loading.current = true
        try {
          // What this editor carries into the room is its own typing: written
          // under an undo manager that is already tracking it, it stays
          // undoable after the switch instead of starting a fresh history.
          const undoManager = change ? roomUndoManager(provider.fragment) : undefined
          if (change) carryIntoRoom(provider.doc, change)
          bindEditorToRoom(editor, provider, undoManager)
        } finally {
          loading.current = wasLoading
        }
      },
      composing: () =>
        composing.current || editor.prosemirrorView?.composing === true,
    }
    live.setEditor(port)
  }, [editor, format, live])

  const commitPendingValue = useCallback((
    options?: { keepalive?: boolean },
    confirmChange?: (body: string) => boolean,
  ) => {
    if (commitTimer.current !== null) {
      window.clearTimeout(commitTimer.current)
      commitTimer.current = null
    }

    const next = pendingValue.current
    pendingValue.current = null
    onPendingChangeRef.current?.(false)
    // A Yjs transaction can advance the room without changing the serialized
    // text. Live still needs this fresh generation after a stale checkpoint.
    if (next === null || (!confirmChange && !live && next === lastCommitted.current)) return

    lastCommitted.current = next
    if (live && confirmChange) return live.commitAndWait(next, confirmChange)
    if (live) return live.commit(next, options)
    return onCommitRef.current(next)
  }, [live])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const saveChildPageLink = useCallback((page: ChildPageLink) => {
    pendingValue.current = serializeDocument(editor, format)
    return commitPendingValue(undefined, (body) =>
      containsChildPageLink(richTextDocumentBlocks(parseRichTextDocument(body)), page.href),
    )
  }, [commitPendingValue, editor, format])

  const createChildPage = async () => {
    if (!onCreateChildPage || childPagePending.current) return
    const attempt = childPageAttempt.current ?? {
      id: newLibraryChildDataId(),
      anchorId: editor.getTextCursorPosition().block.id,
    }
    childPageAttempt.current = attempt
    childPagePending.current = true
    setCreatingChildPage(true)
    setChildPageError(null)
    try {
      const page = attempt.page ??= await onCreateChildPage(attempt.id, t('common.untitled'))
      if (!mounted.current) return
      if (!containsChildPageLink(editor.document, page.href)) {
        insertChildPageLink(editor, attempt.anchorId, page)
      }
      const saved = await saveChildPageLink(page)
      if (!mounted.current) return
      if (saved === false) {
        setChildPageError(t('editor.childPageLinkFailed'))
        return
      }
      childPageAttempt.current = null
    } catch (error) {
      if (mounted.current) {
        setChildPageError(attempt.page
          ? t('editor.childPageLinkFailed')
          : error instanceof Error ? error.message : t('createRecord.failed'))
      }
    } finally {
      childPagePending.current = false
      if (mounted.current) setCreatingChildPage(false)
    }
  }

  const handlePageLinkPaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const view = editor.prosemirrorView
    if (!editable || format !== 'richText' || !childPageLinkTarget || !onResolvePastedPage ||
      !onMovePastedPage || pastedPage || composing.current || !view || view.composing ||
      !(event.target instanceof Element) ||
      event.target.closest('[contenteditable], input, textarea, select, button') !== view.dom ||
      event.clipboardData.files.length) return

    const text = event.clipboardData.getData('text/plain')
    const dataId = pastedRepositoryDataId(text.trim(), childPageLinkTarget, window.location.href)
    if (!dataId) return
    event.preventDefault()
    event.stopPropagation()
    setPastedPage({ dataId, text, anchorId: editor.getTextCursorPosition().block.id })
  }

  const closePastedPage = () => setPastedPage(undefined)

  const insertPageMention = (page: PastedPageRecord) => {
    if (!childPageLinkTarget) return
    editor.insertInlineContent([{
      type: 'link',
      href: `${repositoryPagePath(childPageLinkTarget)}${encodeURIComponent(page.id)}`,
      content: [{ type: 'text', text: page.name || t('common.untitled'), styles: {} }],
    }], { updateSelection: true })
    closePastedPage()
  }

  const addPastedChild = async (page: PastedPageRecord) => {
    if (!pastedPage || !childPageLinkTarget || !onMovePastedPage) return
    let child: PastedPageRecord
    try {
      child = await onMovePastedPage(page.id)
    } catch {
      return t('sidebar.tree.moveFailed', { name: page.name || t('common.untitled') })
    }
    if (!mounted.current) return
    const link = {
      href: `${repositoryPagePath(childPageLinkTarget)}${encodeURIComponent(child.id)}`,
      name: child.name || t('common.untitled'),
    }
    try {
      if (!containsChildPageLink(editor.document, link.href)) {
        insertChildPageLink(editor, pastedPage.anchorId, link, true)
      }
      if (await saveChildPageLink(link) !== false) return
    } catch {
      // Selecting Child page again retries the save without duplicating the card.
    }
    return t('sidebar.tree.moveLinkFailed')
  }

  // Always the newest one. A body that is waiting out its debounce when the
  // room stops carrying it has to be committed by the persistence mode that
  // is in force when the timer fires, not the one that was in force when it
  // was scheduled -- otherwise the edit is handed to a provider that has just
  // stopped accepting checkpoints and is lost.
  const commitPendingValueRef = useRef(commitPendingValue)
  useEffect(() => {
    commitPendingValueRef.current = commitPendingValue
  }, [commitPendingValue])

  const schedulePendingCommit = useCallback(() => {
    if (commitTimer.current !== null) window.clearTimeout(commitTimer.current)
    commitTimer.current = window.setTimeout(() => commitPendingValueRef.current(), 500)
  }, [])

  const liveRef = useRef(live)
  useEffect(() => {
    liveRef.current = live
  }, [live])

  /**
   * `hidden`: the page may come back. `leaving`: this editor is unmounting
   * in a page that stays. `unloading`: the page itself is going away.
   */
  const flushNow = useCallback((reason: 'hidden' | 'leaving' | 'unloading') => {
    if (composing.current) {
      // The live composition is not safe to persist, but an ordinary edit may
      // already have been waiting in the debounce when composition started.
      // Keep that confirmed snapshot instead of dropping it with the IME text.
      pendingValue.current = valueBeforeComposition.current
    }
    // A hidden page may be discarded without another event, so what is saved
    // normally then has to outlive it as surely as on unload.
    commitPendingValueRef.current(reason === 'leaving' ? undefined : { keepalive: true })
    liveRef.current?.flush({ reason })
  }, [])

  useEffect(() => () => flushNow('leaving'), [flushNow])

  useEffect(() => {
    if (!live) return
    // Closing a tab, reloading or quitting the app never unmounts React, and
    // a hidden page may never run again. Hand the body over while it can go.
    // A page kept in the back/forward cache comes back as it was.
    const onPageHide = (event: PageTransitionEvent) =>
      flushNow(event.persisted ? 'hidden' : 'unloading')
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushNow('hidden')
    }
    // Capture phase: at the window, capturing listeners run before the
    // room's own pagehide listener, which destroys it on unload and would
    // drop the edit still waiting in the debounce.
    window.addEventListener('pagehide', onPageHide, { capture: true })
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('pagehide', onPageHide, { capture: true })
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [flushNow, live])

  useEffect(() => {
    // Local first: once seeded, the editor document is the source of truth.
    // Re-seeding on every `value` change would replace the document under the
    // caret each time a save echoes back, dropping the newlines typed while the
    // round trip was in flight. Callers key this component by record id, so a
    // different record mounts a fresh editor. Read-only views still follow the
    // incoming value because nothing can be typed into them.
    if (collaboration) {
      // Collaboration owns the initial content. Even when the HTTP response
      // contains a body, never replace the provider fragment from React props.
      seeded.current = true
      loading.current = false
      lastCommitted.current = value
      return
    }
    if (seeded.current && editable) return
    if (seeded.current && value === lastCommitted.current) return

    loading.current = true
    seeded.current = true
    editor.replaceBlocks(editor.document, seedBlocks(editor, value, format))
    lastCommitted.current = value
    queueMicrotask(() => {
      loading.current = false
    })
  }, [collaboration, editable, editor, format, value])

  const childTargetOrg = childPageLinkTarget?.org
  const childTargetRepo = childPageLinkTarget?.repo
  const childTargetId = childPageLinkTarget?.dataId
  const childTargetOperator = childPageLinkTarget?.operatorId
  useEffect(() => {
    if (!editable || format !== 'richText' || !childTargetOrg || !childTargetRepo || !childTargetId) return
    return registerChildPageLinkEditor(
      { org: childTargetOrg, repo: childTargetRepo, dataId: childTargetId, operatorId: childTargetOperator },
      async (page) => {
        if (composing.current || editor.prosemirrorView?.composing) return false
        if (!containsChildPageLink(editor.document, page.href)) {
          const last = editor.document.at(-1)!
          const block = childPageLinkBlock(page)
          if (last.type === 'paragraph' && !last.content.length && !last.children.length) {
            editor.updateBlock(last, block)
          } else {
            editor.insertBlocks([block], last, 'after')
          }
        }
        return (await saveChildPageLink(page)) !== false
      },
    )
  }, [childTargetId, childTargetOperator, childTargetOrg, childTargetRepo, editable, editor, format, saveChildPageLink])

  useEditorChange((changedEditor) => {
    if (loading.current || !editable) return

    pendingValue.current = serializeDocument(changedEditor, format)
    // An IME can keep composition open while the user considers conversion
    // candidates for longer than the normal save debounce. Committing then
    // re-renders the parent around BlockNote's live composition DOM and can
    // duplicate its unconfirmed text. Keep the newest document locally and
    // wait until compositionend before allowing the save to reach the parent.
    if (composing.current) {
      // ProseMirror drops an inactive Android composition after five seconds,
      // even when the browser never dispatches compositionend. Follow its
      // actual state so the next ordinary edit can resume persistence.
      if (changedEditor.prosemirrorView?.composing !== false) return
      composing.current = false
      valueBeforeComposition.current = null
      live?.compositionEnded()
    }
    onDraftChangeRef.current?.(pendingValue.current)
    onPendingChangeRef.current?.(true)
    schedulePendingCommit()
  }, editor)

  // Live no longer narrates its own connection, so `data-live-collab` is the
  // one place a room's actual attachment is published: absent until a room
  // has carried this body, "off" while none does. The end-to-end suite waits
  // on "on" before asserting on a shared body.
  return (
    <div
      className={surface === 'page'
        ? 'record-body-blocknote record-body-page min-h-[420px] bg-background py-2'
        : 'record-body-blocknote rounded border border-border bg-surface px-2 py-3'}
      data-live-collab={liveCollab}
      onCompositionStartCapture={() => {
        composing.current = true
        valueBeforeComposition.current = pendingValue.current
        if (commitTimer.current !== null) {
          window.clearTimeout(commitTimer.current)
          commitTimer.current = null
        }
      }}
      onCompositionEndCapture={() => {
        composing.current = false
        valueBeforeComposition.current = null
        if (pendingValue.current !== null) {
          onDraftChangeRef.current?.(pendingValue.current)
          onPendingChangeRef.current?.(true)
          schedulePendingCommit()
        }
        live?.compositionEnded()
      }}
      onClickCapture={handleImageClickCapture}
      onKeyDownCapture={(event) => {
        // Leave BlockNote's normal Shift+Enter shortcut intact everywhere
        // except a connected, editable Python block with a caret in it.
        if (editable && event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey
          && !event.altKey && !event.nativeEvent.isComposing && !composing.current) {
          const selection = window.getSelection()
          const block = selection?.anchorNode?.parentElement?.closest('[data-content-type="codeBlock"]')
          const controls = block?.querySelector('[data-jupyter-controls]')
          if (controls && selection?.isCollapsed && event.target instanceof HTMLElement && event.target.contains(controls)) {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) controls.querySelector<HTMLButtonElement>('button[data-jupyter-run]')?.click()
            return
          }
        }
        handleImageKeyDownCapture(event)
      }}
      onPasteCapture={handlePageLinkPaste}
    >
      <BlockNoteView
        editor={editor}
        theme={theme}
        editable={editable}
        className="photon-blocknote"
        data-theming-css-variables-demo
        slashMenu={false}
      >
        {editable && format === 'richText' && imageTarget && (
          <SuggestionMenuController triggerCharacter="@" getItems={getMentionItems} />
        )}
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={async (query) =>
            filterSuggestionItems(
              [
                ...getDefaultReactSlashMenuItems(editor),
                insertHtmlPreviewItem(editor),
                ...(editable && format === 'richText' && onCreateChildPage ? [{
                  title: t('editor.childPageTitle'),
                  subtext: t('editor.childPageDescription'),
                  aliases: ['page', 'child', 'data', '子ページ', '子データ'],
                  group: t('editor.slashMenuOthers'),
                  icon: <FilePlus2 size={18} />,
                  onItemClick: () => { void createChildPage() },
                }] : []),
              ],
              query.normalize('NFKC').trim(),
            )
          }
        />
      </BlockNoteView>
      {pastedPage && childPageLinkTarget && onResolvePastedPage && onMovePastedPage && (
        <PastedPageLinkDialog
          dataId={pastedPage.dataId}
          parentId={childPageLinkTarget.dataId}
          resolvePage={onResolvePastedPage}
          onClose={closePastedPage}
          restoreFocus={() => { if (mounted.current) editor.focus() }}
          onPasteUrl={() => {
            editor.pasteText(pastedPage.text)
            closePastedPage()
          }}
          onMention={insertPageMention}
          onChild={addPastedChild}
        />
      )}
      <dialog
        ref={imagePreviewDialogRef}
        className="m-0 h-dvh w-screen max-h-none max-w-none overflow-hidden border-0 bg-transparent p-0 text-white backdrop:bg-black/45 backdrop:backdrop-blur-sm"
        aria-label={t('editor.imagePreview')}
        onClose={() => {
          imagePreviewPointers.current.clear()
          imagePreviewGesture.current = null
          setImagePreview(null)
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeImagePreview()
        }}
      >
        {imagePreview && (
          <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
            <button
              type="button"
              className="absolute inset-0 z-0 h-full w-full cursor-zoom-out border-0 bg-transparent p-0"
              aria-label={t('editor.closeImagePreview')}
              onClick={closeImagePreview}
            />
            <div
              ref={imagePreviewStageRef}
              className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden"
              onPointerDown={handleImagePreviewPointerDown}
              onPointerMove={handleImagePreviewPointerMove}
              onPointerUp={finishImagePreviewPointer}
              onPointerCancel={finishImagePreviewPointer}
              onDoubleClick={(event) => zoomImageAt(imagePreviewZoom > 1 ? 1 : 2, event.clientX, event.clientY)}
              onWheel={handleImagePreviewWheel}
            >
              <img
                src={imagePreview.src}
                alt={imagePreview.alt}
                draggable={false}
                className="pointer-events-auto max-h-[90dvh] max-w-[95vw] touch-none select-none object-contain"
                style={{ transform: `translate3d(${imagePreviewOffset.x}px, ${imagePreviewOffset.y}px, 0) scale(${imagePreviewZoom})` }}
              />
            </div>
            <div
              className="absolute right-4 top-4 z-20 flex items-center gap-1.5 rounded-full bg-black/70 p-1.5 text-sm shadow-lg"
              style={{ top: 'max(env(safe-area-inset-top), 1rem)', right: 'max(env(safe-area-inset-right), 1rem)' }}
              role="group"
              aria-label={t('editor.imagePreview')}
            >
              <button
                type="button"
                className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40"
                aria-label={t('editor.zoomOutImage')}
                onClick={() => zoomImageAt(imagePreviewZoom - 0.5)}
                disabled={imagePreviewZoom <= 1}
              >
                <Minus size={20} />
              </button>
              <span className="min-w-12 text-center tabular-nums" aria-live="polite">{Math.round(imagePreviewZoom * 100)}%</span>
              <button
                type="button"
                className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40"
                aria-label={t('editor.zoomInImage')}
                onClick={() => zoomImageAt(imagePreviewZoom + 0.5)}
                disabled={imagePreviewZoom >= MAX_IMAGE_PREVIEW_ZOOM}
              >
                <Plus size={20} />
              </button>
              <button
                type="button"
                className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15"
                aria-label={t('editor.resetImageZoom')}
                onClick={() => zoomImageAt(1)}
              >
                <RotateCcw size={18} />
              </button>
              <button
                ref={imagePreviewCloseRef}
                type="button"
                className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15"
                aria-label={t('editor.closeImagePreview')}
                onClick={closeImagePreview}
              >
                <X size={20} />
              </button>
            </div>
          </div>
        )}
      </dialog>
      {creatingChildPage && (
        <p role="status" className="mt-2 px-2 text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      )}
      {childPageError && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 px-2 text-sm text-destructive">
          <span>{childPageError}</span>
          <button type="button" className="font-medium underline" onClick={() => void createChildPage()}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {mentionsFailed && (
        <p role="alert" className="mt-2 px-2 text-sm text-destructive">
          {t('editor.mentionsFailed')}
        </p>
      )}
      {uploadFailed && (
        <p role="alert" className="mt-2 px-2 text-sm text-destructive">
          {t('editor.imageUploadFailed')}
        </p>
      )}
    </div>
  )
}

function insertChildPageLink(editor: BodyEditor, anchorId: string, page: ChildPageLink, resumeEditing = editor.isFocused()) {
  // Keep the link at the original insertion point across the create request.
  const anchor = editor.getBlock(anchorId) ?? editor.document.at(-1)!
  const block = childPageLinkBlock(page)
  const continueEditing = resumeEditing && editor.getTextCursorPosition().block.id === anchorId
  const card = anchor.type === 'paragraph' && anchor.content.length === 0
    ? editor.updateBlock(anchor, block)
    : editor.insertBlocks([block], anchor, 'after')[0]
  if (continueEditing) {
    const next = editor.getNextBlock(card) ?? editor.insertBlocks([{ type: 'paragraph' }], card, 'after')[0]
    editor.setTextCursorPosition(next, 'start')
  }
}

/**
 * The slash menu entry for the htmlPreview block. Offered in every format:
 * only richText stores it losslessly, but the lossy formats degrade it to an
 * ```html fence rather than dropping it, the same policy as everything else
 * Markdown cannot hold.
 */
function insertHtmlPreviewItem(editor: BodyEditor) {
  return {
    title: t('editor.htmlBlockTitle'),
    subtext: t('editor.htmlBlockSubtext'),
    aliases: ['html', 'iframe', 'artifact', 'preview'],
    group: t('editor.slashMenuOthers'),
    icon: <CodeXml size={18} />,
    onItemClick: () => {
      insertOrUpdateBlockForSlashMenu(editor, { type: 'htmlPreview' })
    },
  }
}

function serializeDocument(
  editor: BodyEditor,
  format: RecordBodyFormat,
): string {
  return serializeBlocks(editor, editor.document, format)
}

function serializeBlocks(
  editor: BodyEditor,
  blocks: BodyEditor['document'],
  format: RecordBodyFormat,
): string {
  if (format === 'richText') return JSON.stringify(blocks)
  if (format === 'html') return editor.blocksToHTMLLossy(blocks)
  return editor.blocksToMarkdownLossy(
    withImageWidthFragments(blocks) as typeof blocks,
  )
}

/** Parsed body blocks with every default filled in, as a document holds them. */
function fullBlocks(editor: BodyEditor, blocks: BodyPartialBlock[]): BodyEditor['document'] {
  const doc = blocksToYDoc(editor, blocks, appKitConfig.dataLive.fragmentName)
  try {
    return yXmlFragmentToBlocks(editor, doc.getXmlFragment(appKitConfig.dataLive.fragmentName))
  } finally {
    doc.destroy()
  }
}

/**
 * A merge that kept both sides' version of a block keeps both of its ids
 * too. The copy that comes second gets new ones, all the way down.
 */
function withUniqueBlockIds(blocks: BodyEditor['document']): BodyEditor['document'] {
  const seen = new Set<string>()
  const visit = (block: BodyEditor['document'][number]): BodyEditor['document'][number] => {
    const children = block.children.map(visit)
    if (!seen.has(block.id)) {
      seen.add(block.id)
      return { ...block, children }
    }
    const id = globalThis.crypto?.randomUUID?.() ?? `${block.id}-${seen.size}`
    seen.add(id)
    return { ...block, id, children }
  }
  return blocks.map(visit)
}

/**
 * Re-point the editor's Yjs plugins at a room, in place.
 *
 * This is what BlockNote's own fork/merge does. The sync plugin re-renders
 * the document from the room on registration and keeps the selection at the
 * same positions, so when the room already holds what is on screen nothing
 * visible changes -- no remount, no lost caret, no broken composition.
 */
/** BlockNote's YUndoExtension, on a given undo manager. */
function roomUndoExtension(undoManager: Y.UndoManager): ReturnType<typeof YUndoExtension> {
  // Same shape as YUndoExtension; typed as it, since BlockNote's source and
  // built typings disagree on this overload's arity.
  const factory = createExtension({
    key: 'yUndo',
    prosemirrorPlugins: [yUndoPlugin({ undoManager })],
    dependsOn: ['yCursor', 'ySync'],
    undoCommand,
    redoCommand,
  } as const) as unknown as typeof YUndoExtension
  return factory()
}

function bindEditorToRoom(
  editor: BodyEditor,
  provider: PhotonLiveProvider,
  undoManager?: Y.UndoManager,
): void {
  editor.unregisterExtension(['ySync', 'yCursor', 'yUndo'])
  editor.registerExtension([
    YSyncExtension({ fragment: provider.fragment }),
    YCursorExtension({
      fragment: provider.fragment,
      user: provider.user,
      provider: { awareness: provider.awareness },
      showCursorLabels: 'activity',
    }),
    undoManager ? roomUndoExtension(undoManager) : YUndoExtension(),
  ])
}

function seedBlocks(
  editor: BodyEditor,
  value: string,
  format: RecordBodyFormat,
): BodyPartialBlock[] {
  if (format === 'richText' && value) {
    const parsed = richTextDocumentBlocks(parseRichTextDocument(value)) as BodyPartialBlock[] | undefined
    if (parsed) return parsed
    // A value that predates the property's conversion — most likely plain
    // Markdown text still sitting in it. Opening it as content beats
    // opening a blank page over someone's body text.
  }
  if (format === 'html' && looksLikeHtml(value)) {
    return editor.tryParseHTMLToBlocks(value)
  }
  return takeImageWidthFragments(editor.tryParseMarkdownToBlocks(value || ''))
}


/**
 * Whether an Html Property's value is really markup. Kept for the block
 * editor's seeding path even though artifact-shaped values no longer reach
 * it, because a read-only view can still be handed either dialect.
 */
function looksLikeHtml(value: string): boolean {
  return /^\s*</.test(value)
}
