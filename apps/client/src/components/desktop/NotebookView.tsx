import { Button } from '@tachyon-sdk/native-ui'
import { FlaskConical } from 'lucide-react'
import { useCallback } from 'react'
import { useI18n } from '../../i18n'
import { openPreviewFeatures, useJupyterPreview } from '../../lib/desktop/jupyter'
import type { OpenNote } from '../../lib/desktop/localWorkspace'
import type { NotebookContents } from '../../lib/notebook'
import { NotebookCells, type RenderExecution } from '../notebook/NotebookCells'
import { JupyterCell } from './JupyterCell'
import { SaveDocument } from './LocalDocumentControls'
import type { NotebookEditor } from './useLocalDocument'

export function NotebookView({ notebook, owner, editor }: {
  notebook: NotebookContents
  owner: OpenNote
  editor: NotebookEditor
}) {
  const renderExecution = useCallback<RenderExecution>((props) => <JupyterCell owner={owner} {...props} />, [owner])
  return (
    <NotebookCells notebook={notebook} editor={editor} startEditing={owner.created} actions={<SaveDocument editor={editor} />}
      settings={<ExecutionSettings />} renderExecution={renderExecution} />
  )
}

function ExecutionSettings() {
  const { t } = useI18n()
  const { enabled } = useJupyterPreview()
  if (enabled) return null
  return (
    <Button type="button" variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={openPreviewFeatures}>
      <FlaskConical aria-hidden="true" />{t('notebook.enable')}
    </Button>
  )
}
