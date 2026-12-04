import { Badge, Button } from '@tachyon-sdk/native-ui'
import { ArrowLeft, Check, ChevronRight, FileText, RefreshCw, TriangleAlert, type LucideIcon } from 'lucide-react'
import { useId, useRef, type ComponentProps, type ReactNode, type Ref } from 'react'
import { useI18n } from '../i18n'
import { PageTitle } from './PageTitle'
import { RecordBodyEditor, type RecordBodyEditorProps } from './RecordBodyEditor'

type EditorBody =
  | { editor: Omit<RecordBodyEditorProps, 'surface'>; editorKey: string; content?: never }
  | { editor?: never; content: ReactNode }

export interface DataEditorDocument {
  title: Omit<ComponentProps<typeof PageTitle>, 'onContinue'>
  properties?: ReactNode
  body: EditorBody
  beforeTitle?: ReactNode
  beforeBody?: ReactNode
  bodyInert?: boolean
  onBodyClickCapture?: ComponentProps<'section'>['onClickCapture']
  artifact?: boolean
}

interface DataEditorPageProps {
  document: DataEditorDocument | null
  header: ReactNode
  sidebar?: ReactNode
  notice?: ReactNode
  empty?: ReactNode
  dialogs?: ReactNode
}

/** Render a document page from either a database record or a Git file. */
export function DataEditorPage({ document, header, sidebar, notice, empty, dialogs }: DataEditorPageProps) {
  const { t } = useI18n()
  const propertiesId = useId()
  const bodyId = useId()
  const bodyRef = useRef<HTMLElement>(null)

  function renderDocument(page: DataEditorDocument) {
    const titleAndProperties = (
      <>
        <PageTitle
          {...page.title}
          onContinue={() => bodyRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus()}
        />
        {page.properties != null && (
          <section className="mt-8" aria-labelledby={propertiesId}>
            <h2 id={propertiesId} className="sr-only">{t('viewSettings.properties')}</h2>
            <div className="space-y-0.5">{page.properties}</div>
          </section>
        )}
      </>
    )
    const content = page.body.editor ? (
      <RecordBodyEditor
        key={page.body.editorKey}
        {...page.body.editor}
        surface={page.artifact ? 'fill' : 'page'}
      />
    ) : page.body.content
    const body = (
      <section
        ref={bodyRef}
        className={page.artifact ? 'flex min-h-0 flex-1 flex-col' : 'mt-6'}
        aria-labelledby={bodyId}
        onClickCapture={page.onBodyClickCapture}
      >
        <h2 id={bodyId} className="sr-only">{t('detail.body')}</h2>
        {page.beforeBody}
        {page.bodyInert !== undefined ? <div inert={page.bodyInert}>{content}</div> : content}
      </section>
    )

    if (page.artifact) {
      return (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="data-editor-artifact">
          <details className="group shrink-0 border-b border-border">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-sm hover:bg-muted/40 md:px-4">
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" />
              <FileText className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span className="truncate font-medium">{page.title.value || t('common.untitled')}</span>
            </summary>
            <div className="max-h-[45vh] overflow-y-auto px-3 pb-4 md:px-4">
              <div className="mx-auto w-full max-w-3xl">{titleAndProperties}</div>
            </div>
          </details>
          {body}
        </div>
      )
    }

    return (
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <article className="min-w-0">
          <div className="mx-auto w-full max-w-3xl px-5 pb-24 pt-8 sm:px-8 md:pt-12">
            <div className="mb-5 flex size-9 items-center justify-center rounded-md bg-selected text-primary">
              <FileText className="size-5" aria-hidden="true" />
            </div>
            {page.beforeTitle}
            {titleAndProperties}
            {body}
          </div>
        </article>
      </div>
    )
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="data-editor-page">
      {header}
      {notice}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        {sidebar}
        {document ? renderDocument(document) : empty}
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

export function EditorPageProperty({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="-mx-2 grid min-h-9 grid-cols-[112px_minmax(0,1fr)] items-start gap-3 rounded px-2 py-1.5 hover:bg-muted/40 sm:grid-cols-[132px_minmax(0,1fr)]">
      <span className="truncate pt-0.5 text-sm text-muted-foreground" title={label}>{label}</span>
      {children}
    </div>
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
