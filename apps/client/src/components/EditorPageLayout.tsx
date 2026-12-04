import { Badge, Button } from '@tachyon-sdk/native-ui'
import { ArrowLeft, Check, FileText, RefreshCw, TriangleAlert, type LucideIcon } from 'lucide-react'
import { useId, type ComponentProps, type ReactNode, type Ref } from 'react'
import { useI18n } from '../i18n'

export function EditorPageLayout({ header, notice, sidebar, children, dialogs, testId }: {
  header: ReactNode
  notice?: ReactNode
  sidebar?: ReactNode
  children: ReactNode
  dialogs?: ReactNode
  testId?: string
}) {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid={testId}>
      {header}
      {notice}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        {sidebar}
        {children}
      </div>
      {dialogs}
    </main>
  )
}

export function EditorPageHeader({ organization, repository, location, locationRef, icon: Icon, badge, back, children }: {
  organization: ReactNode
  repository: ReactNode
  location?: ReactNode
  locationRef?: Ref<HTMLDivElement>
  icon: LucideIcon
  badge?: string
  back?: { label: string; onClick: () => void; disabled?: boolean; testId?: string }
  children?: ReactNode
}) {
  return (
    <header className="flex h-12 min-w-0 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4">
      {back && <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0"
        data-testid={back.testId} disabled={back.disabled} onClick={back.onClick} aria-label={back.label}>
        <ArrowLeft className="size-4" aria-hidden="true" />
      </Button>}
      <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <div ref={locationRef} className="min-w-0 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
        <div className="flex w-max items-center gap-1 whitespace-nowrap py-1 text-sm">
          <span className="max-w-28 truncate text-muted-foreground [&_a]:no-underline [&_a:hover]:text-foreground">{organization}</span>
          <span className="text-subtle-foreground" aria-hidden="true">/</span>
          <span className="max-w-36 truncate text-muted-foreground [&_a]:no-underline [&_a:hover]:text-foreground">{repository}</span>
          {location != null && <>
            <span className="text-subtle-foreground" aria-hidden="true">/</span>
            {location}
          </>}
        </div>
      </div>
      {badge && <Badge variant="outline" className="hidden shrink-0 sm:inline-flex">{badge}</Badge>}
      {children && <div className="ml-auto flex shrink-0 items-center gap-1.5">{children}</div>}
    </header>
  )
}

export function EditorPageLocation({ title }: { title: string }) {
  return <span className="max-w-[30vw] truncate px-1.5 py-1 text-xs font-medium sm:max-w-56" title={title}>{title}</span>
}

export function EditorPageArticle({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <article className="min-w-0">
        <div className="mx-auto w-full max-w-3xl px-5 pb-24 pt-8 sm:px-8 md:pt-12">
          <div className="mb-5 flex size-9 items-center justify-center rounded-md bg-selected text-primary">
            <FileText className="size-5" aria-hidden="true" />
          </div>
          {children}
        </div>
      </article>
    </div>
  )
}

export function EditorPageDetails({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const headingId = useId()
  return (
    <section className="mt-8" aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">{t('viewSettings.properties')}</h2>
      <div className="space-y-0.5">{children}</div>
    </section>
  )
}

export function EditorPageProperty({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="-mx-2 grid min-h-9 grid-cols-[112px_minmax(0,1fr)] items-start gap-3 rounded px-2 py-1.5 hover:bg-muted/40 sm:grid-cols-[132px_minmax(0,1fr)]">
      <span className="truncate pt-0.5 text-sm text-muted-foreground" title={label}>{label}</span>
      {children}
    </div>
  )
}

export function EditorPageBody({ fill, children, ...section }: Pick<ComponentProps<'section'>, 'children' | 'ref' | 'onClickCapture'> & { fill?: boolean }) {
  const { t } = useI18n()
  const headingId = useId()
  return (
    <section {...section} className={fill ? 'flex min-h-0 flex-1 flex-col' : 'mt-6'} aria-labelledby={headingId}>
      <h2 id={headingId} className="sr-only">{t('detail.body')}</h2>
      {children}
    </section>
  )
}

export function EditorSaveStatus({ state, savedLabel, error }: {
  state: 'saving' | 'saved' | 'failed' | 'idle'
  savedLabel?: string
  error?: string | null
}) {
  const { t } = useI18n()
  if (state === 'idle') return null

  return (
    <span role="status" className={`flex shrink-0 items-center gap-1 text-xs ${state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`} title={error ?? undefined}>
      {state === 'saving' && <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />}
      {state === 'saved' && <Check className="size-3.5 text-status-done" aria-hidden="true" />}
      {state === 'failed' && <TriangleAlert className="size-3.5" aria-hidden="true" />}
      <span className="sr-only sm:not-sr-only">
        {state === 'saving' ? t('workflow.saving') : state === 'failed' ? t('dataEditor.saveFailedShort') : (savedLabel ?? t('common.saved'))}
      </span>
    </span>
  )
}
