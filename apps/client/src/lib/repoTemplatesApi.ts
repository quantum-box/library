import type { MessageKey } from '../i18n'
import { t } from '../i18n'
import type { DatabaseViewType } from './databaseViews/types'
import { formatFormula, type Expression } from './numericPropertyConfig'
import { RecordApiError, requestLibraryRest } from './recordsApi'

/** Slugs the API accepts as a category; anything else is shown as "Other". */
export const repoTemplateCategories = [
  'project', 'sales', 'meetings', 'knowledge', 'operations', 'other',
] as const
export type RepoTemplateCategory = typeof repoTemplateCategories[number]

export function repoTemplateCategoryKey(category: string): MessageKey {
  const known = repoTemplateCategories.find((candidate) => candidate === category) ?? 'other'
  return `repoTemplates.category.${known}`
}

export interface RepoTemplateCard {
  id: string
  title: string
  description: string
  category: string
  repoNames: string[]
  revision: number
  updatedAt: string
  /** Null for the templates that ship with Library. */
  publisher: { name: string; username: string } | null
}

export interface RepoTemplatePage {
  featured: RepoTemplateCard[]
  items: RepoTemplateCard[]
  nextCursor?: string | null
}

export interface RepoTemplateOption { id: string; key: string; name: string }

export interface RepoTemplateProperty {
  id: string
  name: string
  displayName: string
  type: string
  meta?: unknown
}

export interface RepoTemplateBody { name: string; richText: unknown }

export interface RepoTemplateRepo {
  /** Id inside the template, such as `db_1`. Never a real database id. */
  id: string
  name: string
  slug: string
  description?: string | null
  properties: RepoTemplateProperty[]
  views?: Array<{ name: string; type: DatabaseViewType } & Record<string, unknown>>
  richTextTemplates?: RepoTemplateBody[]
}

export interface RepoTemplateManifest {
  schemaVersion: number
  repos: RepoTemplateRepo[]
}

export interface RepoTemplate extends RepoTemplateCard { manifest: RepoTemplateManifest }

export interface RepoTemplateWarning {
  code: string
  message: string
  /** Slug of the source repository. */
  repo: string
  /** The column or view the warning is about. */
  name?: string | null
  /** A repository outside the selection that the caller can read. */
  targetRepo?: string | null
}

export interface RepoTemplateDraft {
  manifest: RepoTemplateManifest
  warnings: RepoTemplateWarning[]
}

export interface RepoTemplateDetails {
  title: string
  description: string
  category: string
  manifest: RepoTemplateManifest
}

export interface InstalledRepository {
  templateRepoId: string
  id: string
  name: string
  username: string
}

/** Where a write goes: the URL names the organization, the header its tenant. */
export interface TemplateOrganization { username: string; operatorId: string }

/**
 * A lost connection and an unreadable answer both become status 0: in either
 * case the caller does not know whether the server did the work.
 */
async function request<T>(
  path: string,
  init?: RequestInit,
  options?: Parameters<typeof requestLibraryRest>[2],
): Promise<T> {
  try {
    return await requestLibraryRest<T>(path, init, options)
  } catch (error) {
    if (error instanceof RecordApiError || (error instanceof DOMException && error.name === 'AbortError')) {
      throw error
    }
    throw new RecordApiError(error instanceof Error ? error.message : String(error), 0, 'transport')
  }
}

function organizationPath(organization: TemplateOrganization, path: string) {
  return `orgs/${encodeURIComponent(organization.username)}/${path}`
}

function body(value: unknown): Pick<RequestInit, 'body'> {
  return { body: JSON.stringify(value) }
}

export function fetchRepoTemplates(
  query: { category?: string; q?: string; org?: string; lang?: string; cursor?: string },
  signal?: AbortSignal,
): Promise<RepoTemplatePage> {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value) search.set(key, value)
  // Read anonymously: the list is public, and an expired session must not hide it.
  return request(`templates?${search}`, { signal }, { anonymous: true })
}

export function fetchRepoTemplate(id: string, signal?: AbortSignal): Promise<RepoTemplate> {
  return request(`templates/${encodeURIComponent(id)}`, { signal }, { anonymous: true })
}

export function draftRepoTemplate(
  organization: TemplateOrganization,
  repos: string[],
): Promise<RepoTemplateDraft> {
  return request(
    organizationPath(organization, 'template-drafts'),
    { method: 'POST', ...body({ repos }) },
    organization,
  )
}

export function publishRepoTemplate(
  organization: TemplateOrganization,
  details: RepoTemplateDetails,
): Promise<RepoTemplateCard> {
  return request(
    organizationPath(organization, 'templates'),
    { method: 'POST', ...body(details) },
    organization,
  )
}

export function updateRepoTemplate(
  organization: TemplateOrganization,
  template: Pick<RepoTemplateCard, 'id' | 'revision'>,
  details: RepoTemplateDetails,
): Promise<RepoTemplateCard> {
  return request(
    organizationPath(
      organization,
      `templates/${encodeURIComponent(template.id)}?revision=${template.revision}`,
    ),
    { method: 'PUT', ...body(details) },
    organization,
  )
}

export function unpublishRepoTemplate(
  organization: TemplateOrganization,
  template: Pick<RepoTemplateCard, 'id' | 'revision'>,
): Promise<void> {
  return request(
    organizationPath(
      organization,
      `templates/${encodeURIComponent(template.id)}?revision=${template.revision}`,
    ),
    { method: 'DELETE' },
    organization,
  )
}

export async function installRepoTemplate(
  organization: TemplateOrganization,
  input: {
    templateId: string
    revision: number
    repos: Array<{ id: string; name: string; slug: string }>
    isPublic: boolean
  },
): Promise<InstalledRepository[]> {
  const result = await request<{ repos: InstalledRepository[] }>(
    organizationPath(organization, 'template-installs'),
    { method: 'POST', ...body(input) },
    organization,
  )
  return result.repos
}

/**
 * The requested slugs a 409 names. A 409 that names none means the template
 * itself changed since it was loaded.
 */
export function takenSlugs(message: string, slugs: string[]): string[] {
  const words = new Set(message.toLowerCase().match(/[a-z0-9_-]+/g))
  return slugs.filter((slug) => words.has(slug.toLowerCase()))
}

/** An install's 404 can also be about the organization; only this one means the template is gone. */
export function isTemplateGone(error: unknown): boolean {
  return error instanceof RecordApiError && error.status === 404 && /\btemplate\b/i.test(error.message)
}

export function repoTemplateErrorMessage(error: unknown, organization: string): string {
  if (!(error instanceof RecordApiError)) return t('common.error')
  if (error.status === 0) return t('repoTemplates.error.network')
  if (error.status === 401) return t('repoTemplates.error.signIn')
  if (error.status === 403) return t('repoTemplates.error.forbidden', { org: organization })
  if (error.status === 404) return t('repoTemplates.error.notFound')
  // A 400 says what is wrong with the input, after the name of the API's error class.
  return error.message.replace(/^(BadRequest|Conflict|\w+Error): /, '') || t('common.error')
}

function metaRecord(property: RepoTemplateProperty): Record<string, unknown> {
  return property.meta && typeof property.meta === 'object'
    ? property.meta as Record<string, unknown>
    : {}
}

export function templateOptions(property: RepoTemplateProperty): RepoTemplateOption[] {
  const { items } = metaRecord(property)
  return Array.isArray(items) ? items as RepoTemplateOption[] : []
}

export function withTemplateOptions(
  property: RepoTemplateProperty,
  items: RepoTemplateOption[],
): RepoTemplateProperty {
  return { ...property, meta: { ...metaRecord(property), items } }
}

/** The repository inside the template that a relation column points at. */
export function relationTarget(
  property: RepoTemplateProperty,
  repos: RepoTemplateRepo[],
): RepoTemplateRepo | undefined {
  if (property.type !== 'RELATION') return undefined
  return repos.find((repo) => repo.id === metaRecord(property).database_id)
}

/** A formula in the notation the column editor uses. It can hold private numbers. */
export function templateFormula(
  property: RepoTemplateProperty,
  properties: RepoTemplateProperty[],
): string | null {
  const { expression } = metaRecord(property)
  return property.type === 'FORMULA' && expression && typeof expression === 'object'
    ? formatFormula(expression as Expression, properties)
    : null
}

/** What a body says, links included, so it can be read before it is published. */
export function bodyPreview(value: unknown): string {
  if (Array.isArray(value)) return value.map(bodyPreview).filter(Boolean).join('\n')
  if (!value || typeof value !== 'object') return ''
  const node = value as Record<string, unknown>
  const inline = (content: unknown): string => {
    if (typeof content === 'string') return content
    if (Array.isArray(content)) return content.map(inline).join('')
    if (!content || typeof content !== 'object') return ''
    const part = content as Record<string, unknown>
    if (part.type === 'tableContent' && Array.isArray(part.rows)) {
      return part.rows.map((row) => ((row as { cells?: unknown[] }).cells ?? []).map(inline).join(' | ')).join('\n')
    }
    const text = typeof part.text === 'string' ? part.text : inline(part.content)
    return typeof part.href === 'string' ? `${text} (${part.href})` : text
  }
  return [inline(node.content), bodyPreview(node.children)].filter(Boolean).join('\n')
}
