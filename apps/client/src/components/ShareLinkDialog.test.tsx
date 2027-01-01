import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'

const apiMocks = vi.hoisted(() => ({
  createLibraryShareLink: vi.fn(),
  fetchLibraryShareLinks: vi.fn(),
  revokeLibraryShareLink: vi.fn(),
  fetchLibraryRepositoryProfile: vi.fn(),
  fetchOrganizationMembers: vi.fn(),
}))

vi.mock('../lib/recordsApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/recordsApi')>(),
  ...apiMocks,
}))

import { RecordApiError } from '../lib/recordsApi'
import { ShareLinkDialog } from './ShareLinkDialog'

const target = { org: 'quantum-box', repo: 'artifacts', operatorId: undefined }

const activeLink = {
  id: 'sl_01k',
  name: null,
  dataId: 'data_01k',
  createdBy: 'us_01k',
  createdAt: '2026-09-08T00:00:00Z',
  revokedAt: null,
  active: true,
}

async function renderSettled(ui: ReactElement) {
  render(ui)
  await act(async () => {})
}

function dialog() {
  return (
    <ShareLinkDialog
      org="quantum-box"
      repo="artifacts"
      dataId="data_01k"
      onClose={() => {}}
    />
  )
}

describe('ShareLinkDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.fetchLibraryRepositoryProfile.mockResolvedValue({ isPublic: false })
    apiMocks.fetchOrganizationMembers.mockResolvedValue([{ id: 'us_01k', name: 'Aoi Tanaka' }])
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    })
  })

  it('lists the links a document already has', async () => {
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([activeLink])

    await renderSettled(dialog())

    expect(apiMocks.fetchLibraryShareLinks).toHaveBeenCalledWith('data_01k', target)
    const list = screen.getByTestId('share-link-list')
    expect(list).toHaveTextContent(/Created Sep \d+, 2026.* by Aoi Tanaka/)
    expect(list).not.toHaveTextContent('sl_01k')
  })

  it('tells links apart by date when the creator cannot be named', async () => {
    apiMocks.fetchOrganizationMembers.mockRejectedValue(new Error('forbidden'))
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([{ ...activeLink, name: 'For the client' }])

    await renderSettled(dialog())

    const list = screen.getByTestId('share-link-list')
    expect(list).toHaveTextContent('For the client')
    expect(list).toHaveTextContent(/Created Sep \d+, 2026/)
    expect(list).not.toHaveTextContent('us_01k')
  })

  it('folds revoked links under a count, after the active ones', async () => {
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([
      { ...activeLink, id: 'sl_old', name: 'Old', active: false, revokedAt: '2026-09-09T00:00:00Z' },
      { ...activeLink, name: 'Current' },
    ])

    await renderSettled(dialog())

    expect(screen.getByText('Current')).toBeVisible()
    expect(screen.getByText('Old')).not.toBeVisible()
    expect(screen.getByText('1 revoked link').closest('details')).not.toHaveAttribute('open')
  })

  it('offers the public address instead of a link, and still revokes old links', async () => {
    apiMocks.fetchLibraryRepositoryProfile.mockResolvedValue({ isPublic: true })
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([activeLink])

    await renderSettled(dialog())

    const url = screen.getByTestId('share-public-url')
    expect((url as HTMLInputElement).value).toMatch(/\/public\/quantum-box\/artifacts\/data_01k$/)
    expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeEnabled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith((url as HTMLInputElement).value)
  })

  /**
   * The API stores only the token's hash, so the URL exists in the UI
   * exactly once. If creating a link did not surface it, the link would
   * be unrecoverable the moment the dialog re-rendered.
   */
  it('shows the new URL once and copies it', async () => {
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([])
    apiMocks.createLibraryShareLink.mockResolvedValue({
      ...activeLink,
      token: 'shr_secret',
      url: 'https://planetlibrary.example/s/shr_secret',
    })

    await renderSettled(dialog())
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([activeLink])
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create link' }))
    })

    expect(screen.getByTestId('share-link-url')).toHaveValue(
      'https://planetlibrary.example/s/shr_secret'
    )
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      'https://planetlibrary.example/s/shr_secret'
    )
  })

  it('revokes a link and reloads the list', async () => {
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([activeLink])
    apiMocks.revokeLibraryShareLink.mockResolvedValue({
      ...activeLink,
      active: false,
      revokedAt: '2026-09-08T01:00:00Z',
    })

    await renderSettled(dialog())
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([
      { ...activeLink, active: false, revokedAt: '2026-09-08T01:00:00Z' },
    ])
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    })

    expect(apiMocks.revokeLibraryShareLink).toHaveBeenCalledWith('sl_01k', target)
    expect(screen.getByTestId('share-link-list')).toHaveTextContent('1 revoked link')
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull()
  })

  /**
   * `RecordApiError` always carries a hard-coded English sentence, so a
   * dialog that surfaced it would show implementation text in every
   * locale. The refusal for a public repository is the one failure that
   * gets its own message, because it is the one the user can act on.
   */
  it('reports failures through the catalog, and names the public-repo refusal', async () => {
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([])
    apiMocks.createLibraryShareLink.mockRejectedValueOnce(
      new RecordApiError('Library share link creation failed: 400', 400)
    )

    await renderSettled(dialog())
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create link' }))
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This repository is public. Share its public page instead of a link.'
    )

    apiMocks.createLibraryShareLink.mockRejectedValueOnce(
      new RecordApiError('Library share link creation failed: 403', 403)
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create link' }))
    })
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Could not create the share link')
    expect(alert.textContent).not.toContain('403')
  })

  /**
   * A refused clipboard (an insecure origin, a denied permission) must
   * not swallow the link the user just minted.
   */
  it('keeps the URL visible when the clipboard refuses', async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    })
    apiMocks.fetchLibraryShareLinks.mockResolvedValue([])
    apiMocks.createLibraryShareLink.mockResolvedValue({
      ...activeLink,
      token: 'shr_secret',
      url: 'https://planetlibrary.example/s/shr_secret',
    })

    await renderSettled(dialog())
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create link' }))
    })

    expect(screen.getByTestId('share-link-url')).toHaveValue(
      'https://planetlibrary.example/s/shr_secret'
    )
  })
})
