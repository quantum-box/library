import { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@tachyon-sdk/native-ui'
import { Check, Copy, Link2, RefreshCw, TriangleAlert } from 'lucide-react'
import {
  createLibraryShareLink,
  fetchLibraryRepositoryProfile,
  fetchLibraryShareLinks,
  fetchOrganizationMembers,
  RecordApiError,
  revokeLibraryShareLink,
  type LibraryShareLink,
} from '../lib/recordsApi'
import { shareableUrl } from '../lib/shareUrl'
import { useI18n } from '../i18n'

/** An address the reader can select, with a button that copies it. */
function LinkField({ url, label, copied, onCopy, testId }: {
  url: string
  label: string
  copied: boolean
  onCopy: () => void
  testId: string
}) {
  const { t } = useI18n()
  return (
    <div className="flex items-center gap-2">
      <input
        readOnly
        value={url}
        aria-label={label}
        data-testid={testId}
        className="min-w-0 flex-1 rounded border border-border bg-muted px-2 py-1 font-mono text-xs"
        onFocus={(event) => event.currentTarget.select()}
      />
      <Button variant="secondary" size="sm" onClick={onCopy}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? t('share.copied') : t('share.copyLink')}
      </Button>
    </div>
  )
}

/**
 * Create, copy and revoke read-only links to one document.
 *
 * Every failure reports through the message catalog rather than the
 * error it caught: `RecordApiError` always carries a hard-coded English
 * sentence ("Library share link creation failed: 403"), so surfacing it
 * would show implementation text to every reader, in every locale.
 *
 * The secret is shown exactly once, in the response that mints it: the
 * API stores only its SHA-256. `justCreated` is what holds that one
 * chance open, and it is cleared as soon as the dialog closes.
 *
 * A public repository has no use for a link, and the API refuses to create
 * one: its own address is offered instead. Links made before it was published
 * stay listed, so they can still be revoked.
 */
export function ShareLinkDialog({
  org,
  repo,
  dataId,
  operatorId,
  onClose,
}: {
  org: string
  repo: string
  dataId: string
  operatorId?: string
  onClose: () => void
}) {
  const { t, tPlural, formatDate } = useI18n()
  const [links, setLinks] = useState<LibraryShareLink[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [justCreated, setJustCreated] = useState<{ id: string; url: string } | null>(null)
  const [copied, setCopied] = useState(false)

  /** Unknown until the repository answers. A failed answer leaves the API to decide. */
  const [isPublic, setIsPublic] = useState<boolean>()
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())

  const target = { org, repo, operatorId }

  useEffect(() => {
    let current = true
    void fetchLibraryRepositoryProfile({ org, repo, operatorId })
      .then((profile) => profile.isPublic, () => false)
      .then((next) => { if (current) setIsPublic(next) })
    // A name only helps to tell links apart; without one the date still does.
    void fetchOrganizationMembers(org, operatorId).then((members) => {
      if (current) setNames(new Map(members.map(({ id, name, email }) => [id, name?.trim() || email || ''])))
    }, () => undefined)
    return () => { current = false }
  }, [operatorId, org, repo])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setLinks(await fetchLibraryShareLinks(dataId, { org, repo, operatorId }))
    } catch {
      setError(t('share.loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [dataId, operatorId, org, repo, t])

  useEffect(() => {
    void load()
  }, [load])

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      // Clipboard access can be refused (an insecure origin, a denied
      // permission). The URL stays selectable in the field either way,
      // so the visitor is not stuck -- only the confirmation is lost.
      setCopied(false)
    }
  }

  const handleCreate = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const created = await createLibraryShareLink(dataId, target)
      setJustCreated({ id: created.id, url: created.url })
      setCopied(false)
      await copy(created.url)
      await load()
    } catch (createError) {
      // The API refuses a link for a public repository, and a generic
      // failure would leave the user clicking a button that can never
      // work. Everything else stays generic on purpose; see above.
      setError(
        createError instanceof RecordApiError && createError.status === 400
          ? t('share.publicRepository')
          : t('share.createFailed')
      )
    } finally {
      setBusy(false)
    }
  }

  const handleRevoke = async (id: string) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await revokeLibraryShareLink(id, target)
      if (justCreated?.id === id) setJustCreated(null)
      await load()
    } catch {
      setError(t('share.revokeFailed'))
    } finally {
      setBusy(false)
    }
  }

  const publicUrl = shareableUrl(new URL(
    `/public/${[org, repo, dataId].map(encodeURIComponent).join('/')}`, window.location.href,
  ).href)
  const newest = [...links].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  const active = newest.filter((link) => link.active)
  const revoked = newest.filter((link) => !link.active)

  const renderLink = (link: LibraryShareLink) => {
    const date = formatDate(link.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) ?? link.createdAt
    const name = link.createdBy && names.get(link.createdBy)
    const created = name ? t('share.createdBy', { date, name }) : t('share.created', { date })
    const labelId = `share-link-${link.id}`
    return (
      <li key={link.id} className="flex items-center gap-2 rounded px-1 py-1.5 text-sm">
        <Link2
          className={`size-3.5 shrink-0 ${link.active ? 'text-primary' : 'text-subtle-foreground'}`}
          aria-hidden="true"
        />
        <div id={labelId} className="min-w-0 flex-1">
          {link.name && <p className="truncate">{link.name}</p>}
          <p className={link.name ? 'truncate text-xs text-muted-foreground' : 'truncate'} title={created}>{created}</p>
        </div>
        {link.active ? (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 text-muted-foreground hover:text-destructive"
            aria-describedby={labelId}
            disabled={busy}
            onClick={() => void handleRevoke(link.id)}
          >
            {t('share.revoke')}
          </Button>
        ) : null}
      </li>
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="share-link-dialog">
        <DialogHeader>
          <DialogTitle>{t(isPublic ? 'share.publicTitle' : 'share.title')}</DialogTitle>
          <DialogDescription>{t(isPublic ? 'share.publicDescription' : 'share.description')}</DialogDescription>
        </DialogHeader>

        {isPublic ? (
          <LinkField url={publicUrl} label={t('share.publicTitle')} testId="share-public-url"
            copied={copied} onCopy={() => void copy(publicUrl)} />
        ) : justCreated ? (
          <div className="rounded-md border border-border p-3">
            <p className="mb-2 text-xs text-muted-foreground">{t('share.shownOnce')}</p>
            <LinkField url={justCreated.url} label={t('share.title')} testId="share-link-url"
              copied={copied} onCopy={() => void copy(justCreated.url)} />
          </div>
        ) : null}

        {error ? (
          <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {error}
          </p>
        ) : null}

        <div className="max-h-56 overflow-y-auto">
          {loading ? (
            <p className="py-3 text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : (
            <div data-testid="share-link-list">
              {active.length > 0 ? <ul className="space-y-1">{active.map(renderLink)}</ul>
                : !isPublic && <p className="py-3 text-sm text-muted-foreground">{t('share.noLinks')}</p>}
              {revoked.length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer rounded px-1 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                    {tPlural('share.revokedCount', revoked.length)}
                  </summary>
                  <ul className="space-y-1">{revoked.map(renderLink)}</ul>
                </details>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.close')}
          </Button>
          {!isPublic && (
            <Button onClick={() => void handleCreate()} disabled={busy || isPublic === undefined}>
              {busy ? <RefreshCw className="animate-spin" aria-hidden="true" /> : <Link2 aria-hidden="true" />}
              {t('share.createLink')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
