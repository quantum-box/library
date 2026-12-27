import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { RepositoryHeader } from './RepositoryHeader'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))
vi.mock('./DataLink', () => ({
  DataLink: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))
vi.mock('./public/PublicDocsActions', () => ({ PublicDocsActions: () => null }))

const labels = () => [...screen.getByTestId('repository-tabs').children].map((tab) => tab.textContent)

describe('RepositoryHeader', () => {
  it.each(['overview', 'data', 'properties', 'api', 'settings'] as const)(
    'lists the sections in one order and marks %s as the open one',
    (active) => {
      render(<RepositoryHeader organization="team" repository="docs" active={active} />)

      expect(labels()).toEqual(['Overview', 'Data', 'Properties', 'API', 'Settings'])
      const tabs = within(screen.getByTestId('repository-tabs'))
      expect(tabs.getAllByRole('link')).toHaveLength(4)
      expect(screen.getByRole('banner')).toHaveTextContent('team/docs')
    },
  )

  it('leaves out the sections an external repository does not have', () => {
    render(<RepositoryHeader organization="team" repository="docs" active="api" externalRepository />)

    expect(labels()).toEqual(['Overview', 'API', 'Settings'])
  })
})
