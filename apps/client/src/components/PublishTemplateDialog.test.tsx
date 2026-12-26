import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceDatabase } from '../contexts/DatabasesContext'
import { RecordApiError } from '../lib/recordsApi'
import {
  draftRepoTemplate,
  updateRepoTemplate,
  type RepoTemplate,
  type RepoTemplateManifest,
} from '../lib/repoTemplatesApi'
import { PublishTemplateDialog } from './PublishTemplateDialog'

vi.mock('../lib/repoTemplatesApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/repoTemplatesApi')>()),
  draftRepoTemplate: vi.fn(),
  publishRepoTemplate: vi.fn(),
  updateRepoTemplate: vi.fn(),
}))

const draft = vi.mocked(draftRepoTemplate)
const update = vi.mocked(updateRepoTemplate)
const organization = { id: 'org-1', label: 'acme', platformTenantId: 'platform-1' }
const repository = (slug: string, backendKind?: WorkspaceDatabase['backendKind']): WorkspaceDatabase => ({
  id: `acme/${slug}`, label: `acme / ${slug}`, operatorId: 'org-1', orgUsername: 'acme', repoUsername: slug, backendKind,
})
const manifest: RepoTemplateManifest = {
  schemaVersion: 1,
  repos: [{
    id: 'db_1', name: 'Deals', slug: 'deals',
    properties: [
      { id: 'prop_1_1', name: 'id', displayName: 'ID', type: 'ID', meta: { auto_generate: true } },
      { id: 'prop_1_2', name: 'stage', displayName: 'Stage', type: 'SELECT', meta: { items: [{ id: 'op_1_2_1', key: 'won', name: 'Won' }] } },
    ],
    views: [{ name: 'Board', type: 'board' }, { name: 'Acme only', type: 'list' }],
    richTextTemplates: [{ name: 'Call notes', richText: [{ type: 'paragraph', content: 'Ask about the budget' }] }],
  }],
}
const template: RepoTemplate = {
  id: 'tpl_1', title: 'CRM', description: '', category: 'sales', repoNames: ['Deals'], revision: 2,
  updatedAt: '2026-12-01T00:00:00Z', publisher: { name: 'Acme', username: 'acme' }, manifest,
}

function setup() {
  const onPublished = vi.fn()
  const onClose = vi.fn()
  render(
    <PublishTemplateDialog
      organization={organization}
      databases={[repository('deals'), repository('people'), repository('docs', 'CLOUDFLARE_ARTIFACTS')]}
      template={template}
      onClose={onClose}
      onPublished={onPublished}
    />,
  )
  return { onPublished, onClose }
}
/** Clicks a button once it is enabled: a new step ignores its main button at first. */
async function press(name: string) {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name }))
}
const next = () => press('Next')
/** Opens or closes a column of the review. */
const toggle = (column: string) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${column} `) }))
const stage = () => screen.getByLabelText('Column name: Stage')

describe('PublishTemplateDialog', () => {
  beforeEach(() => {
    draft.mockReset()
    update.mockReset()
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('offers only repositories whose data Library stores', () => {
    setup()
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    expect(screen.queryByRole('checkbox', { name: /docs/ })).toBeNull()
  })

  it('publishes what was ticked and renamed, and leaves new bodies out', async () => {
    draft.mockResolvedValue({ manifest, warnings: [] })
    const published = { ...template, revision: 3 }
    update.mockResolvedValue(published)
    const { onPublished } = setup()
    fireEvent.click(screen.getByRole('checkbox', { name: 'deals' }))
    await next()
    expect(await screen.findByRole('checkbox', { name: 'Include Call notes' })).not.toBeChecked()
    expect(screen.getByText('Ask about the budget')).toBeInTheDocument()
    toggle('ID')
    toggle('Stage')
    // The two system columns keep their keys.
    expect(screen.getByLabelText('Column key: ID')).toHaveAttribute('readonly')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include Acme only' }))
    fireEvent.change(screen.getByLabelText('Option key: Won'), { target: { value: 'ab' } })
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Option key: Won'), { target: { value: 'closed' } })
    fireEvent.change(screen.getByLabelText('Column name: Stage'), { target: { value: 'Phase' } })
    await next()
    await press('Publish update')
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(published))
    const [target, , details] = update.mock.calls[0]
    expect(target).toEqual({ username: 'acme', operatorId: 'org-1' })
    const [repo] = details.manifest.repos
    expect(repo.properties[1]).toMatchObject({ displayName: 'Phase', meta: { items: [{ key: 'closed', name: 'Won' }] } })
    expect(repo.views?.map((view) => view.name)).toEqual(['Board'])
    expect(repo.richTextTemplates).toEqual([])
  })

  it('shows every public name while the columns are closed', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the published version instead' }))
    const column = screen.getByRole('button', { name: /^Stage / })
    expect(column).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('Column name: Stage')).toBeNull()
    expect(column).toHaveTextContent('Won')
    // "stage" only repeats the name. A key that says something else is shown.
    expect(column).not.toHaveTextContent('stage')
    toggle('Stage')
    expect(column).toHaveAttribute('aria-expanded', 'true')
    fireEvent.change(stage(), { target: { value: 'Phase' } })
    fireEvent.change(screen.getByLabelText('Option key: Won'), { target: { value: 'acme-won' } })
    toggle('Phase')
    expect(screen.queryByLabelText('Column name: Stage')).toBeNull()
    expect(column).toHaveTextContent('Phase')
    expect(column).toHaveTextContent('stage')
    expect(column).toHaveTextContent('acme-won')
    toggle('Phase')
    expect(stage()).toHaveValue('Phase')
  })

  it('keeps a column open while something in it blocks Next', async () => {
    const [repo] = manifest.repos
    const invalid = { ...repo.properties[1], meta: { items: [{ id: 'op_1_2_1', key: 'x', name: 'Won' }] } }
    draft.mockResolvedValue({
      manifest: { ...manifest, repos: [{ ...repo, properties: [repo.properties[0], invalid] }] }, warnings: [],
    })
    setup()
    fireEvent.click(screen.getByRole('checkbox', { name: 'deals' }))
    await next()
    const key = await screen.findByLabelText('Option key: Won')
    expect(screen.queryByLabelText('Column name: ID')).toBeNull()
    expect(screen.getByRole('button', { name: /^Stage / })).toBeDisabled()
    // Fixing it must not close the column under the cursor.
    fireEvent.change(key, { target: { value: 'won' } })
    expect(screen.getByLabelText('Option key: Won')).toBe(key)
    toggle('Stage')
    expect(screen.queryByLabelText('Option key: Won')).toBeNull()
  })

  it('drafts again with a repository a relation points at', async () => {
    draft.mockResolvedValueOnce({
      manifest,
      warnings: [
        { code: 'relation_outside_selection', message: '', repo: 'deals', name: 'Owner', targetRepo: 'people' },
        { code: 'something_new', message: 'Text from the server', repo: 'deals' },
      ],
    }).mockResolvedValueOnce({ manifest, warnings: [] })
    setup()
    fireEvent.click(screen.getByRole('checkbox', { name: 'deals' }))
    await next()
    expect(await screen.findByText('Text from the server')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add people too' }))
    await waitFor(() => expect(screen.queryByText('Text from the server')).toBeNull())
    expect(draft.mock.calls[1][1]).toEqual(['deals', 'people'])
  })

  it('does not publish on a double-click or on Enter', async () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the published version instead' }))
    await next()
    expect(screen.getByRole('button', { name: 'Publish update' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Publish update' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Publish update' })).toBeEnabled())
    fireEvent.submit(screen.getByLabelText('Template title').closest('form')!)
    expect(update).not.toHaveBeenCalled()
  })

  it('returns to the same review, and asks before a new draft replaces edits', async () => {
    draft.mockResolvedValue({ manifest, warnings: [] })
    setup()
    fireEvent.click(screen.getByRole('checkbox', { name: 'deals' }))
    await next()
    await screen.findByRole('group', { name: 'Deals' })
    toggle('Stage')
    fireEvent.change(stage(), { target: { value: 'Phase' } })
    await press('Back')
    await next()
    toggle('Phase')
    expect(screen.getByLabelText('Column name: Phase')).toHaveValue('Phase')
    expect(draft).toHaveBeenCalledOnce()

    await press('Back')
    fireEvent.click(screen.getByRole('checkbox', { name: 'people' }))
    await next()
    expect(screen.getByRole('alert')).toHaveTextContent('What you changed here will be lost.')
    expect(draft).toHaveBeenCalledOnce()
    await press('Keep editing')
    await next()
    await press('Discard changes')
    expect(await screen.findByRole('button', { name: /^Stage / })).toBeInTheDocument()
    expect(draft.mock.calls[1][1]).toEqual(['deals', 'people'])
  })

  it('keeps edits of the published version when it is opened again', async () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the published version instead' }))
    toggle('Stage')
    fireEvent.change(stage(), { target: { value: 'Phase' } })
    await press('Back')
    fireEvent.click(screen.getByRole('button', { name: 'Edit the published version instead' }))
    toggle('Phase')
    expect(screen.getByLabelText('Column name: Phase')).toHaveValue('Phase')
  })

  it('does not lose edits to Escape', async () => {
    const { onClose } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the published version instead' }))
    toggle('Stage')
    fireEvent.change(stage(), { target: { value: 'Phase' } })
    fireEvent.keyDown(stage(), { key: 'Escape', isComposing: true })
    fireEvent.keyDown(stage(), { key: 'Escape', keyCode: 229 })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.keyDown(stage(), { key: 'Escape' })
    expect(screen.getByRole('alert')).toHaveTextContent('What you changed here will be lost.')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(stage()).toHaveValue('Phase')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await press('Discard changes')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes at once when nothing was changed', () => {
    const { onClose } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the published version instead' }))
    // Looking into a column is not an edit.
    toggle('Stage')
    fireEvent.keyDown(stage(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ['relation_outside_selection', 'the relation “X” points to'],
    ['property_dropped', 'the column “X” cannot be part'],
    ['property_changed', 'the default location of the column “X” was cleared'],
    ['view_changed', 'part of the view “X” was removed'],
    ['view_dropped', 'the view “X” was left out'],
    ['rich_text_changed', 'were removed from “X”'],
    ['rich_text_dropped', 'the body template “X” was left out'],
  ])('explains the warning %s in the reader’s language', async (code, text) => {
    draft.mockResolvedValue({ manifest, warnings: [{ code, message: 'From the server', repo: 'deals', name: 'X' }] })
    setup()
    fireEvent.click(screen.getByRole('checkbox', { name: 'deals' }))
    await next()
    expect(await screen.findByText(text, { exact: false })).toBeInTheDocument()
    expect(screen.queryByText('From the server')).toBeNull()
  })

  it('edits the published contents without a draft and explains a conflict', async () => {
    update.mockRejectedValue(new RecordApiError('The template changed', 409))
    const { onPublished } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the published version instead' }))
    expect(screen.getByRole('checkbox', { name: 'Include Call notes' })).toBeChecked()
    await next()
    await press('Publish update')
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed or unpublished this template.')
    expect(draft).not.toHaveBeenCalled()
    expect(onPublished).not.toHaveBeenCalled()
  })
})
