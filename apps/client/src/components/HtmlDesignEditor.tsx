import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { ArrowDown, ArrowUp, Copy, CornerLeftUp, Redo2, Trash2, Undo2 } from 'lucide-react'
import {
  DESIGN_CHANNEL, designDocument, parseDesignMessage,
  type DesignCommand, type DesignMessage, type DesignSelection,
} from '../lib/html/designDocument'
import {
  duplicateNode, removeNode, reorderNode, setStyles, setText, type HtmlEditResult,
} from '../lib/html/htmlSourceEdit'
import { useI18n } from '../i18n'
import { hasShortcutModifier } from '../lib/ui/platform'

/** Dragging a color or holding an arrow key is one step to undo, not fifty. */
const COALESCE_MS = 800
const HISTORY_LIMIT = 100

/** Numbers are border-box pixels; the frame turns them into CSS for the element. */
type AppliedStyles = Record<string, string | number | null>
type Snapshot = { source: string; selected: number | null }

export type HtmlDesignEditorHandle = { requestSave: () => void }

/**
 * Hand-editing for an HTML artifact: select, drag, resize, retype and restyle
 * what the document shows. The frame keeps the preview's sandbox, and every edit
 * is a patch to the source string rather than a dump of the rendered DOM; see
 * `htmlSourceEdit.ts` for why.
 */
export default function HtmlDesignEditor({
  source,
  onChange,
  onSave,
  ref,
}: {
  source: string
  onChange: (source: string) => void
  /** Called once everything typed so far has gone through `onChange`. */
  onSave: () => void
  ref?: Ref<HtmlDesignEditorHandle>
}) {
  const { t } = useI18n()
  const [frame, setFrame] = useState(() => ({ version: 0, html: designDocument(source) }))
  const [selection, setSelection] = useState<DesignSelection | null>(null)
  const [refused, setRefused] = useState(false)
  const [history, setHistory] = useState({ canUndo: false, canRedo: false })
  const iframe = useRef<HTMLIFrameElement | null>(null)
  const current = useRef<Snapshot>({ source, selected: null })
  const past = useRef<Snapshot[]>([])
  const future = useRef<Snapshot[]>([])
  const lastEdit = useRef({ key: '', at: 0 })
  const scroll = useRef({ x: 0, y: 0 })
  const ready = useRef(false)

  const post = useCallback((message: Record<string, unknown>) => {
    // The sandboxed frame has an opaque origin, which only '*' can address.
    iframe.current?.contentWindow?.postMessage({ channel: DESIGN_CHANNEL, ...message }, '*')
  }, [])

  /**
   * Rebuilding the frame drops its focus, and WebKit does not focus a clicked
   * button, so shortcuts would go nowhere. Focus someone placed is left alone.
   */
  const focusCanvas = useCallback(() => {
    if (!document.activeElement || document.activeElement === document.body) iframe.current?.focus()
  }, [])

  const reload = useCallback(() => {
    ready.current = false
    const html = designDocument(current.current.source)
    setFrame((previous) => ({ version: previous.version + 1, html }))
  }, [])

  const show = useCallback((next: Snapshot) => {
    current.current = next
    setHistory({ canUndo: past.current.length > 0, canRedo: future.current.length > 0 })
    onChange(next.source)
  }, [onChange])

  /** `live` edits are already on screen; the others need the frame rebuilt. */
  const commit = useCallback((result: HtmlEditResult | null, key: string, live: boolean) => {
    setRefused(result === null)
    if (result === null) {
      if (live) reload()
      return
    }
    if (result.source === current.current.source) return
    const now = Date.now()
    if (!key || lastEdit.current.key !== key || now - lastEdit.current.at > COALESCE_MS) {
      past.current = [...past.current, current.current].slice(-HISTORY_LIMIT)
    }
    lastEdit.current = { key, at: now }
    future.current = []
    show(result)
    if (!live) reload()
  }, [reload, show])

  const run = useCallback((command: DesignCommand | 'up' | 'down') => {
    const { source: now, selected } = current.current
    if (command === 'save') {
      onSave()
      return
    }
    if (command === 'undo' || command === 'redo') {
      const [from, to] = command === 'undo' ? [past, future] : [future, past]
      const next = from.current.at(-1)
      if (!next) return
      from.current = from.current.slice(0, -1)
      to.current = [...to.current, current.current]
      lastEdit.current = { key: '', at: 0 }
      setRefused(false)
      show(next)
      reload()
      return
    }
    if (selected === null) return
    const edit = {
      duplicate: () => duplicateNode(now, selected),
      remove: () => removeNode(now, selected),
      up: () => reorderNode(now, selected, -1),
      down: () => reorderNode(now, selected, 1),
    }[command]
    commit(edit(), '', false)
  }, [commit, onSave, reload, show])

  const receive = useCallback((message: DesignMessage) => {
    const { source: now } = current.current
    switch (message.kind) {
      case 'ready':
        ready.current = true
        post({ action: 'restore', id: current.current.selected, ...scroll.current })
        focusCanvas()
        break
      case 'scroll':
        scroll.current = { x: message.x, y: message.y }
        break
      case 'select':
        current.current = { ...current.current, selected: message.selection?.id ?? null }
        setSelection(message.selection)
        break
      case 'styles':
        commit(
          setStyles(now, message.id, message.styles),
          `${message.id} ${Object.keys(message.styles).join()}`,
          true,
        )
        break
      case 'text':
        commit(setText(now, message.id, message.index, message.before, message.after), '', true)
        break
      case 'command':
        run(message.command)
        break
    }
  }, [commit, focusCanvas, post, run])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframe.current || event.source !== iframe.current.contentWindow) return
      const message = parseDesignMessage(event.data)
      if (message) receive(message)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [receive])

  // The frame handles its own keys. These are for focus left on a button, here
  // or in the header above; a field anywhere on the page keeps its own undo.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !hasShortcutModifier(event) || event.key.toLowerCase() !== 'z') return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      run(event.shiftKey ? 'redo' : 'undo')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [run])

  // Text being typed lives in the frame, so the frame has to answer first. One
  // that is still loading has none, and could not answer.
  useImperativeHandle(ref, () => ({
    requestSave: () => {
      if (ready.current) post({ action: 'save' })
      else onSave()
    },
  }), [onSave, post])

  const apply = (styles: AppliedStyles) => {
    if (selection) post({ action: 'apply', id: selection.id, styles })
  }
  const px = (value: number | null) => (value === null ? null : `${value}px`)
  const isBody = selection?.tag === 'body'

  return (
    <div
      data-testid="html-design-editor"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1 text-xs">
        <HistoryButton label={t('editor.design.undo')} disabled={!history.canUndo} onClick={() => run('undo')}><Undo2 /></HistoryButton>
        <HistoryButton label={t('editor.design.redo')} disabled={!history.canRedo} onClick={() => run('redo')}><Redo2 /></HistoryButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <iframe
          key={frame.version}
          ref={iframe}
          data-testid="html-design-frame"
          sandbox="allow-scripts"
          srcDoc={frame.html}
          title={t('editor.design.frameTitle')}
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
        <aside
          aria-label={t('editor.design.panel')}
          className="max-h-[45%] shrink-0 overflow-y-auto border-t border-border bg-surface p-3 text-xs md:max-h-none md:w-56 md:border-l md:border-t-0"
        >
          <div className="mb-3 flex flex-wrap gap-0.5">
            {selection && !isBody ? (
              <>
                <IconButton label={t('editor.design.selectParent')} onClick={() => { post({ action: 'parent' }); focusCanvas() }}><CornerLeftUp /></IconButton>
                <IconButton label={t('editor.design.moveUp')} onClick={() => run('up')}><ArrowUp /></IconButton>
                <IconButton label={t('editor.design.moveDown')} onClick={() => run('down')}><ArrowDown /></IconButton>
                <IconButton label={t('editor.design.duplicate')} onClick={() => run('duplicate')}><Copy /></IconButton>
                <IconButton label={t('editor.design.delete')} onClick={() => run('remove')}><Trash2 /></IconButton>
              </>
            ) : null}
          </div>
          {refused ? (
            <p role="alert" className="mb-3 text-destructive">{t('editor.design.refused')}</p>
          ) : null}
          {selection ? (
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2 font-mono text-muted-foreground" data-testid="html-design-selected">
                &lt;{selection.tag}&gt;
              </div>
              {!isBody ? (
                <>
                  {selection.x !== null && selection.y !== null ? (
                    <>
                      <NumberField label="X" value={selection.x} onCommit={(x) => apply({ translate: `${x ?? 0}px ${selection.y}px` })} />
                      <NumberField label="Y" value={selection.y} onCommit={(y) => apply({ translate: `${selection.x}px ${y ?? 0}px` })} />
                    </>
                  ) : null}
                  <NumberField label={t('editor.design.width')} min={0} value={selection.width} onCommit={(width) => apply({ width })} />
                  <NumberField label={t('editor.design.height')} min={0} value={selection.height} onCommit={(height) => apply({ height })} />
                </>
              ) : null}
              <ColorField label={t('editor.design.textColor')} value={selection.color} onChange={(color) => apply({ color })} />
              <ColorField label={t('editor.design.background')} value={selection.background} onChange={(color) => apply({ 'background-color': color })} />
              <NumberField label={t('editor.design.fontSize')} min={1} value={selection.fontSize} onCommit={(size) => apply({ 'font-size': px(size) })} />
              <SelectField
                label={t('editor.design.fontWeight')}
                value={selection.fontWeight}
                options={['100', '200', '300', '400', '500', '600', '700', '800', '900'].map((weight) => [weight, weight])}
                onChange={(weight) => apply({ 'font-weight': weight })}
              />
              <SelectField
                label={t('editor.design.textAlign')}
                value={{ start: 'left', end: 'right' }[selection.textAlign] ?? selection.textAlign}
                options={[
                  ['left', t('editor.design.alignLeft')],
                  ['center', t('editor.design.alignCenter')],
                  ['right', t('editor.design.alignRight')],
                  ['justify', t('editor.design.alignJustify')],
                ]}
                onChange={(align) => apply({ 'text-align': align })}
              />
              <NumberField label={t('editor.design.padding')} min={0} value={selection.padding} onCommit={(size) => apply({ padding: px(size) })} />
              <NumberField label={t('editor.design.radius')} min={0} value={selection.radius} onCommit={(size) => apply({ 'border-radius': px(size) })} />
            </div>
          ) : (
            <p className="leading-relaxed text-muted-foreground">{t('editor.design.hint')}</p>
          )}
        </aside>
      </div>
    </div>
  )
}

const FIELD = 'h-7 w-full rounded border border-border bg-background px-1.5 text-xs text-foreground outline-none focus:border-primary'

function HistoryButton({ label, disabled, onClick, children }: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex shrink-0 items-center gap-1 rounded px-2 py-1 text-foreground hover:bg-muted disabled:opacity-40 [&_svg]:size-3.5"
    >
      {children}
      {label}
    </button>
  )
}

function IconButton({ label, onClick, children }: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}

/** Clearing the field takes the setting back off, so the document's own CSS applies. */
function NumberField({ label, value, min, onCommit }: {
  label: string
  value: number | null
  min?: number
  onCommit: (value: number | null) => void
}) {
  // Null while the person is not typing, so a drag in the frame shows through.
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    setDraft(null)
    if (draft === null) return
    const next = draft.trim() === '' ? null : Number(draft)
    if (next === value || (next !== null && (!Number.isFinite(next) || (min !== undefined && next < min)))) return
    onCommit(next)
  }
  return (
    <label className="flex flex-col gap-1 text-muted-foreground">
      {label}
      <input
        type="number"
        min={min}
        value={draft ?? value ?? ''}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) commit()
        }}
        className={FIELD}
      />
    </label>
  )
}

function ColorField({ label, value, onChange }: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="flex flex-col gap-1 text-muted-foreground">
      {label}
      <input
        type="color"
        value={value || '#ffffff'}
        onChange={(event) => onChange(event.target.value)}
        className="h-7 w-full cursor-pointer rounded border border-border bg-background p-0.5"
      />
    </label>
  )
}

function SelectField({ label, value, options, onChange }: {
  label: string
  value: string
  options: string[][]
  onChange: (value: string) => void
}) {
  return (
    <label className="flex flex-col gap-1 text-muted-foreground">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)} className={FIELD}>
        {options.some(([option]) => option === value) ? null : <option value={value}>{value}</option>}
        {options.map(([option, name]) => <option key={option} value={option}>{name}</option>)}
      </select>
    </label>
  )
}
