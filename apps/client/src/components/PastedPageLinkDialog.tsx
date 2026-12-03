import { useEffect, useState } from 'react'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@tachyon-sdk/native-ui'
import { useI18n } from '../i18n'

interface PageReference {
  id: string
  name: string
}

interface PastedPageLinkDialogProps {
  dataId: string
  parentId: string
  resolvePage: (dataId: string) => Promise<PageReference | undefined>
  onMention: (page: PageReference) => void
  onChild: (page: PageReference) => Promise<string | undefined>
  onPasteUrl: () => void
  onClose: () => void
  restoreFocus: () => void
}

export function PastedPageLinkDialog({
  dataId, parentId, resolvePage, onMention, onChild, onPasteUrl, onClose, restoreFocus,
}: PastedPageLinkDialogProps) {
  const { t } = useI18n()
  const [page, setPage] = useState<PageReference | null>()
  const [moving, setMoving] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    let active = true
    void resolvePage(dataId).then(
      (result) => { if (active) setPage(result ?? null) },
      () => { if (active) setPage(null) },
    )
    return () => { active = false }
  }, [dataId, resolvePage])

  const addChild = async (child: PageReference) => {
    setMoving(true)
    setError(undefined)
    const error = await onChild(child)
    if (error) {
      setError(error)
      setMoving(false)
    } else {
      onClose()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !moving) onClose() }}>
      <DialogContent
        aria-busy={moving}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          restoreFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('editor.pastePageTitle')}</DialogTitle>
          <DialogDescription>{t('editor.pastePageDescription')}</DialogDescription>
        </DialogHeader>
        {page && <p className="break-words text-sm font-medium">{page.name || t('common.untitled')}</p>}
        {(moving || page === undefined) && <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {page === null && <p role="alert" className="text-sm text-destructive">{t('errors.dataNotFound')}</p>}
        <DialogFooter>
          <Button variant="ghost" disabled={moving} onClick={onPasteUrl}>{t('editor.pastePageUrl')}</Button>
          {page && page.id !== parentId && (
            <Button variant="secondary" disabled={moving} onClick={() => void addChild(page)}>
              {t('editor.pastePageChild')}
            </Button>
          )}
          <Button disabled={!page || moving} onClick={() => { if (page) onMention(page) }}>
            {t('editor.pastePageMention')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
