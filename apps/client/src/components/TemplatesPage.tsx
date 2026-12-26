import { Link } from '@tanstack/react-router'
import { Badge, Button, Input } from '@tachyon-sdk/native-ui'
import { AlertCircle, FolderGit2, LayoutTemplate, RefreshCw, Search, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import {
  fetchRepoTemplates,
  repoTemplateCategories,
  repoTemplateCategoryKey,
  type RepoTemplateCard,
  type RepoTemplateCategory,
} from '../lib/repoTemplatesApi'

const SEARCH_DELAY_MS = 250
/** The API refuses a longer query. */
const MAX_SEARCH_LENGTH = 100

function TemplateCard({ template }: { template: RepoTemplateCard }) {
  const { t, tPlural } = useI18n()
  return (
    <Link
      to="/t/$templateId"
      params={{ templateId: template.id }}
      data-testid={`repo-template-${template.id}`}
      className="flex min-h-36 flex-col rounded-lg border border-border bg-background p-3.5 text-left text-foreground no-underline shadow-soft transition duration-fast hover:border-strong hover:shadow-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <div className="flex items-start gap-2">
        <h3 className="line-clamp-2 min-w-0 text-sm font-semibold leading-5">{template.title}</h3>
        <Badge variant="outline" className="ml-auto shrink-0">
          {t(repoTemplateCategoryKey(template.category))}
        </Badge>
      </div>
      <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
        {template.description}
      </p>
      <div className="mt-auto flex items-center gap-1.5 pt-3 text-2xs text-muted-foreground">
        <FolderGit2 className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate" title={template.repoNames.join(', ')}>
          <span className="sr-only">{tPlural('organization.repositoryCount', template.repoNames.length)}: </span>
          {template.repoNames.join(', ')}
        </span>
      </div>
      {template.publisher ? (
        <span className="mt-1 truncate text-2xs text-muted-foreground">
          {t('repoTemplates.by', { name: template.publisher.name })}
        </span>
      ) : null}
    </Link>
  )
}

function TemplateSection({ id, title, templates }: {
  id: string
  title: string
  templates: RepoTemplateCard[]
}) {
  if (templates.length === 0) return null
  return (
    <section className="mt-6" aria-labelledby={id}>
      <h2 id={id} className="mb-2.5 text-sm font-semibold">{title}</h2>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
        {templates.map((template) => <TemplateCard key={template.id} template={template} />)}
      </div>
    </section>
  )
}

/** The gallery. `org` narrows it to what one organization published. */
export function TemplatesPage({ org }: { org?: string }) {
  const { t, locale } = useI18n()
  const [category, setCategory] = useState<RepoTemplateCategory | null>(null)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [featured, setFeatured] = useState<RepoTemplateCard[]>([])
  const [items, setItems] = useState<RepoTemplateCard[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  /** The request that failed: the first page, or the one after a cursor. */
  const [failed, setFailed] = useState<{ after?: string } | null>(null)
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [search])

  const load = useCallback(async (after?: string) => {
    // One list, one request: a filter change makes the previous answer stale.
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setFailed(null)
    try {
      const page = await fetchRepoTemplates(
        { category: category ?? undefined, q: query, org, lang: locale, cursor: after },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (!after) setFeatured(page.featured)
      setItems((current) => after ? [...current, ...page.items] : page.items)
      setCursor(page.nextCursor ?? null)
    } catch {
      if (!controller.signal.aborted) setFailed({ after })
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [category, locale, org, query])

  useEffect(() => {
    queueMicrotask(() => void load())
    return () => request.current?.abort()
  }, [load])

  const empty = featured.length === 0 && items.length === 0
  const categories = [null, ...repoTemplateCategories]

  return (
    <main
      data-testid="repo-templates-page"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-3 md:px-4">
        <LayoutTemplate className="size-4 shrink-0 text-primary" aria-hidden="true" />
        <h1 className="truncate text-sm font-semibold">{t('repoTemplates.title')}</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={loading}>
        <div className="mx-auto w-full max-w-6xl px-4 py-5 md:px-6">
          <p className="text-sm leading-6 text-muted-foreground">{t('repoTemplates.subtitle')}</p>
          <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative lg:w-72 lg:shrink-0">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle-foreground" aria-hidden="true" />
              <Input
                type="search"
                className="pl-8"
                value={search}
                maxLength={MAX_SEARCH_LENGTH}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t('repoTemplates.searchPlaceholder')}
                aria-label={t('repoTemplates.searchPlaceholder')}
              />
            </div>
            <div role="group" aria-label={t('repoTemplates.category')} className="flex flex-wrap gap-1.5">
              {categories.map((value) => (
                <button
                  key={value ?? 'all'}
                  type="button"
                  aria-pressed={category === value}
                  onClick={() => setCategory(value)}
                  className={`h-8 rounded-full border px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
                    category === value
                      ? 'border-primary bg-selected font-medium text-foreground'
                      : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {value ? t(repoTemplateCategoryKey(value)) : t('common.all')}
                </button>
              ))}
            </div>
          </div>

          {org ? (
            <div className="mt-4 flex items-center gap-2 text-sm">
              <span className="min-w-0 truncate">{t('repoTemplates.fromOrg', { org })}</span>
              <Button size="sm" variant="ghost" asChild>
                <Link to="/t" search={{}}>
                  <X aria-hidden="true" />
                  {t('repoTemplates.showAll')}
                </Link>
              </Button>
            </div>
          ) : null}

          <TemplateSection id="repo-templates-official" title={t('repoTemplates.official')} templates={featured} />
          <TemplateSection id="repo-templates-shared" title={t('repoTemplates.shared')} templates={items} />

          {failed ? (
            <div role="alert" className="py-10 text-center">
              <AlertCircle className="mx-auto size-5 text-destructive" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium">{t('repoTemplates.loadFailed')}</p>
              <Button className="mt-3" size="sm" onClick={() => void load(failed.after)}>
                {t('common.tryAgain')}
              </Button>
            </div>
          ) : loading ? (
            <p role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <RefreshCw className="size-4 animate-spin" aria-hidden="true" />
              {t('common.loading')}
            </p>
          ) : empty ? (
            <div className="py-12 text-center">
              <LayoutTemplate className="mx-auto size-5 text-subtle-foreground" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium">{t('repoTemplates.empty')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('repoTemplates.emptyHint')}</p>
            </div>
          ) : cursor ? (
            <div className="mt-5 text-center">
              <Button size="sm" onClick={() => void load(cursor)}>{t('repoTemplates.loadMore')}</Button>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  )
}
