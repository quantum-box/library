/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import * as Y from 'yjs'
import { setIfChanged } from '../yjs/setIfChanged'
import { ydoc, attachmentsArray, idbSynced } from '../yjs/yjsProvider'
import {
  buildWorkspaceAttachment,
  createServerAttachment,
  deleteServerAttachment,
  fetchServerAttachments,
  linkServerAttachment,
  unlinkServerAttachment,
} from './attachmentsApi'
import type {
  AttachmentSurfaceRef,
  CreateWorkspaceAttachmentInput,
  WorkspaceAttachment,
} from './types'

const runtimeFiles = new Map<string, { file: File; objectUrl: string }>()

interface AttachmentsContextValue {
  attachments: WorkspaceAttachment[]
  ready: boolean
  createAttachment: (input: CreateWorkspaceAttachmentInput) => Promise<WorkspaceAttachment>
  linkAttachment: (attachmentId: string, surface: AttachmentSurfaceRef) => Promise<WorkspaceAttachment | null>
  unlinkAttachment: (attachmentId: string, surface: AttachmentSurfaceRef) => Promise<WorkspaceAttachment | null>
  deleteAttachment: (attachmentId: string) => Promise<void>
  attachmentsForSurface: (surface: AttachmentSurfaceRef) => WorkspaceAttachment[]
}

const AttachmentsContext = createContext<AttachmentsContextValue | null>(null)

function ymapToAttachment(ymap: Y.Map<string>): WorkspaceAttachment {
  const rawLinks = ymap.get('links') as string | undefined
  const rawPreviewMetadata = ymap.get('previewMetadata') as string | undefined
  const id = (ymap.get('id') as string) ?? ''
  const runtime = runtimeFiles.get(id)

  return {
    id,
    workspaceId: (ymap.get('workspaceId') as string) ?? '',
    filename: (ymap.get('filename') as string) ?? '',
    contentType: (ymap.get('contentType') as string) ?? 'application/octet-stream',
    byteSize: Number(ymap.get('byteSize') ?? 0),
    storageProvider: ((ymap.get('storageProvider') as string) ?? 'web-object-storage') as WorkspaceAttachment['storageProvider'],
    storageKey: (ymap.get('storageKey') as string) ?? '',
    contentStatus: ((ymap.get('contentStatus') as string) ?? 'local_cache') as WorkspaceAttachment['contentStatus'],
    previewMetadata: rawPreviewMetadata
      ? JSON.parse(rawPreviewMetadata) as WorkspaceAttachment['previewMetadata']
      : { fileType: 'unknown', previewStatus: 'metadata_only' },
    createdBy: (ymap.get('createdBy') as string) || null,
    createdAt: (ymap.get('createdAt') as string) ?? '',
    updatedAt: (ymap.get('updatedAt') as string) ?? '',
    links: rawLinks ? JSON.parse(rawLinks) as WorkspaceAttachment['links'] : [],
    file: runtime?.file,
    objectUrl: runtime?.objectUrl,
  }
}

function writeAttachmentToYMap(ymap: Y.Map<string>, attachment: WorkspaceAttachment) {
  setIfChanged(ymap, 'id', attachment.id)
  setIfChanged(ymap, 'workspaceId', attachment.workspaceId)
  setIfChanged(ymap, 'filename', attachment.filename)
  setIfChanged(ymap, 'contentType', attachment.contentType)
  setIfChanged(ymap, 'byteSize', String(attachment.byteSize))
  setIfChanged(ymap, 'storageProvider', attachment.storageProvider)
  setIfChanged(ymap, 'storageKey', attachment.storageKey)
  setIfChanged(ymap, 'contentStatus', attachment.contentStatus)
  setIfChanged(ymap, 'previewMetadata', JSON.stringify(attachment.previewMetadata))
  setIfChanged(ymap, 'createdBy', attachment.createdBy ?? '')
  setIfChanged(ymap, 'createdAt', attachment.createdAt)
  setIfChanged(ymap, 'updatedAt', attachment.updatedAt)
  setIfChanged(ymap, 'links', JSON.stringify(attachment.links))
}

function findYAttachment(id: string): Y.Map<string> | null {
  for (let i = 0; i < attachmentsArray.length; i++) {
    const ymap = attachmentsArray.get(i)
    if (ymap.get('id') === id) return ymap
  }
  return null
}

function readYAttachment(id: string): WorkspaceAttachment | null {
  const ymap = findYAttachment(id)
  return ymap ? ymapToAttachment(ymap) : null
}

function upsertYAttachment(attachment: WorkspaceAttachment) {
  const existing = findYAttachment(attachment.id)
  if (existing) {
    writeAttachmentToYMap(existing, attachment)
    removeDuplicateYAttachments(attachment.id, existing)
    return
  }
  const ymap = new Y.Map<string>()
  writeAttachmentToYMap(ymap, attachment)
  attachmentsArray.push([ymap])
}

function removeDuplicateYAttachments(id: string, keep: Y.Map<string>) {
  for (let i = attachmentsArray.length - 1; i >= 0; i--) {
    const ymap = attachmentsArray.get(i)
    if (ymap !== keep && ymap.get('id') === id) {
      attachmentsArray.delete(i, 1)
    }
  }
}

function removeYAttachment(attachmentId: string) {
  for (let i = 0; i < attachmentsArray.length; i++) {
    if (attachmentsArray.get(i).get('id') === attachmentId) {
      attachmentsArray.delete(i, 1)
      return
    }
  }
}

function snapshot(): WorkspaceAttachment[] {
  const result = new Map<string, WorkspaceAttachment>()
  attachmentsArray.forEach((ymap) => {
    const attachment = ymapToAttachment(ymap)
    if (attachment.id) {
      result.set(attachment.id, attachment)
    }
  })
  return [...result.values()]
}

export function AttachmentsProvider({ children }: { children: ReactNode }) {
  const [attachments, setAttachments] = useState<WorkspaceAttachment[]>([])
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let rafId: number | null = null
    let observing = false
    let unmounted = false

    function debouncedSnapshot() {
      if (unmounted) return
      if (rafId !== null) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (!unmounted) setAttachments(snapshot())
      })
    }

    idbSynced.then(() => {
      if (unmounted) return
      setAttachments(snapshot())
      setReady(true)
      attachmentsArray.observeDeep(debouncedSnapshot)
      observing = true
    })

    return () => {
      unmounted = true
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (observing) attachmentsArray.unobserveDeep(debouncedSnapshot)
    }
  }, [])

  useEffect(() => {
    if (!ready) return
    let cancelled = false
    fetchServerAttachments()
      .then((serverAttachments) => {
        if (cancelled) return
        ydoc.transact(() => {
          for (const attachment of serverAttachments) {
            upsertYAttachment(attachment)
          }
        })
      })
      .catch((error: unknown) => {
        console.warn('Failed to hydrate attachment metadata from the application server', error)
      })
    return () => {
      cancelled = true
    }
  }, [ready])

  const createAttachment = useCallback(async (input: CreateWorkspaceAttachmentInput) => {
    const attachment = buildWorkspaceAttachment(input)
    const objectUrl = URL.createObjectURL(input.file)
    runtimeFiles.set(attachment.id, { file: input.file, objectUrl })
    const withRuntime = { ...attachment, file: input.file, objectUrl }
    ydoc.transact(() => upsertYAttachment(withRuntime))
    try {
      const stored = await createServerAttachment(input, attachment)
      const committed = { ...stored, file: input.file, objectUrl }
      ydoc.transact(() => upsertYAttachment(committed))
      return committed
    } catch (error) {
      ydoc.transact(() => removeYAttachment(attachment.id))
      URL.revokeObjectURL(objectUrl)
      runtimeFiles.delete(attachment.id)
      throw error
    }
  }, [])

  const linkAttachment = useCallback(async (attachmentId: string, surface: AttachmentSurfaceRef) => {
    const previous = readYAttachment(attachmentId)
    const alreadyLinked = previous?.links.some((link) =>
      link.surfaceType === surface.surfaceType && link.surfaceId === surface.surfaceId
    )
    const optimistic = previous && !alreadyLinked
      ? {
          ...previous,
          updatedAt: new Date().toISOString(),
          links: [...previous.links, {
            id: globalThis.crypto?.randomUUID?.() ?? `attachment-link-${Date.now()}`,
            attachmentId,
            surfaceType: surface.surfaceType,
            surfaceId: surface.surfaceId,
            createdAt: new Date().toISOString(),
          }],
        }
      : previous
    if (optimistic && optimistic !== previous) {
      ydoc.transact(() => upsertYAttachment(optimistic))
    }
    try {
      const attachment = await linkServerAttachment(attachmentId, surface)
      const runtime = runtimeFiles.get(attachment.id)
      const committed = { ...attachment, file: runtime?.file, objectUrl: runtime?.objectUrl }
      ydoc.transact(() => upsertYAttachment(committed))
      return committed
    } catch (error) {
      if (previous) ydoc.transact(() => upsertYAttachment(previous))
      throw error
    }
  }, [])

  const unlinkAttachment = useCallback(async (
    attachmentId: string,
    surface: AttachmentSurfaceRef
  ) => {
    const previous = readYAttachment(attachmentId)
    const links = previous?.links.filter((link) =>
      link.surfaceType !== surface.surfaceType || link.surfaceId !== surface.surfaceId
    )
    if (previous && links && links.length !== previous.links.length) {
      ydoc.transact(() => {
        if (links.length === 0) removeYAttachment(attachmentId)
        else upsertYAttachment({ ...previous, links, updatedAt: new Date().toISOString() })
      })
    }
    try {
      const attachment = await unlinkServerAttachment(attachmentId, surface)
      if (!attachment) {
        const runtime = runtimeFiles.get(attachmentId)
        if (runtime) {
          URL.revokeObjectURL(runtime.objectUrl)
          runtimeFiles.delete(attachmentId)
        }
        ydoc.transact(() => removeYAttachment(attachmentId))
        return null
      }

      const runtime = runtimeFiles.get(attachment.id)
      const committed = { ...attachment, file: runtime?.file, objectUrl: runtime?.objectUrl }
      ydoc.transact(() => upsertYAttachment(committed))
      return committed
    } catch (error) {
      if (previous) ydoc.transact(() => upsertYAttachment(previous))
      throw error
    }
  }, [])

  const deleteAttachment = useCallback(async (attachmentId: string) => {
    const previous = readYAttachment(attachmentId)
    ydoc.transact(() => removeYAttachment(attachmentId))
    try {
      await deleteServerAttachment(attachmentId)
      const runtime = runtimeFiles.get(attachmentId)
      if (runtime) {
        URL.revokeObjectURL(runtime.objectUrl)
        runtimeFiles.delete(attachmentId)
      }
    } catch (error) {
      if (previous) ydoc.transact(() => upsertYAttachment(previous))
      throw error
    }
  }, [])

  const attachmentsForSurface = useCallback(
    (surface: AttachmentSurfaceRef) =>
      attachments.filter((attachment) =>
        attachment.links.some((link) =>
          link.surfaceType === surface.surfaceType && link.surfaceId === surface.surfaceId
        )
      ),
    [attachments]
  )

  const value = useMemo(
    () => ({
      attachments,
      ready,
      createAttachment,
      linkAttachment,
      unlinkAttachment,
      deleteAttachment,
      attachmentsForSurface,
    }),
    [
      attachments,
      attachmentsForSurface,
      createAttachment,
      deleteAttachment,
      linkAttachment,
      ready,
      unlinkAttachment,
    ]
  )

  return <AttachmentsContext.Provider value={value}>{children}</AttachmentsContext.Provider>
}

export function useWorkspaceAttachments() {
  const ctx = useContext(AttachmentsContext)
  if (!ctx) throw new Error('useWorkspaceAttachments must be used within AttachmentsProvider')
  return ctx
}
