import { useState, useRef, useEffect, useCallback, type FormEvent } from 'react'
import { Button, Dialog, DialogFooter, DialogHeader, DialogTitle, Input, Label } from '@tachyon-sdk/native-ui'
import type { CreateRecordData } from '../contexts/RecordsContext'
import { useI18n, t as translate } from '../i18n'
import { ModalContent } from './ModalContent'

interface CreateRecordModalProps {
  open: boolean
  onClose: () => void
  onCreate: (data: CreateRecordData) => void | Promise<void>
  repositories?: Array<{
    id: string
    label: string
    orgUsername?: string
    repoUsername?: string
    operatorId?: string
  }>
  initialRepositoryId?: string
}

function defaultRepositoryId(
  repositories: NonNullable<CreateRecordModalProps['repositories']>,
  initialRepositoryId: string | undefined,
) {
  if (initialRepositoryId && repositories.some((repository) => repository.id === initialRepositoryId)) {
    return initialRepositoryId
  }
  return repositories.length === 1 ? repositories[0].id : ''
}

export function CreateRecordModal({
  open,
  onClose,
  onCreate,
  repositories = [],
  initialRepositoryId,
}: CreateRecordModalProps) {
  const { t } = useI18n()
  const [title, setTitle] = useState('')
  const [repositoryId, setRepositoryId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const modalSessionRef = useRef(0)
  const nextSubmissionIdRef = useRef(0)
  const activeSubmissionRef = useRef<{ id: number; session: number } | null>(null)
  const repositoryDefault = defaultRepositoryId(repositories, initialRepositoryId)
  const repositoryDefaultRef = useRef(repositoryDefault)
  repositoryDefaultRef.current = repositoryDefault

  useEffect(() => {
    modalSessionRef.current += 1
    activeSubmissionRef.current = null
    if (open) {
      setTitle('')
      setRepositoryId(repositoryDefaultRef.current)
      setBusy(false)
      setError(null)
    }
  }, [open])

  const requestClose = useCallback(() => {
    if (activeSubmissionRef.current) return
    onClose()
  }, [onClose])

  const handleSubmit = useCallback(async (event: FormEvent) => {
    event.preventDefault()
    const repository = repositories.find((candidate) => candidate.id === repositoryId)
    if (!repository || activeSubmissionRef.current) return
    const submission = {
      id: ++nextSubmissionIdRef.current,
      session: modalSessionRef.current,
    }
    activeSubmissionRef.current = submission
    setBusy(true)
    setError(null)
    try {
      await onCreate({
        title: title.trim(),
        project: repository.label,
        orgUsername: repository.orgUsername,
        repoUsername: repository.repoUsername,
        operatorId: repository.operatorId,
      })
      if (activeSubmissionRef.current !== submission || modalSessionRef.current !== submission.session) return
      activeSubmissionRef.current = null
      setBusy(false)
      onClose()
    } catch (err) {
      if (activeSubmissionRef.current !== submission || modalSessionRef.current !== submission.session) return
      setError(err instanceof Error ? err.message : translate('createRecord.failed'))
    } finally {
      if (activeSubmissionRef.current === submission && modalSessionRef.current === submission.session) {
        activeSubmissionRef.current = null
        setBusy(false)
      }
    }
  }, [title, onCreate, onClose, repositories, repositoryId])

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) requestClose() }}>
      <ModalContent data-testid="create-record-modal" closeLabel={t('createRecord.close')} busy={busy}
        initialFocusRef={titleRef} aria-describedby={error ? 'create-record-modal-error' : undefined}>
        <DialogHeader>
          <DialogTitle>{t('data.new')}</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
          <div className="space-y-1.5">
            <Label htmlFor="new-record-title">{t('createRecord.nameLabel')}</Label>
            <Input
              id="new-record-title"
              data-testid="create-record-title"
              ref={titleRef}
              disabled={busy}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                // Enter also confirms an IME conversion; that is not a submit.
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
              }}
              placeholder={t('common.untitled')}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-record-repository">{t('table.column.repository')}</Label>
            {repositories.length > 0 ? (
              <>
                <select
                  id="new-record-repository"
                  data-testid="create-record-repository"
                  value={repositoryId}
                  required
                  disabled={busy}
                  onChange={(event) => setRepositoryId(event.target.value)}
                  className="h-8 w-full cursor-pointer rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                >
                  <option value="">{t('createRecord.chooseRepository')}</option>
                  {repositories.map((repository) => (
                    <option key={repository.id} value={repository.id}>{repository.label}</option>
                  ))}
                </select>
                <p className="text-2xs leading-5 text-muted-foreground">{t('createRecord.repositoryPropertiesHint')}</p>
              </>
            ) : (
              <p role="status" className="rounded-md border border-border bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">
                {t('createRecord.noRepository')}
              </p>
            )}
          </div>

          {error && (
            <p id="create-record-modal-error" role="alert" className="break-words text-xs text-destructive">{error}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={requestClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" data-testid="create-record-submit" disabled={busy || !repositoryId}>
              {busy ? t('common.creating') : t('createRecord.submit')}
            </Button>
          </DialogFooter>
        </form>
      </ModalContent>
    </Dialog>
  )
}
