import { Button } from '@tachyon-sdk/native-ui'
import { Check, File, FileText, Pencil } from 'lucide-react'
import { memo, useState } from 'react'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import { useTheme } from '../../contexts/ThemeContext'
import { useI18n } from '../../i18n'
import type { LocalPreview, OpenNote } from '../../lib/desktop/localWorkspace'
import { MarkdownRenderer } from '../chat/MarkdownRenderer'
import { MarkdownInput, MarkdownMode, SaveDocument } from './LocalDocumentControls'
import { NotebookView } from './NotebookView'
import type { MarkdownEditor, NotebookEditor } from './useLocalDocument'

const languages: Record<string, string> = {
  py: 'python', js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', rs: 'rust',
  css: 'css', html: 'markup', json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml',
  sh: 'bash', sql: 'sql', rb: 'ruby', java: 'java', go: 'go', c: 'c', cpp: 'cpp',
}

export default function LocalFilePreview({ preview, note, editor }: {
  preview: LocalPreview | null
  note: OpenNote | null
  editor?: NotebookEditor | MarkdownEditor
}) {
  return (
    <>
      {preview && <TextPreview key={preview.path} file={preview} />}
      {/* A side trip into a source file keeps the current note and its outputs mounted. */}
      {note && editor && (
        <div key={note.handle} hidden={!!preview} className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-4xl px-6 py-5">
            {'markdown' in editor
              ? <MarkdownView owner={note} editor={editor} />
              : 'notebook' in note && <NotebookView notebook={note.notebook} owner={note} editor={editor} />}
          </div>
        </div>
      )}
    </>
  )
}

// Keep completed Python outputs mounted while the same Markdown file is
// being edited. Only parse a new preview when the user clicks Done.
const MarkdownPreview = memo(function MarkdownPreview({ markdown, owner }: { markdown: string; owner: object }) {
  return <MarkdownRenderer content={markdown} allowDetails allowImages={false} jupyterDocument={owner} />
})

function MarkdownView({ owner, editor }: { owner: OpenNote; editor: MarkdownEditor }) {
  const { t } = useI18n()
  const [editing, setEditing] = useState<{ source: boolean; preview: string } | undefined>(
    () => owner.created ? { source: false, preview: editor.markdown } : undefined,
  )
  const start = () => setEditing({ source: false, preview: editor.markdown })
  const label = t('notebook.editMarkdown')
  return (
    <article aria-label={t('notebook.markdown')} className="min-w-0 select-text space-y-5 pb-8">
      <div className="sticky top-0 z-10 -mx-1 -mt-3 flex flex-wrap items-center gap-1 border-b border-border bg-background px-1 py-2">
        <span className="mr-auto flex items-center gap-2 text-xs font-medium text-foreground">
          <FileText className="size-4 text-primary" aria-hidden="true" />{t('notebook.markdown')}
        </span>
        {editing && <MarkdownMode source={editing.source} toggle={() => setEditing({ ...editing, source: !editing.source })} />}
        <Button type="button" variant="ghost" size="sm" disabled={editor.locked}
          onClick={editing ? () => setEditing(undefined) : start}>
          {editing ? <Check aria-hidden="true" /> : <Pencil aria-hidden="true" />}
          {editing ? t('common.done') : label}
        </Button>
        <span className="mx-1 h-4 border-l border-border" />
        <SaveDocument editor={editor} />
      </div>
      {editing && (
        <MarkdownInput source={editing.source} label={label} value={editor.markdown} locked={editor.locked}
          onChange={editor.change} onDone={() => setEditing(undefined)} />
      )}
      <div hidden={!!editing} onDoubleClick={(event) => {
        if (!editor.locked && event.target instanceof Element && !event.target.closest('a, button, input, pre')) start()
      }}>
        <MarkdownPreview markdown={editing?.preview ?? editor.markdown} owner={owner} />
      </div>
    </article>
  )
}

// Only display inert text. Browsing source must never mount a runnable cell,
// resolve a local file URL or evaluate markup, even when Jupyter is enabled.
function TextPreview({ file }: { file: LocalPreview }) {
  const { resolved } = useTheme()
  const { t } = useI18n()
  if (!file.text) {
    return (
      <div className="m-auto grid justify-items-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <File className="size-7" aria-hidden="true" />
        <p>{t(file.text === null ? 'files.previewUnavailable' : 'local.emptyFile')}</p>
      </div>
    )
  }
  const extension = file.path.split('.').pop()?.toLowerCase() ?? ''
  const language = Object.hasOwn(languages, extension) ? languages[extension] : undefined
  return (
    <>
      {file.truncated && <p role="status" className="border-b border-border bg-surface px-5 py-2 text-xs text-muted-foreground">{t('local.truncated')}</p>}
      <div dir="ltr" className="min-h-0 flex-1 select-text overflow-auto bg-code text-[13px] leading-6">
        {language && file.text.length <= 32 * 1024 ? (
          <SyntaxHighlighter language={language} style={resolved === 'dark' ? oneDark : oneLight}
            showLineNumbers customStyle={{ background: 'transparent', margin: 0, padding: '16px 20px', fontSize: 'inherit' }}>
            {file.text}
          </SyntaxHighlighter>
        ) : <pre className="m-0 w-max min-w-full px-5 py-4 font-mono">{file.text}</pre>}
      </div>
    </>
  )
}
