import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseRecord } from '../data/mock'
import { appKitConfig } from '../app/kitConfig'
import { CommandPalette } from './CommandPalette'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  scrollIntoView: vi.fn(),
  records: [] as DatabaseRecord[],
  databases: [] as { id: string; label: string; orgUsername?: string; repoUsername?: string }[],
  location: { pathname: '/home', search: {} as Record<string, unknown> },
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useRouterState: ({ select }: { select: (state: { location: typeof mocks.location }) => unknown }) =>
    select({ location: mocks.location }),
}))

vi.mock('../contexts/RecordsContext', () => ({
  useDatabaseRecords: () => ({ records: mocks.records }),
}))

vi.mock('../contexts/DatabasesContext', () => ({
  useWorkspaceDatabases: () => ({ databases: mocks.databases }),
}))

describe('CommandPalette', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    appKitConfig.chat.stream.mode = 'mock'
  })

  beforeEach(() => {
    vi.clearAllMocks()
    appKitConfig.chat.stream.mode = 'backend'
    mocks.records = []
    mocks.databases = []
    mocks.location = { pathname: '/home', search: {} }
    mocks.navigate.mockResolvedValue(undefined)
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: mocks.scrollIntoView,
    })
  })

  it('implements active-descendant combobox navigation without tabbing into options', async () => {
    const onClose = vi.fn()
    render(<CommandPalette open onClose={onClose} />)

    const input = screen.getByRole('combobox', { name: 'Search Library' })
    const listbox = screen.getByRole('listbox', { name: 'Search results' })
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(input).toHaveAttribute('aria-autocomplete', 'list')
    expect(input).toHaveAttribute('aria-controls', 'command-palette-results')
    expect(input).toHaveAttribute('aria-activedescendant', 'command-nav-home')
    within(listbox).getAllByRole('option').forEach((option) => {
      expect(option).toHaveAttribute('tabindex', '-1')
    })

    await waitFor(() => expect(mocks.scrollIntoView).toHaveBeenCalled())
    mocks.scrollIntoView.mockClear()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input).toHaveAttribute('aria-activedescendant', 'command-nav-chat')
    expect(within(listbox).getAllByRole('option')).toHaveLength(4)
    await waitFor(() => expect(mocks.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }))

    fireEvent.keyDown(input, { key: 'End' })
    expect(input).toHaveAttribute('aria-activedescendant', 'command-nav-sync')
    fireEvent.keyDown(input, { key: 'Home' })
    expect(input).toHaveAttribute('aria-activedescendant', 'command-nav-home')

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/chat' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('leaves demo chat out while keeping the other destinations', () => {
    appKitConfig.chat.stream.mode = 'mock'
    render(<CommandPalette open onClose={vi.fn()} />)

    expect(screen.queryByRole('option', { name: /Ask Library/ })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Home/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Sync status/ })).toBeInTheDocument()
  })

  it('leaves sync diagnostics out of a production build', () => {
    vi.stubEnv('PROD', true)
    render(<CommandPalette open onClose={vi.fn()} />)

    expect(screen.queryByRole('option', { name: /Sync status/ })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: /Ask Library/ })).toBeInTheDocument()
  })

  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229 after WebKit ends the composition', { keyCode: 229 }],
  ])('leaves keys to the IME while converting (%s)', (_, composing) => {
    const onClose = vi.fn()
    render(<CommandPalette open onClose={onClose} />)
    const input = screen.getByRole('combobox', { name: 'Search Library' })

    fireEvent.keyDown(input, { key: 'ArrowDown', ...composing })
    expect(input).toHaveAttribute('aria-activedescendant', 'command-nav-home')
    fireEvent.keyDown(input, { key: 'Enter', ...composing })
    expect(mocks.navigate).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Escape', ...composing })
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/home' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('offers database views only inside a repository data page', () => {
    mocks.location = { pathname: '/quantum-box/photon-core/data', search: {} }
    render(<CommandPalette open onClose={vi.fn()} />)

    fireEvent.click(screen.getByRole('option', { name: /Board/ }))

    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/$organization/$repository/data',
      params: { organization: 'quantum-box', repository: 'photon-core' },
      search: { view: 'board' },
      replace: undefined,
    })
  })

  it('removes the active descendant and announces an empty result set', () => {
    render(<CommandPalette open onClose={vi.fn()} />)
    const input = screen.getByRole('combobox', { name: 'Search Library' })

    fireEvent.change(input, { target: { value: 'definitely-no-command-matches' } })

    expect(input).not.toHaveAttribute('aria-activedescendant')
    expect(screen.getByRole('status')).toHaveTextContent('No matches')
  })

  it('opens data by its canonical API id while displaying its identifier', () => {
    mocks.records = [{
      id: 'data-42-uuid',
      identifier: 'DATA-42',
      title: 'Canonical record',
      status: 'todo',
      priority: 'none',
      assignee: null,
      labels: [],
      project: 'photon-core',
      createdAt: '2026-07-17T00:00:00.000Z',
      updatedAt: '2026-07-17T00:00:00.000Z',
      description: '',
    }]
    const onClose = vi.fn()
    render(<CommandPalette open onClose={onClose} />)

    const input = screen.getByRole('combobox', { name: 'Search Library' })
    fireEvent.change(input, { target: { value: 'DATA-42' } })
    expect(screen.getByText('DATA-42 · photon-core')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /Canonical record/ }))

    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/databases/$recordId',
      params: { recordId: 'data-42-uuid' },
      search: { database: undefined },
      replace: undefined,
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
