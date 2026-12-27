import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceDatabase } from '../contexts/DatabasesContext'
import { RecordApiError } from '../lib/recordsApi'
import { installRepoTemplate, type RepoTemplate } from '../lib/repoTemplatesApi'
import { UseTemplateDialog } from './UseTemplateDialog'

vi.mock('../lib/repoTemplatesApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/repoTemplatesApi')>()),
  installRepoTemplate: vi.fn(),
}))

const install = vi.mocked(installRepoTemplate)
const organizations = [{ id: 'org-1', label: 'acme', platformTenantId: 'platform-1' }]
const repository = (slug: string): WorkspaceDatabase => ({
  id: `acme/${slug}`, label: `acme / ${slug}`, operatorId: 'org-1', orgUsername: 'acme', repoUsername: slug,
})
const template: RepoTemplate = {
  id: 'issue-management-en', title: 'Issue management', description: '', category: 'project',
  repoNames: ['Issues', 'Projects'], revision: 4, updatedAt: '2026-12-01T00:00:00Z', publisher: null,
  manifest: {
    schemaVersion: 1,
    repos: [
      { id: 'db_1', name: 'Issues', slug: 'issues', properties: [] },
      { id: 'db_2', name: 'Projects', slug: 'projects', properties: [] },
    ],
  },
}

function setup(databases = [repository('people')]) {
  const props = {
    template, organizations, databases,
    refreshRepositories: vi.fn().mockResolvedValue(undefined),
    onReload: vi.fn(), onClose: vi.fn(), onInstalled: vi.fn(),
  }
  const view = render(<UseTemplateDialog {...props} />)
  return { props, rerender: (next: Partial<typeof props>) => view.rerender(<UseTemplateDialog {...props} {...next} />) }
}

const create = () => screen.getByRole('button', { name: 'Create from template' })

describe('UseTemplateDialog', () => {
  beforeEach(() => {
    install.mockReset()
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('creates private repositories with the edited names and opens the first', async () => {
    install.mockResolvedValue([
      { templateRepoId: 'db_2', id: 'rp_2', name: 'Projects', username: 'projects' },
      { templateRepoId: 'db_1', id: 'rp_1', name: 'Tickets', username: 'tickets' },
    ])
    const { props } = setup()
    fireEvent.change(screen.getByLabelText('Name for Issues'), { target: { value: ' Tickets ' } })
    fireEvent.change(screen.getByLabelText('Slug for Issues'), { target: { value: 'tickets' } })
    fireEvent.click(create())
    await waitFor(() => expect(props.onInstalled).toHaveBeenCalledWith(organizations[0], { org: 'acme', repo: 'tickets' }))
    expect(install).toHaveBeenCalledWith({ username: 'acme', operatorId: 'org-1' }, {
      templateId: 'issue-management-en', revision: 4, isPublic: false,
      repos: [{ id: 'db_1', name: 'Tickets', slug: 'tickets' }, { id: 'db_2', name: 'Projects', slug: 'projects' }],
    })
    expect(props.refreshRepositories).toHaveBeenCalled()
  })

  it.each([
    ['people', 'This slug is already used in this organization.'],
    ['Projects', 'Two repositories here have the same slug.'],
    ['a--b', 'Use 3–40 letters'],
  ])('refuses the slug %s before asking the server', (slug, message) => {
    setup()
    fireEvent.change(screen.getByLabelText('Slug for Issues'), { target: { value: slug } })
    expect(screen.getAllByText(message, { exact: false })[0]).toBeInTheDocument()
    expect(create()).toBeDisabled()
  })

  it('marks the slugs a 409 names', async () => {
    install.mockRejectedValue(new RecordApiError('Already in use: projects', 409))
    setup()
    fireEvent.click(create())
    expect(await screen.findByText('This slug is already used in this organization.')).toBeInTheDocument()
    expect(screen.getByLabelText('Slug for Projects')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Slug for Issues')).not.toHaveAttribute('aria-invalid')
    fireEvent.change(screen.getByLabelText('Slug for Projects'), { target: { value: 'projects-2' } })
    expect(create()).toBeEnabled()
  })

  it('offers the latest version after a 409 that names no slug', async () => {
    install.mockRejectedValue(new RecordApiError('The template changed', 409))
    const { props } = setup()
    fireEvent.click(create())
    fireEvent.click(await screen.findByRole('button', { name: 'Load the latest version' }))
    await waitFor(() => expect(create()).toBeEnabled())
    expect(props.onReload).toHaveBeenCalledOnce()
  })

  it('says so when the organization refuses', async () => {
    install.mockRejectedValue(new RecordApiError('Denied', 403))
    setup()
    fireEvent.click(create())
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission to do this in acme.')
  })

  it('says that the template is gone after a 404', async () => {
    install.mockRejectedValue(new RecordApiError('NotFoundError: template', 404))
    setup()
    fireEvent.click(create())
    expect(await screen.findByRole('alert')).toHaveTextContent('Template not found')
    expect(create()).toBeDisabled()
  })

  it('remembers a lost install when the retry finds its slugs taken', async () => {
    install.mockRejectedValueOnce(new RecordApiError('Failed to fetch', 0, 'transport'))
      .mockRejectedValueOnce(new RecordApiError('Already in use: issues, projects', 409))
    const { props, rerender } = setup()
    fireEvent.click(create())
    await screen.findByText(/No answer came back/)
    // An edit does not make the first install less likely to have worked.
    fireEvent.change(screen.getByLabelText('Name for Issues'), { target: { value: 'Tickets' } })
    fireEvent.click(create())
    await waitFor(() => expect(screen.getAllByText('This slug is already used in this organization.')).toHaveLength(2))
    rerender({ databases: ['people', 'issues', 'projects'].map(repository) })
    expect(screen.getByRole('status')).toHaveTextContent('the repositories were created')
    fireEvent.click(screen.getByRole('button', { name: 'Open repository' }))
    expect(props.onInstalled).toHaveBeenCalledWith(organizations[0], { org: 'acme', repo: 'issues' })
  })

  it('keeps looking for a lost install, for a while and on request', async () => {
    vi.useFakeTimers()
    try {
      install.mockRejectedValue(new RecordApiError('Failed to fetch', 0, 'transport'))
      const { props } = setup()
      fireEvent.click(create())
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(props.refreshRepositories).toHaveBeenCalledTimes(1)
      for (let second = 0; second < 60; second += 1) await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(props.refreshRepositories).toHaveBeenCalledTimes(11)
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      expect(props.refreshRepositories).toHaveBeenCalledTimes(12)
      await act(() => vi.advanceTimersByTimeAsync(0))
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores the Escape that cancels an IME conversion', () => {
    const { props } = setup()
    const field = screen.getByLabelText('Name for Issues')
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(field, { key: 'Escape', keyCode: 229 })
    expect(props.onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('does not claim success or failure when the answer is lost', async () => {
    install.mockRejectedValue(new RecordApiError('Failed to fetch', 0, 'transport'))
    const { props, rerender } = setup()
    fireEvent.click(create())
    expect(await screen.findByRole('alert')).toHaveTextContent('No answer came back')
    rerender({ databases: ['people', 'issues', 'projects'].map(repository) })
    expect(screen.getByRole('status')).toHaveTextContent('the repositories were created')
    fireEvent.click(screen.getByRole('button', { name: 'Open repository' }))
    expect(props.onInstalled).toHaveBeenCalledWith(organizations[0], { org: 'acme', repo: 'issues' })
    expect(install).toHaveBeenCalledOnce()
  })
})
