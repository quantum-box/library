import { useCreateBlockNote } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import { useEffect, useRef, useState } from 'react'
import '@blocknote/core/fonts/inter.css'
import '@blocknote/shadcn/style.css'
import { useTheme } from '../../contexts/ThemeContext'
import { useI18n } from '../../i18n'
import { openExternalUrl } from '../../lib/desktop/openExternalUrl'
import { bodyDictionary } from '../blocknote/dictionary'
import { localMarkdownSchema, markdownWriter, parseLocalMarkdown } from './localMarkdownBlocks'

interface Props {
  value: string
  label: string
  locked: boolean
  onChange: (markdown: string) => void
  onDone: () => void
  page?: boolean
}

// Each mounted cell or file owns an independent BlockNote instance. The
// source is only used to seed it, so updates never replace the selection,
// interrupt IME composition or reset the local undo stack.
export default function LocalMarkdownEditor({ value, label, locked, onChange, onDone, page }: Props) {
  const { locale, t } = useI18n()
  const { resolved } = useTheme()
  const [initial] = useState(() => parseLocalMarkdown(value))
  const editor = useCreateBlockNote({
    schema: localMarkdownSchema,
    dictionary: bodyDictionary(locale, t('editor.blockHint')),
    initialContent: initial.blocks.length ? initial.blocks : undefined,
    domAttributes: { editor: { role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' } },
    links: {
      onClick: (event) => {
        const link = event.target instanceof Element ? event.target.closest('a[href]') : null
        if (link) openExternalUrl(link.getAttribute('href'))
        return true
      },
    },
  })
  const [read] = useState(() => markdownWriter(editor, initial))
  const composing = useRef(false)
  const previous = useRef(value)
  function publish() {
    if (composing.current || locked) return
    const next = read()
    if (next === previous.current) return
    previous.current = next
    onChange(next)
  }
  useEffect(() => {
    editor.focus()
    if (!page) editor.domElement?.closest('section')?.scrollIntoView?.({ block: 'nearest' })
  }, [editor, page])

  return (
    <div className={`record-body-blocknote local-markdown-editor select-text bg-background py-3 ${page ? 'record-body-page min-h-96' : 'min-h-28'}`}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => {
        composing.current = false
        queueMicrotask(publish)
      }}
      onKeyDown={(event) => {
        if (!composing.current && !event.nativeEvent.isComposing && !event.defaultPrevented && event.key === 'Escape') {
          event.preventDefault()
          onDone()
        }
      }}>
      <BlockNoteView editor={editor} theme={resolved} className="photon-blocknote"
        editable={!locked} onChange={publish} data-theming-css-variables-demo />
    </div>
  )
}
