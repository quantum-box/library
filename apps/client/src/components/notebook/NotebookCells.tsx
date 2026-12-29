import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { ArrowDown, ArrowUp, Check, NotebookText, Pencil, Plus, Trash2 } from 'lucide-react'
import { memo, useCallback, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../../i18n'
import { isPython, type Execution, type NotebookCell, type NotebookContents } from '../../lib/notebook'
import { CellPreview, ExecutionCount, pageSize } from './NotebookPreview'
import { NotebookOutput } from './NotebookOutput'
import { LocalCopyButton } from '../desktop/LocalCopyButton'
import { MarkdownInput, MarkdownMode } from '../desktop/LocalDocumentControls'
import { NotebookInput } from '../desktop/NotebookInput'
import { clearsResults, emptyOutput, type CellEditor, type DraftCell } from './draft'

// Only a local document can supply execution controls. The Git editor
// always renders passive output, even inside a desktop window.
export type RenderExecution = (props: {
  source: string
  saved: Execution
  editable: boolean
  notebook: { live?: Execution; disabled: boolean; onResult: (value?: Execution) => void }
}) => ReactNode

export function NotebookCells({ notebook, editor, actions, startEditing, settings, renderExecution, hasFileHeader }: {
  notebook: NotebookContents
  editor: CellEditor
  actions: ReactNode
  startEditing?: boolean
  settings?: ReactNode
  renderExecution?: RenderExecution
  hasFileHeader?: boolean
}) {
  const { t } = useI18n()
  const [limit, setLimit] = useState(pageSize)
  const [editing, setEditing] = useState<number | undefined>(startEditing ? 0 : undefined)
  const [removing, setRemoving] = useState<DraftCell>()
  const nextKey = useRef(notebook.cells.length)
  const { cells, locked, update } = editor
  const { language } = notebook
  // A minimal notebook may omit the kernel. Offer only explicit Python
  // execution. Never pick an interpreter from untrusted metadata.
  const python = !language || isPython(language)
  const syntax = python ? 'python' : language.trim().toLowerCase()
  const active = cells.findIndex((cell) => cell.key === editing)

  function insert(type: 'code' | 'markdown') {
    const key = nextKey.current++
    const at = active < 0 ? cells.length : active + 1
    const original: NotebookCell = type === 'markdown' ? { cell_type: type, source: '' }
      : { cell_type: type, source: '', execution_count: null, outputs: emptyOutput }
    update((all) => [...all.slice(0, at), { key, source: '', original }, ...all.slice(at)])
    setLimit(Math.max(limit, at + 1))
    setEditing(key)
  }

  const move = useCallback((to: number) => {
    if (active < 0 || to < 0 || to >= cells.length) return
    update((all) => {
      const copy = [...all]
      copy.splice(to, 0, ...copy.splice(active, 1))
      return copy
    })
    setLimit((current) => Math.max(current, to + 1))
  }, [active, cells.length, update])

  return (
    <article aria-label={t('notebook.title')} className="min-w-0 select-text space-y-5 pb-8">
      <div className="sticky top-0 z-10 -mx-1 -mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-background px-1 py-2 text-xs text-muted-foreground">
        {!hasFileHeader && <span className="flex items-center gap-2 font-medium text-foreground">
          <NotebookText className="size-4 text-primary" aria-hidden="true" />{t('notebook.title')}
        </span>}
        {!hasFileHeader && language && <span className="max-w-28 truncate" dir="auto">{language}</span>}
        {settings && python && cells.some((cell) => cell.original.cell_type === 'code' && cell.source.trim()) && settings}
        <div className={hasFileHeader ? 'flex flex-wrap items-center gap-1' : 'ml-auto flex flex-wrap items-center justify-end gap-1'}>
          <Button type="button" variant="ghost" size="sm" disabled={locked}
            title={t(active < 0 ? 'notebook.append' : 'notebook.insertBelow')} onClick={() => insert('code')}>
            <Plus aria-hidden="true" />{t('notebook.code')}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={locked}
            title={t(active < 0 ? 'notebook.append' : 'notebook.insertBelow')} onClick={() => insert('markdown')}>
            <Plus aria-hidden="true" />{t('notebook.markdown')}
          </Button>
          {!hasFileHeader && <><span className="mx-1 h-4 border-l border-border" />{actions}</>}
        </div>
        {hasFileHeader && actions}
      </div>
      {!cells.length && <p className="text-sm text-muted-foreground">{t('notebook.empty')}</p>}
      {cells.slice(0, limit).map((cell, index) => (
        <CellView key={cell.key} cell={cell} renderExecution={renderExecution} syntax={syntax} index={index}
          editing={cell.key === editing} locked={locked} count={cells.length}
          setEditing={setEditing} onMove={move} onRemove={setRemoving} update={update} />
      ))}
      {cells.length > limit && (
        <Button type="button" variant="secondary" className="w-full" onClick={() => setLimit(limit + pageSize)}>
          {t('libraryTable.loadMore')}
        </Button>
      )}
      <Dialog open={!!removing} onOpenChange={(next) => { if (!next) setRemoving(undefined) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('notebook.deleteTitle')}</DialogTitle>
            <DialogDescription>{t('notebook.deleteHint')}</DialogDescription>
          </DialogHeader>
          {removing?.source && <pre className="max-h-48 overflow-auto rounded-md bg-code p-3 text-xs">{removing.source}</pre>}
          <DialogFooter>
            <Button type="button" onClick={() => setRemoving(undefined)}>{t('common.cancel')}</Button>
            <Button type="button" variant="destructive" disabled={locked} onClick={() => {
              update((all) => all.filter((c) => c.key !== removing?.key))
              setRemoving(undefined)
              setEditing(undefined)
            }}>{t('common.delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  )
}

interface CellProps {
  cell: DraftCell
  syntax: string
  renderExecution?: RenderExecution
  index: number
  count: number
  locked: boolean
  editing: boolean
  setEditing: (key?: number) => void
  onMove: (to: number) => void
  onRemove: (cell: DraftCell) => void
  update: CellEditor['update']
}

// Keystrokes in one cell must not re-render every Markdown tree, output
// image and syntax highlighter in the notebook.
const CellView = memo(function CellView({ cell, syntax, renderExecution, index, count, locked, editing, setEditing, onMove, onRemove, update }: CellProps) {
  const { t, formatCount } = useI18n()
  const [sourceMode, setSourceMode] = useState(false)
  const { original, source, live } = cell
  const code = original.cell_type === 'code'
  const changed = original.source !== source
  const number = formatCount(index + 1)
  const label = t('notebook.editCell', { number })
  const onEdit = () => {
    setSourceMode(false)
    setEditing(cell.key)
  }
  const onDone = () => setEditing(undefined)
  function onChange(changes: Partial<Pick<DraftCell, 'source' | 'live'>>) {
    update((all) => all.map((c) => c.key === cell.key ? { ...c, ...changes } : c))
  }
  const edit = (
    <Button type="button" variant="ghost" size="sm" className="text-xs text-muted-foreground" disabled={locked}
      aria-label={label} title={label} onClick={onEdit}>
      <Pencil aria-hidden="true" />{t('common.edit')}
    </Button>
  )
  if (!code && !editing) {
    return (
      <section className="group/cell relative min-h-8 pr-16" onDoubleClick={() => { if (!locked) onEdit() }}>
        <div className="absolute right-0 top-0 opacity-60 hover:opacity-100 focus-within:opacity-100">{edit}</div>
        {source ? <CellPreview cell={original} source={source} syntax={syntax} />
          : <span className="text-sm text-muted-foreground">{t('notebook.emptyCell')}</span>}
      </section>
    )
  }
  const runNumber = live?.execution_count ?? (code && !changed && !live ? original.execution_count : null)
  const saved = code && !changed ? original.outputs : emptyOutput
  return (
    <section className={`min-w-0 scroll-mt-24 overflow-hidden rounded-lg border bg-code ${editing ? 'border-primary/60 ring-2 ring-primary/10' : 'border-border'}`}>
      <div className="flex flex-wrap items-center gap-1 bg-surface px-3 py-0.5">
        {code ? (
          <ExecutionCount value={runNumber} />
        ) : (
          <span className="mr-auto text-xs font-medium text-muted-foreground">
            {t(original.cell_type === 'markdown' ? 'notebook.markdown' : 'notebook.raw')}
          </span>
        )}
        {editing ? (
          <>
            {original.cell_type === 'markdown' && <MarkdownMode source={sourceMode} toggle={() => setSourceMode(!sourceMode)} />}
            <Button type="button" variant="ghost" size="icon" className="size-7" disabled={locked || index === 0}
              title={t('notebook.moveUp')} aria-label={t('notebook.moveUp')} onClick={() => onMove(index - 1)}><ArrowUp aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" size="icon" className="size-7" disabled={locked || index === count - 1}
              title={t('notebook.moveDown')} aria-label={t('notebook.moveDown')} onClick={() => onMove(index + 1)}><ArrowDown aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" size="icon" className="size-7 text-destructive" disabled={locked}
              title={t('notebook.deleteTitle')} aria-label={t('notebook.deleteCell')} onClick={() => onRemove(cell)}><Trash2 aria-hidden="true" /></Button>
            <Button type="button" variant="secondary" size="sm" className="text-xs" onClick={onDone}>
              <Check aria-hidden="true" />{t('common.done')}
            </Button>
          </>
        ) : edit}
        <LocalCopyButton value={source} />
      </div>
      {editing && original.cell_type === 'markdown' ? (
        <MarkdownInput source={sourceMode} value={source} label={label} locked={locked} index={index}
          onChange={(text) => onChange({ source: text })} onDone={onDone} />
      ) : editing ? (
        <NotebookInput value={source} code={code} label={label} locked={locked} index={index}
          onChange={(text) => onChange({ source: text, live: undefined })} onDone={onDone} />
      ) : (
        <div onDoubleClick={() => { if (!locked) onEdit() }}>
          {source ? <CellPreview cell={original} source={source} syntax={syntax} />
            : <div className="px-4 py-3 text-sm text-muted-foreground">{t('notebook.emptyCell')}</div>}
        </div>
      )}
      {clearsResults(cell) && <p className="border-t border-border bg-background px-4 py-2 text-xs text-muted-foreground">{t(renderExecution ? 'notebook.stale' : 'repoBackend.staleOutput')}</p>}
      {(live?.truncated || live?.unsupported) && <p className="bg-background px-4 py-2 text-xs text-muted-foreground">{t('notebook.partial')}</p>}
      {code && (renderExecution && syntax === 'python' && source.trim()
        ? renderExecution({ source, saved, editable: editing,
            notebook: { live, disabled: locked, onResult: (result) => onChange({ live: result }) } })
        : <NotebookOutput saved result={saved} />)}
    </section>
  )
})
