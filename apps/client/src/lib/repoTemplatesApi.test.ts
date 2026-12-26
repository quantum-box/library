import { afterEach, describe, expect, it, vi } from 'vitest'
import { RecordApiError } from './recordsApi'
import {
  bodyPreview,
  fetchRepoTemplates,
  installRepoTemplate,
  isTemplateGone,
  relationTarget,
  repoTemplateCategoryKey,
  repoTemplateErrorMessage,
  takenSlugs,
  templateFormula,
  templateOptions,
  unpublishRepoTemplate,
  withTemplateOptions,
  type RepoTemplateProperty,
} from './repoTemplatesApi'

vi.mock('./auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./auth')>()),
  getValidAuthTokens: vi.fn(async () => ({ accessToken: 'token', refreshToken: '', expiresAt: 4_102_444_800 })),
}))

const organization = { username: 'acme', operatorId: 'tn_acme' }
const answer = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status })

function property(change: Partial<RepoTemplateProperty>): RepoTemplateProperty {
  return { id: 'prop_1_1', name: 'status', displayName: 'Status', type: 'SELECT', ...change }
}

afterEach(() => vi.unstubAllGlobals())

describe('repo templates API', () => {
  it('lists without credentials and leaves empty filters out', async () => {
    const fetchMock = vi.fn().mockResolvedValue(answer(200, { featured: [], items: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await fetchRepoTemplates({ category: undefined, q: '', org: 'acme', lang: 'pt-BR' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toMatch(/\/v1beta\/templates\?org=acme&lang=pt-BR$/)
    expect(new Headers(init.headers).get('authorization')).toBeNull()
  })

  it('installs into the chosen organization as the signed-in user', async () => {
    const repos = [{ templateRepoId: 'db_1', id: 'rp_1', name: 'Issues', username: 'issues' }]
    const fetchMock = vi.fn().mockResolvedValue(answer(200, { repos }))
    vi.stubGlobal('fetch', fetchMock)
    const input = {
      templateId: 'crm-en', revision: 2, isPublic: false,
      repos: [{ id: 'db_1', name: 'Issues', slug: 'issues' }],
    }
    await expect(installRepoTemplate(organization, input)).resolves.toEqual(repos)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toMatch(/\/v1beta\/orgs\/acme\/template-installs$/)
    expect(JSON.parse(init.body)).toEqual(input)
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer token')
  })

  it('accepts an empty answer to unpublish', async () => {
    const fetchMock = vi.fn().mockResolvedValue(answer(204))
    vi.stubGlobal('fetch', fetchMock)
    await expect(unpublishRepoTemplate(organization, { id: 'tpl_1', revision: 3 })).resolves.toBeUndefined()
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/templates\/tpl_1\?revision=3$/)
  })

  it('reports a lost connection as status 0', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(unpublishRepoTemplate(organization, { id: 'tpl_1', revision: 3 }))
      .rejects.toMatchObject({ status: 0 })
  })

  it('finds taken slugs only as whole words', () => {
    expect(takenSlugs('Already in use: team-issues, Projects.', ['issues', 'team-issues', 'projects']))
      .toEqual(['team-issues', 'projects'])
    expect(takenSlugs('The template changed', ['issues'])).toEqual([])
  })

  it('explains errors by status', () => {
    const message = (status: number, text = '') =>
      repoTemplateErrorMessage(new RecordApiError(text, status), 'Acme')
    expect(message(0)).toContain('connection was lost')
    expect(message(401)).toContain('Sign in')
    expect(message(403)).toContain('Acme')
    expect(message(400, 'BadRequest: Invalid template: too many')).toBe('Invalid template: too many')
    expect(message(404, 'NotFoundError: repo')).toBe('Something this needs no longer exists. Reload the page and try again.')
  })

  it('tells a missing template from a missing organization', () => {
    expect(isTemplateGone(new RecordApiError('NotFoundError: template', 404))).toBe(true)
    expect(isTemplateGone(new RecordApiError('NotFoundError: organization', 404))).toBe(false)
    expect(isTemplateGone(new RecordApiError('BadRequest: Invalid template: x', 400))).toBe(false)
  })

  it('reads options, relations and formulas', () => {
    const select = property({ meta: { items: [{ id: 'op_1_1_1', key: 'open', name: 'Open' }], color: 'x' } })
    const renamed = withTemplateOptions(select, [{ id: 'op_1_1_1', key: 'open', name: 'New' }])
    expect(templateOptions(renamed)[0].name).toBe('New')
    expect(renamed.meta).toMatchObject({ color: 'x' })
    expect(templateOptions(property({ meta: null }))).toEqual([])

    const repo = { id: 'db_2', name: 'Projects', slug: 'projects', properties: [] }
    expect(relationTarget(property({ type: 'RELATION', meta: { database_id: 'db_2' } }), [repo])).toBe(repo)

    const price = property({ id: 'prop_1_2', name: 'price', type: 'DECIMAL' })
    const formula = property({
      type: 'FORMULA',
      meta: { expression: { op: 'multiply', left: { op: 'property', id: 'prop_1_2' }, right: { op: 'literal', value: '1.35' } } },
    })
    expect(templateFormula(formula, [price, formula])).toBe('([price] * 1.35)')
    expect(templateFormula(select, [select])).toBeNull()
  })

  it('shows an unknown category as other', () => {
    expect(repoTemplateCategoryKey('sales')).toBe('repoTemplates.category.sales')
    expect(repoTemplateCategoryKey('gardening')).toBe('repoTemplates.category.other')
  })

  it('previews nested text, tables and link targets', () => {
    expect(bodyPreview([
      { type: 'heading', content: [{ type: 'text', text: 'Plan' }] },
      { type: 'bulletListItem', content: 'One', children: [{ type: 'paragraph', content: [{ type: 'text', text: 'Two' }] }] },
      { type: 'paragraph', content: [{ type: 'link', href: 'https://a.test', content: [{ type: 'text', text: 'site' }] }] },
      { type: 'table', content: { type: 'tableContent', rows: [{ cells: [[{ type: 'text', text: 'a' }], [{ type: 'text', text: 'b' }]] }] } },
    ])).toBe('Plan\nOne\nTwo\nsite (https://a.test)\na | b')
  })
})
