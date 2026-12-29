import { Button } from '@tachyon-sdk/native-ui'
import { memo, useLayoutEffect, useRef } from 'react'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import { useTheme } from '../../contexts/ThemeContext'
import { useI18n } from '../../i18n'
import { isPython, type NotebookCell, type NotebookContents } from '../../lib/notebook'
import { MarkdownRenderer } from '../chat/MarkdownRenderer'
import { LocalCopyButton } from '../desktop/LocalCopyButton'
import { NotebookOutput } from './NotebookOutput'

export const pageSize = 40
export type NotebookRange = { before: number; after: number }
const grammars = new Set(['python', 'r', 'julia', 'javascript', 'typescript', 'ruby', 'sql', 'scala', 'bash', 'rust', 'java'])

export function ExecutionCount({ value }: { value: number | null }) {
  const { t, formatCount } = useI18n()
  return (
    <span className="mr-auto font-mono text-xs text-muted-foreground" dir="ltr" title={t('notebook.executionCount')}>
      [{value == null ? ' ' : formatCount(value)}]
    </span>
  )
}

// This viewer never registers a kernel document or mounts an editor. It is
// also used when a signed-in desktop user opens a Cloud repository.
export default function NotebookPreview({ notebook, cellId, range, onRangeChange, onReady }: {
  notebook: NotebookContents
  cellId?: string
  range?: NotebookRange
  onRangeChange: (range: NotebookRange) => void
  onReady?: (cell: HTMLElement | null) => void
}) {
  const { t } = useI18n()
  const { before = 0, after = pageSize } = range ?? {}
  const { cells, language } = notebook
  const target = cellId ? cells.findIndex(cell => cell.id === cellId) : -1
  // Jump to the page that contains the target without eagerly rendering
  // every preceding cell in a large notebook.
  const page = Math.max(0, Math.floor(target / pageSize)) * pageSize
  const start = Math.max(0, page - before)
  const end = page + after
  const anchor = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    onReady?.(anchor.current)
  }, [onReady, target])
  const syntax = !language || isPython(language) ? 'python' : language.trim().toLowerCase()

  return (
    <article aria-label={t('notebook.title')} className="min-w-0 select-text space-y-4">
      {!cells.length && <p className="text-sm text-muted-foreground">{t('notebook.empty')}</p>}
      {start > 0 && (
        <Button type="button" variant="secondary" className="w-full" onClick={() => onRangeChange({ before: before + pageSize, after })}>
          {t('common.previous')}
        </Button>
      )}
      {cells.slice(start, end).map((cell, offset) => {
        const index = start + offset
        const destination = index === target ? { ref: anchor, tabIndex: -1 } : {}
        const preview = cell.source ? <CellPreview cell={cell} source={cell.source} syntax={syntax} />
          : <p className="text-sm text-muted-foreground">{t('notebook.emptyCell')}</p>
        if (cell.cell_type !== 'code') return <section key={index} {...destination} className="scroll-mt-4">{preview}</section>
        return (
          <section key={index} {...destination} className="min-w-0 scroll-mt-4 overflow-hidden bg-code">
            <div className="flex items-center gap-2 bg-surface px-3 py-0.5">
              <ExecutionCount value={cell.execution_count} />
              <LocalCopyButton value={cell.source} />
            </div>
            {cell.source ? preview : <div className="px-4 py-3">{preview}</div>}
            <NotebookOutput result={cell.outputs} saved />
          </section>
        )
      })}
      {cells.length > end && (
        <Button type="button" variant="secondary" className="w-full" onClick={() => onRangeChange({ before, after: after + pageSize })}>
          {t('libraryTable.loadMore')}
        </Button>
      )}
    </article>
  )
}

// Markdown examples (including fenced Python) and raw cells are prose.
// Only a real code cell can receive a registered document handle.
export const CellPreview = memo(function CellPreview({ cell, source, syntax }: {
  cell: NotebookCell
  source: string
  syntax: string
}) {
  const { resolved } = useTheme()
  if (cell.cell_type === 'markdown') {
    return <MarkdownRenderer content={source} allowDetails allowImages={cell.attachments ?? false} />
  }
  if (cell.cell_type === 'raw') {
    return <pre className="m-0 whitespace-pre-wrap break-words font-mono text-sm">{source}</pre>
  }
  return grammars.has(syntax) && source.length <= 32 * 1024 ? (
    <SyntaxHighlighter language={syntax} style={resolved === 'dark' ? oneDark : oneLight}
      customStyle={{ background: 'transparent', margin: 0, padding: '12px 16px', fontSize: '13px', direction: 'ltr' }}>
      {source}
    </SyntaxHighlighter>
  ) : (
    <pre dir="ltr" className="m-0 overflow-x-auto px-4 py-3 font-mono text-[13px]">{source}</pre>
  )
})
