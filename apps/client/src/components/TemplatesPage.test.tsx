import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchRepoTemplates, type RepoTemplateCard } from '../lib/repoTemplatesApi'
import { TemplatesPage } from './TemplatesPage'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/t">{children}</a>,
}))
vi.mock('../lib/repoTemplatesApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/repoTemplatesApi')>()),
  fetchRepoTemplates: vi.fn(),
}))

const list = vi.mocked(fetchRepoTemplates)
const card = (id: string): RepoTemplateCard => ({
  id, title: `Template ${id}`, description: '', category: 'sales', repoNames: ['Deals'], revision: 1,
  updatedAt: '2026-12-01T00:00:00Z', publisher: { name: 'Acme', username: 'acme' },
})

describe('TemplatesPage', () => {
  beforeEach(() => list.mockReset())

  it('adds pages, and retries the page that failed', async () => {
    list.mockResolvedValueOnce({ featured: [], items: [card('1')], nextCursor: 'c1' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ featured: [], items: [card('2')] })
    render(<TemplatesPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Template 2')).toBeInTheDocument()
    expect(screen.getByText('Template 1')).toBeInTheDocument()
    expect(list.mock.calls.map(([query]) => query.cursor)).toEqual([undefined, 'c1', 'c1'])
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('does not let the search exceed what the API accepts', async () => {
    list.mockResolvedValue({ featured: [], items: [] })
    render(<TemplatesPage />)
    expect(await screen.findByRole('searchbox')).toHaveAttribute('maxlength', '100')
  })

  it('starts over when a new filter fails', async () => {
    list.mockResolvedValueOnce({ featured: [], items: [card('1')], nextCursor: 'c1' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ featured: [], items: [] })
    render(<TemplatesPage org="acme" />)
    await screen.findByText('Template 1')
    fireEvent.click(screen.getByRole('button', { name: 'Meetings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No templates found')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Template 1')).toBeNull())
    expect(list.mock.lastCall?.[0]).toMatchObject({ category: 'meetings', org: 'acme', cursor: undefined })
  })
})
