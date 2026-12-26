import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@tachyon-sdk/native-ui'
import { AlertTriangle, ChevronRight, Pencil, Plus } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { WorkspaceDatabase, WorkspaceOrganization } from '../contexts/DatabasesContext'
import { useI18n, type MessageKey } from '../i18n'
import { RecordApiError } from '../lib/recordsApi'
import { propertyTypeLabel } from '../lib/repositoryPropertyTypes'
import { isLibraryIdentifier } from '../lib/repositorySlug'
import {
  bodyPreview,
  draftRepoTemplate,
  publishRepoTemplate,
  repoTemplateCategories,
  repoTemplateCategoryKey,
  repoTemplateErrorMessage,
  templateFormula,
  templateOptions,
  updateRepoTemplate,
  withTemplateOptions,
  type RepoTemplate,
  type RepoTemplateCard,
  type RepoTemplateManifest,
  type RepoTemplateProperty,
  type RepoTemplateRepo,
  type RepoTemplateWarning,
} from '../lib/repoTemplatesApi'
import { isImeKey } from '../lib/ui/imeKey'
import { organizationSlug } from '../lib/ui/organizationLocation'

const MAX_REPOSITORIES = 10
const FORM_ID = 'publish-template-form'
/** How long a new step ignores its main button, so a double-click on Next cannot publish. */
const STEP_SETTLE_MS = 600

const warningKeys: Record<string, MessageKey> = {
  relation_outside_selection: 'repoTemplates.warning.relation',
  property_dropped: 'repoTemplates.warning.property',
  property_changed: 'repoTemplates.warning.propertyChanged',
  view_changed: 'repoTemplates.warning.view',
  view_dropped: 'repoTemplates.warning.viewDropped',
  rich_text_changed: 'repoTemplates.warning.richText',
  rich_text_dropped: 'repoTemplates.warning.richTextDropped',
}

const textareaClass = 'min-h-24 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50'

/** `id` and `content` are the columns every repository has; their keys are fixed. */
function isBuiltInColumn(property: RepoTemplateProperty) {
  return (property.type === 'ID' && property.name === 'id') ||
    (property.type === 'RICH_TEXT' && property.name === 'content')
}

interface Review {
  manifest: RepoTemplateManifest
  /** `<repo id>:view:<index>` and `<repo id>:body:<index>` of what goes public. */
  included: Set<string>
  /** The repositories it was drafted from, or null for the published contents. */
  source: string[] | null
  edited: boolean
}

function reviewOf(manifest: RepoTemplateManifest, source: string[] | null): Review {
  // Bodies that are already public were read once; drafted ones were not.
  const includeBodies = source === null
  return {
    manifest,
    source,
    edited: false,
    included: new Set(manifest.repos.flatMap((repo) => [
      ...(repo.views ?? []).map((_, index) => `${repo.id}:view:${index}`),
      ...(includeBodies ? repo.richTextTemplates ?? [] : []).map((_, index) => `${repo.id}:body:${index}`),
    ])),
  }
}

function reviewedManifest({ manifest, included }: Review): RepoTemplateManifest {
  return {
    ...manifest,
    repos: manifest.repos.map((repo) => ({
      ...repo,
      name: repo.name.trim(),
      description: repo.description?.trim() || null,
      views: (repo.views ?? []).filter((_, index) => included.has(`${repo.id}:view:${index}`)),
      richTextTemplates: (repo.richTextTemplates ?? [])
        .filter((_, index) => included.has(`${repo.id}:body:${index}`)),
    })),
  }
}

function propertyIsComplete(property: RepoTemplateProperty): boolean {
  return Boolean(property.displayName.trim() && property.name.trim()) &&
    templateOptions(property).every((option) => option.name.trim() && isLibraryIdentifier(option.key))
}

function reviewIsComplete(manifest: RepoTemplateManifest): boolean {
  return manifest.repos.every((repo) =>
    repo.name.trim() && isLibraryIdentifier(repo.slug) &&
    repo.properties.every(propertyIsComplete) &&
    (repo.views ?? []).every((view) => view.name.trim()) &&
    (repo.richTextTemplates ?? []).every((template) => template.name.trim()),
  )
}

/** A name and, next to it, its API key. */
function NameFields({ label, name, onName, keyLabel, keyValue, onKey, keyIsIdentifier }: {
  label: string
  name: string
  onName: (value: string) => void
  keyLabel: string
  keyValue: string
  /** Absent when the key is fixed. */
  onKey?: (value: string) => void
  keyIsIdentifier?: boolean
}) {
  const keyInvalid = Boolean(onKey) && (keyIsIdentifier ? !isLibraryIdentifier(keyValue) : !keyValue.trim())
  return (
    <div className="grid grid-cols-2 items-center gap-2">
      <Input
        aria-label={label}
        value={name}
        onChange={(event) => onName(event.target.value)}
        aria-invalid={!name.trim() || undefined}
      />
      <Input
        className="font-mono"
        aria-label={keyLabel}
        value={keyValue}
        onChange={(event) => onKey?.(event.target.value)}
        readOnly={!onKey}
        aria-invalid={keyInvalid || undefined}
        autoCapitalize="none"
        spellCheck={false}
      />
    </div>
  )
}

/** An API key goes public too, so it is shown unless it only repeats the name. */
function keyBesideName(name: string, key: string): string | null {
  const plain = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, '_')
  return plain(name) === plain(key) ? null : key
}

/**
 * A column with its options. Closed, it still reads out everything that goes
 * public; opened, the same names can be changed.
 */
function ColumnReview({ property, original, formula, onChange }: {
  property: RepoTemplateProperty
  /** The column as it was when the review opened; its names label the fields. */
  original: RepoTemplateProperty
  formula: string | null
  onChange: (property: RepoTemplateProperty) => void
}) {
  const { t } = useI18n()
  const fieldsId = useId()
  const complete = propertyIsComplete(property)
  const [opened, setOpened] = useState(!complete)
  // A field that blocks Next is never hidden.
  const open = opened || !complete
  const field = (key: MessageKey, name: string) => t('repoTemplates.fieldFor', { field: t(key), name })
  const originalOptions = templateOptions(original)
  const options = templateOptions(property)
  const key = keyBesideName(property.displayName, property.name)

  return (
    <div>
      <button
        type="button"
        className="flex w-full items-start gap-2 rounded-md px-2 py-2 text-left outline-none enabled:hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 disabled:cursor-default"
        aria-expanded={open}
        aria-controls={open ? fieldsId : undefined}
        disabled={!complete}
        onClick={() => setOpened(!open)}
      >
        <ChevronRight
          className={`mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="min-w-0 break-words font-medium">{property.displayName}</span>{' '}
            {key ? <><span className="min-w-0 break-all font-mono text-xs text-muted-foreground">{key}</span>{' '}</> : null}
            <span className="text-2xs text-muted-foreground">{propertyTypeLabel(property.type)}</span>
          </span>{' '}
          {formula ? <span className="mt-1 block break-words font-mono text-xs text-muted-foreground">{formula}</span> : null}
          {!open && options.length > 0 ? (
            <span className="mt-1 flex flex-wrap gap-1">
              {options.map((option) => {
                const optionKey = keyBesideName(option.name, option.key)
                return (
                  <span key={option.id} className="max-w-full break-words rounded bg-muted px-1.5 py-0.5 text-2xs">
                    {option.name}
                    {optionKey ? <span className="break-all font-mono text-muted-foreground"> {optionKey}</span> : null}{' '}
                  </span>
                )
              })}
            </span>
          ) : null}
        </span>
        {open ? null : <Pencil className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
      </button>
      {open ? (
        <div id={fieldsId} className="space-y-1.5 pb-3 pl-8 pr-2 pt-1">
          <NameFields
            label={field('repoTemplates.columnName', original.displayName)}
            name={property.displayName}
            onName={(displayName) => onChange({ ...property, displayName })}
            keyLabel={field('repoTemplates.columnKey', original.displayName)}
            keyValue={property.name}
            onKey={isBuiltInColumn(original) ? undefined : (name) => onChange({ ...property, name })}
          />
          {options.length > 0 ? (
            <div className="space-y-1.5 border-l-2 border-border pl-3">
              {options.map((option, position) => {
                const change = (next: Partial<typeof option>) => onChange(withTemplateOptions(
                  property,
                  options.map((current) => current.id === option.id ? { ...current, ...next } : current),
                ))
                return (
                  <NameFields
                    key={option.id}
                    label={field('repoTemplates.optionName', originalOptions[position].name)}
                    name={option.name}
                    onName={(name) => change({ name })}
                    keyLabel={field('repoTemplates.optionKey', originalOptions[position].name)}
                    keyValue={option.key}
                    onKey={(value) => change({ key: value.trim() })}
                    keyIsIdentifier
                  />
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function RepositoryReview({ repo, included, onChange, onToggle }: {
  repo: RepoTemplateRepo
  included: Set<string>
  onChange: (repo: RepoTemplateRepo) => void
  onToggle: (key: string, include: boolean) => void
}) {
  const { t } = useI18n()
  // Fields are labelled with the name they had when the review opened, so a
  // screen reader's label does not change with every keystroke.
  const [original] = useState(repo)
  const field = (key: MessageKey, name: string) => t('repoTemplates.fieldFor', { field: t(key), name })

  return (
    <fieldset className="space-y-3 rounded-lg border border-border px-3 pb-3 pt-2">
      <legend className="mb-0 px-1 text-sm font-semibold">{original.name}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        <Input
          aria-label={field('createRepo.nameLabel', original.name)}
          value={repo.name}
          onChange={(event) => onChange({ ...repo, name: event.target.value })}
          aria-invalid={!repo.name.trim() || undefined}
        />
        <Input
          className="font-mono"
          aria-label={field('createRepo.slugLabel', original.name)}
          value={repo.slug}
          onChange={(event) => onChange({ ...repo, slug: event.target.value.trim() })}
          aria-invalid={!isLibraryIdentifier(repo.slug) || undefined}
          autoCapitalize="none"
          spellCheck={false}
        />
        <Input
          className="sm:col-span-2"
          aria-label={field('createRepo.descriptionLabel', original.name)}
          placeholder={t('createRepo.descriptionPlaceholder')}
          value={repo.description ?? ''}
          onChange={(event) => onChange({ ...repo, description: event.target.value })}
        />
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">{t('repoTemplates.columnsAndKeys')}</h4>
        <div className="divide-y divide-border rounded-md border border-border">
          {repo.properties.map((property, index) => (
            <ColumnReview
              key={property.id}
              property={property}
              original={original.properties[index]}
              formula={templateFormula(property, repo.properties)}
              onChange={(changed) => onChange({
                ...repo,
                properties: repo.properties.map((current, position) => position === index ? changed : current),
              })}
            />
          ))}
        </div>
      </div>

      {repo.views?.length ? (
        <div className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">{t('repoTemplates.views')}</h4>
          {repo.views.map((view, index) => {
            const key = `${repo.id}:view:${index}`
            const name = original.views?.[index]?.name ?? view.name
            return (
              <div key={key} className="flex items-center gap-2">
                <Checkbox
                  checked={included.has(key)}
                  onCheckedChange={(checked) => onToggle(key, checked === true)}
                  aria-label={t('repoTemplates.include', { name })}
                />
                <Input
                  className="min-w-0 flex-1"
                  aria-label={field('repoTemplates.viewName', name)}
                  value={view.name}
                  onChange={(event) => onChange({
                    ...repo,
                    views: repo.views?.map((current, position) =>
                      position === index ? { ...current, name: event.target.value } : current),
                  })}
                  aria-invalid={(included.has(key) && !view.name.trim()) || undefined}
                />
                <span className="w-20 shrink-0 text-2xs text-muted-foreground">{t(`viewTabs.${view.type}`)}</span>
              </div>
            )
          })}
        </div>
      ) : null}

      {repo.richTextTemplates?.length ? (
        <div className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">{t('repoTemplates.bodies')}</h4>
          <p className="text-xs leading-5 text-muted-foreground">{t('repoTemplates.bodiesHint')}</p>
          {repo.richTextTemplates.map((template, index) => {
            const key = `${repo.id}:body:${index}`
            const name = original.richTextTemplates?.[index]?.name ?? template.name
            return (
              <div key={key} className="flex items-start gap-2">
                <Checkbox
                  className="mt-2"
                  checked={included.has(key)}
                  onCheckedChange={(checked) => onToggle(key, checked === true)}
                  aria-label={t('repoTemplates.include', { name })}
                />
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={field('repoTemplates.bodyName', name)}
                    value={template.name}
                    onChange={(event) => onChange({
                      ...repo,
                      richTextTemplates: repo.richTextTemplates?.map((current, position) =>
                        position === index ? { ...current, name: event.target.value } : current),
                    })}
                    aria-invalid={(included.has(key) && !template.name.trim()) || undefined}
                  />
                  <p
                    tabIndex={0}
                    aria-label={name}
                    role="group"
                    className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface px-3 py-2 text-xs leading-5 text-muted-foreground"
                  >
                    {bodyPreview(template.richText)}
                  </p>
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </fieldset>
  )
}

interface PublishTemplateDialogProps {
  organization: WorkspaceOrganization
  databases: WorkspaceDatabase[]
  /** The published template to replace. Absent when publishing a new one. */
  template?: RepoTemplate
  onClose: () => void
  onPublished: (card: RepoTemplateCard) => void
}

export function PublishTemplateDialog({
  organization,
  databases,
  template,
  onClose,
  onPublished,
}: PublishTemplateDialogProps) {
  const { t, tPlural } = useI18n()
  const username = organizationSlug(organization, databases)
  const target = { username, operatorId: organization.id }
  const repositories = databases.filter((database) =>
    database.operatorId === organization.id && database.repoUsername &&
    (!database.backendKind || database.backendKind === 'DATABASE'))

  const [step, setStep] = useState<'select' | 'review' | 'details'>('select')
  const [selected, setSelected] = useState<string[]>([])
  const [review, setReview] = useState<Review | null>(null)
  /** Counts drafts: a new one must not inherit the last one's field labels. */
  const [draftNumber, setDraftNumber] = useState(0)
  const [warnings, setWarnings] = useState<RepoTemplateWarning[]>([])
  const [title, setTitle] = useState(template?.title ?? '')
  const [description, setDescription] = useState(template?.description ?? '')
  const [category, setCategory] = useState(template?.category ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Something that would throw edits away, held until the user agrees. */
  const [discarding, setDiscarding] = useState<{ proceed: () => void } | null>(null)
  const [settledStep, setSettledStep] = useState(step)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [step, draftNumber])

  useEffect(() => {
    const timer = window.setTimeout(() => setSettledStep(step), STEP_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [step])

  const askBeforeLosing = (edited: boolean, proceed: () => void) => {
    if (edited) setDiscarding({ proceed })
    else proceed()
  }

  const close = () => askBeforeLosing(
    Boolean(review?.edited) || title !== (template?.title ?? '') ||
      description !== (template?.description ?? '') || category !== (template?.category ?? ''),
    onClose,
  )

  const startReview = (next: Review, nextWarnings: RepoTemplateWarning[]) => {
    setReview(next)
    setWarnings(nextWarnings)
    setDraftNumber((current) => current + 1)
    setStep('review')
  }

  const editPublished = (published: RepoTemplate) => {
    if (review?.source === null) setStep('review')
    else askBeforeLosing(Boolean(review?.edited), () => startReview(reviewOf(published.manifest, null), []))
  }

  const draft = async (repos: string[]) => {
    setBusy(true)
    setError(null)
    try {
      const result = await draftRepoTemplate(target, repos)
      setSelected(repos)
      startReview(reviewOf(result.manifest, repos), result.warnings)
    } catch (draftError) {
      setError(repoTemplateErrorMessage(draftError, organization.label))
    } finally {
      setBusy(false)
    }
  }

  const publish = async () => {
    if (!review) return
    setBusy(true)
    setError(null)
    const details = {
      title: title.trim(),
      description: description.trim(),
      category,
      manifest: reviewedManifest(review),
    }
    try {
      onPublished(template
        ? await updateRepoTemplate(target, template, details)
        : await publishRepoTemplate(target, details))
    } catch (publishError) {
      setError(publishError instanceof RecordApiError && publishError.status === 409
        ? t('repoTemplates.publishConflict')
        : repoTemplateErrorMessage(publishError, organization.label))
      setBusy(false)
    }
  }

  const complete = review ? reviewIsComplete(reviewedManifest(review)) : false
  const locked = busy || discarding !== null
  const canContinue = !locked && settledStep === step && (step === 'select'
    ? selected.length > 0 && selected.length <= MAX_REPOSITORIES
    : step === 'review' ? complete : Boolean(title.trim() && category))

  // Publishing is not a submit: Enter in a field must not make anything public.
  const next = () => {
    if (!canContinue) return
    if (step === 'review') setStep('details')
    else if (step === 'select') {
      const source = review?.source
      // The same choice goes back to the review, with its edits.
      if (source?.length === selected.length && source.every((slug) => selected.includes(slug))) setStep('review')
      else askBeforeLosing(Boolean(review?.edited), () => void draft(selected))
    }
  }

  const stepNumber = { select: 1, review: 2, details: 3 }[step]

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open && !locked) close()
    }}>
      <DialogContent
        className="flex max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0"
        aria-busy={busy}
        // A review is minutes of work. A stray click beside it must not end it.
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (isImeKey(event)) event.preventDefault()
          else if (discarding) {
            event.preventDefault()
            setDiscarding(null)
          }
        }}
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4">
          <DialogTitle className="flex items-center gap-2 pr-8">
            {t(template ? 'repoTemplates.update' : 'repoTemplates.publishTitle')}
            <Badge>{stepNumber} / 3</Badge>
          </DialogTitle>
          <DialogDescription>
            {t(step === 'select' ? 'repoTemplates.selectHint'
              : step === 'review' ? 'repoTemplates.reviewHint' : 'repoTemplates.copyHint')}
          </DialogDescription>
        </DialogHeader>

        <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <form
            id={FORM_ID}
            onSubmit={(event) => {
              event.preventDefault()
              next()
            }}
          >
            <fieldset disabled={locked} className="min-w-0 space-y-4">
              {step === 'select' ? (
                <>
                  {repositories.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t('repoTemplates.noRepositories')}</p>
                  ) : (
                    <div className="divide-y divide-border rounded-lg border border-border">
                      {repositories.map((database) => {
                        const slug = database.repoUsername!
                        const id = `publish-repository-${slug}`
                        return (
                          <div key={database.id} className="flex items-center gap-3 px-3">
                            <Checkbox
                              id={id}
                              checked={selected.includes(slug)}
                              onCheckedChange={(checked) => setSelected((current) => checked === true
                                ? [...current, slug]
                                : current.filter((candidate) => candidate !== slug))}
                            />
                            <Label htmlFor={id} className="min-w-0 flex-1 cursor-pointer py-3">
                              <span className="block truncate">{slug}</span>
                              {database.description ? (
                                <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
                                  {database.description}
                                </span>
                              ) : null}
                            </Label>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {selected.length > MAX_REPOSITORIES ? (
                    <p role="alert" className="text-xs text-destructive">
                      {t('repoTemplates.tooMany', { count: MAX_REPOSITORIES })}
                    </p>
                  ) : null}
                  <p className="text-xs leading-5 text-muted-foreground">{t('repoTemplates.notIncluded')}</p>
                  {template ? (
                    <Button type="button" size="sm" onClick={() => editPublished(template)}>
                      {t('repoTemplates.editPublished')}
                    </Button>
                  ) : null}
                </>
              ) : null}

              {step === 'review' && review ? (
                <>
                  {warnings.length > 0 ? (
                    <section aria-label={t('repoTemplates.warnings')} className="rounded-lg border border-warning/40 bg-warning/10 p-3">
                      <h3 className="flex items-center gap-2 text-sm font-medium">
                        <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
                        {tPlural('repoTemplates.warningCount', warnings.length)}
                      </h3>
                      <ul className="mt-2 space-y-2 text-xs leading-5">
                        {warnings.map((warning, index) => {
                          const messageKey = warningKeys[warning.code]
                          const { targetRepo } = warning
                          return (
                            <li key={index} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="min-w-0">
                                {messageKey && warning.name
                                  ? t(messageKey, { repo: warning.repo, name: warning.name })
                                  : warning.message}
                              </span>
                              {targetRepo && !selected.includes(targetRepo) && selected.length < MAX_REPOSITORIES ? (
                                <Button type="button" size="sm" onClick={() => askBeforeLosing(review.edited, () => void draft([...selected, targetRepo]))}>
                                  <Plus aria-hidden="true" />
                                  {t('repoTemplates.addRepository', { repo: targetRepo })}
                                </Button>
                              ) : null}
                            </li>
                          )
                        })}
                      </ul>
                      {warnings.some((warning) => warning.targetRepo) ? (
                        <p className="mt-2 text-xs text-muted-foreground">{t('repoTemplates.addRepositoryHint')}</p>
                      ) : null}
                    </section>
                  ) : null}
                  {review.manifest.repos.map((repo) => (
                    <RepositoryReview
                      key={`${draftNumber}:${repo.id}`}
                      repo={repo}
                      included={review.included}
                      onChange={(changed) => setReview((current) => current && ({
                        ...current,
                        edited: true,
                        manifest: {
                          ...current.manifest,
                          repos: current.manifest.repos.map((candidate) =>
                            candidate.id === changed.id ? changed : candidate),
                        },
                      }))}
                      onToggle={(key, include) => setReview((current) => {
                        if (!current) return current
                        const included = new Set(current.included)
                        if (include) included.add(key)
                        else included.delete(key)
                        return { ...current, included, edited: true }
                      })}
                    />
                  ))}
                  {!complete ? (
                    <p role="alert" className="text-xs text-destructive">{t('repoTemplates.reviewIncomplete')}</p>
                  ) : null}
                </>
              ) : null}

              {step === 'details' ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="template-title">{t('repoTemplates.titleLabel')}</Label>
                    <Input
                      id="template-title"
                      value={title}
                      maxLength={100}
                      onChange={(event) => setTitle(event.target.value)}
                      autoFocus
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="template-description">
                      {t('createRepo.descriptionLabel')}{' '}
                      <span className="font-normal text-muted-foreground">{t('common.optionalSuffix')}</span>
                    </Label>
                    <textarea
                      id="template-description"
                      className={textareaClass}
                      value={description}
                      maxLength={1000}
                      onChange={(event) => setDescription(event.target.value)}
                      placeholder={t('repoTemplates.descriptionPlaceholder')}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="template-category">{t('repoTemplates.category')}</Label>
                    <Select value={category} onValueChange={setCategory} disabled={locked}>
                      <SelectTrigger id="template-category" className="w-full">
                        <SelectValue placeholder={t('repoTemplates.categoryPlaceholder')} />
                      </SelectTrigger>
                      <SelectContent>
                        {repoTemplateCategories.map((value) => (
                          <SelectItem key={value} value={value}>{t(repoTemplateCategoryKey(value))}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </>
              ) : null}
            </fieldset>
          </form>
        </div>

        <div className="shrink-0 space-y-3 border-t border-border px-5 py-3">
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
          {discarding ? (
            <>
              <p role="alert" className="text-sm">{t('repoTemplates.discardHint')}</p>
              <DialogFooter>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => {
                    setDiscarding(null)
                    discarding.proceed()
                  }}
                >
                  {t('repoTemplates.discardEdits')}
                </Button>
                <Button type="button" autoFocus onClick={() => setDiscarding(null)}>
                  {t('repoTemplates.keepEditing')}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <DialogFooter>
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError(null)
                  if (step === 'select') close()
                  else setStep(step === 'details' ? 'review' : 'select')
                }}
              >
                {t(step === 'select' ? 'common.cancel' : 'common.back')}
              </Button>
              {step === 'details' ? (
                <Button key="publish" type="button" variant="primary" disabled={!canContinue} onClick={() => void publish()}>
                  {t(busy ? 'repoTemplates.publishing' : template ? 'repoTemplates.publishUpdate' : 'repoTemplates.publish')}
                </Button>
              ) : (
                <Button key="next" type="submit" form={FORM_ID} variant="primary" disabled={!canContinue}>
                  {t(busy ? 'common.loading' : 'common.next')}
                </Button>
              )}
            </DialogFooter>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
