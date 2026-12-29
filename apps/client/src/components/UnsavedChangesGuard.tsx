import { useBlocker } from '@tanstack/react-router'
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@tachyon-sdk/native-ui'
import { useI18n } from '../i18n'

/** Asks before leaving the page. Render it only while there is something to lose. */
export function UnsavedChangesGuard({ blockSamePath = false }: { blockSamePath?: boolean }) {
  const { t } = useI18n()
  const blocker = useBlocker({
    // Search parameters change the view around a record, not the record.
    shouldBlockFn: ({ current, next }) => blockSamePath || current.pathname !== next.pathname,
    withResolver: true,
    enableBeforeUnload: true,
  })
  if (blocker.status !== 'blocked') return null

  return (
    <Dialog open onOpenChange={(open) => { if (!open) blocker.reset() }}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('branch.discard')}</DialogTitle>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={blocker.reset}>{t('common.cancel')}</Button>
          <Button type="button" variant="destructive" onClick={blocker.proceed}>{t('viewTabs.discard')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
