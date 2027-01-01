import { useRef } from 'react'
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { useI18n } from '../i18n'
import { ModalContent } from './ModalContent'

interface LibraryDeleteDataDialogProps {
  open: boolean
  dataName: string
  busy?: boolean
  error?: string | null
  onCancel: () => void
  onConfirm: () => void
}

export function LibraryDeleteDataDialog({
  open,
  dataName,
  busy = false,
  error,
  onCancel,
  onConfirm,
}: LibraryDeleteDataDialogProps) {
  const { t } = useI18n()
  const cancelButtonRef = useRef<HTMLButtonElement>(null)

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel() }}>
      <ModalContent className="max-w-md" data-testid="library-delete-dialog" busy={busy} initialFocusRef={cancelButtonRef}>
        <DialogHeader>
          <DialogTitle>{t('deleteData.title')}</DialogTitle>
          <DialogDescription>
            <span className="font-medium text-foreground">{dataName}</span>{' '}
            {t('deleteData.description')}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-xs text-destructive" data-testid="library-delete-dialog-error">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button ref={cancelButtonRef} variant="secondary" disabled={busy} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" data-testid="library-delete-dialog-confirm" disabled={busy} onClick={onConfirm}>
            {busy ? t('common.deleting') : t('common.delete')}
          </Button>
        </DialogFooter>
      </ModalContent>
    </Dialog>
  )
}
