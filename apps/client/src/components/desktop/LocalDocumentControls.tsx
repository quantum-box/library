import { Button } from '@tachyon-sdk/native-ui'
import { Check, CodeXml, PanelsTopLeft, Save } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { useI18n } from '../../i18n'
import { NotebookInput } from './NotebookInput'
import type { DocumentControls } from './useLocalDocument'

const BlockEditor = lazy(() => import('./LocalMarkdownEditor'))

export function SaveDocument({ editor }: { editor: DocumentControls }) {
  const { t } = useI18n()
  const { dirty, locked, saving } = editor
  return (
    <>
      <span role="status" className="mx-1 whitespace-nowrap text-2xs text-muted-foreground">
        {dirty && !saving && t('notebook.unsaved')}
      </span>
      <Button type="button" variant={dirty ? 'primary' : 'secondary'} size="sm" disabled={locked || !dirty}
        aria-keyshortcuts="Meta+S Control+S" onClick={() => void editor.save()}>
        {dirty ? <Save aria-hidden="true" /> : <Check aria-hidden="true" />}
        {t(saving ? 'common.saving' : dirty ? 'common.save' : 'common.saved')}
      </Button>
    </>
  )
}

export function MarkdownMode({ source, toggle }: { source: boolean; toggle: () => void }) {
  const { t } = useI18n()
  const title = t(source ? 'notebook.blocks' : 'notebook.source')
  return (
    <Button type="button" variant="ghost" size="sm" className="text-xs text-muted-foreground"
      title={title} onClick={toggle}>
      {source ? <PanelsTopLeft aria-hidden="true" /> : <CodeXml aria-hidden="true" />}{title}
    </Button>
  )
}

export function MarkdownInput({ source, index, ...props }: {
  source: boolean
  index?: number
  label: string
  value: string
  locked: boolean
  onChange: (value: string) => void
  onDone: () => void
}) {
  const { t } = useI18n()
  if (source) return <NotebookInput {...props} code={false} index={index ?? 0} />
  return (
    <Suspense fallback={<p role="status" className="p-4 text-sm text-muted-foreground">{t('common.loading')}</p>}>
      <BlockEditor {...props} page={index === undefined} />
    </Suspense>
  )
}
