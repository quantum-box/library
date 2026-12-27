import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { MessageKey } from '../../i18n'
import { jupyterDocument, useJupyterDocument, useJupyterPreview } from '../../lib/desktop/jupyter'
import type { NotebookCell } from '../../lib/notebook'
import { cellEdit, emptyOutput, hasCellChanges, initialCells, persisted, type CellEditor, type DraftCell } from '../notebook/draft'
import { hasShortcutModifier } from '../../lib/ui/platform'
import {
  finishDocumentClose, localWorkspaceError, markDocumentDirty, onDocumentClose, saveLocalMarkdown, saveLocalNotebook,
  type NotebookEdit, type OpenNote,
} from '../../lib/desktop/localWorkspace'

type Draft = { handle: string; revision: string } & (
  | { count: number; cells: DraftCell[] }
  | { markdown: string; original: string }
)

function edit(cell: DraftCell): NotebookEdit {
  const change = cellEdit(cell)
  const value = persisted(cell)
  if (!value || change.kind === 'markdown') return change
  const { outputs, execution_count, formats } = value
  return { ...change, result: { outputs, execution_count, formats } }
}

function savedCell(cell: DraftCell, index: number): DraftCell {
  const { key, original, source } = cell
  const run = persisted(cell)
  const saved: NotebookCell = original.cell_type === 'code' && (run || source !== original.source)
    ? { cell_type: 'code', source, outputs: run ?? emptyOutput, execution_count: run?.execution_count ?? null }
    : { ...original, source }
  return { key, index, source, original: saved, live: run ? undefined : cell.live }
}

export interface DocumentControls {
  locked: boolean
  dirty: boolean
  saving: boolean
  error: MessageKey | null
  save: () => Promise<boolean>
}

export type NotebookEditor = DocumentControls & CellEditor

export interface MarkdownEditor extends DocumentControls {
  markdown: string
  change: (value: string) => void
}

function hasChanges(draft: Draft) {
  if ('markdown' in draft) return draft.markdown !== draft.original
  return hasCellChanges(draft.cells, draft.count)
}

export function useLocalDocument(busy: boolean, previewing: boolean) {
  // This object is the identity of the mounted kernel, not the last revision.
  // Saving and editing must leave the document and the running kernel intact.
  const [note, setNote] = useState<OpenNote | null>(null)
  const [draft, setDraft] = useState<Draft>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<MessageKey | null>(null)
  const [pending, setPending] = useState<{ proceed: () => void; cancel?: () => void }>()
  const submitting = useRef(false)
  useJupyterDocument(note)
  const { running } = useJupyterPreview()
  const executing = !!running && !!note && running === jupyterDocument(note)
  const dirty = !!draft && hasChanges(draft)
  const locked = busy || saving || executing
  const handle = draft?.handle

  function open(next: OpenNote | null) {
    if (!dirty && next && next.handle === handle && next.revision === draft?.revision && next.path === note?.path) return
    setNote(next)
    setError(null)
    setPending(undefined)
    setDraft(!next ? undefined : 'notebook' in next ? {
      handle: next.handle, revision: next.revision, count: next.notebook.cells.length,
      cells: initialCells(next.notebook),
    } : { handle: next.handle, revision: next.revision, markdown: next.markdown, original: next.markdown })
  }

  const update = useCallback((transform: (cells: DraftCell[]) => DraftCell[]) => {
    setDraft((current) => current && 'cells' in current && current.handle === handle
      ? { ...current, cells: transform(current.cells) } : current)
  }, [handle])
  const change = useCallback((markdown: string) => {
    setDraft((current) => current && 'markdown' in current && current.handle === handle
      ? { ...current, markdown } : current)
  }, [handle])

  async function save() {
    if (!draft || !dirty || locked || submitting.current) return false
    submitting.current = true
    setSaving(true)
    setError(null)
    try {
      if ('markdown' in draft) {
        const { revision } = await saveLocalMarkdown(draft.handle, draft.revision, draft.markdown)
        setDraft({ ...draft, revision, original: draft.markdown })
      } else {
        const { revision } = await saveLocalNotebook(draft.handle, draft.revision, draft.cells.map(edit))
        setDraft({ ...draft, revision, count: draft.cells.length, cells: draft.cells.map(savedCell) })
      }
      return true
    } catch (reason) {
      const message = localWorkspaceError(reason)
      setError(message === 'local.unavailable' ? 'notebook.saveFailed' : message)
      return false
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  function protect(action: () => void, cancel?: () => void) {
    if (submitting.current || busy) return
    if (dirty) setPending({ proceed: action, cancel })
    else action()
  }

  async function leave(choice: 'save' | 'discard' | 'cancel') {
    setPending(undefined)
    if (choice === 'cancel' || (choice === 'save' && !(await save()))) return pending?.cancel?.()
    // Discard only once the next picker/read succeeds. Cancelling a native
    // file dialog or opening an unreadable file leaves the draft available.
    pending?.proceed()
  }

  const onClose = useEffectEvent((target: string) => {
    if (handle !== target) return
    const finish = (confirmed: boolean) => void finishDocumentClose(target, confirmed).catch(() => setError('local.unavailable'))
    protect(() => finish(true), () => finish(false))
  })
  useEffect(() => {
    if (!handle) return
    const stop = onDocumentClose(onClose)
    return () => { void stop.then((unlisten) => unlisten()).catch(() => {}) }
  }, [handle])
  useEffect(() => {
    if (!handle) return
    void markDocumentDirty(handle, dirty).catch(() => {})
  }, [handle, dirty])

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || !hasShortcutModifier(event) || event.altKey || event.shiftKey) return
    if (event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (!pending && !previewing && !window.document.querySelector('[role="dialog"]')) void save()
    } else if (event.key.toLowerCase() === 'r' && dirty) {
      event.preventDefault()
      protect(() => window.location.reload())
    }
  })
  useEffect(() => {
    if (!handle) return
    const listener = (event: KeyboardEvent) => keyDown(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [handle])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const controls = { locked, dirty, saving, error, save }
  const editor: NotebookEditor | MarkdownEditor | undefined = draft && ('markdown' in draft
    ? { ...controls, markdown: draft.markdown, change }
    : { ...controls, cells: draft.cells, update })
  return { note, open, editor, protect, pending: !!pending, leave }
}
