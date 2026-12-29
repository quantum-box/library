import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrganizationPicker } from './OrganizationPicker'

vi.mock('../lib/auth', () => ({ loadStoredAuthIdentity: () => ({ username: 'taro' }) }))

vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})
Element.prototype.scrollIntoView = vi.fn()

const team = { id: 'org-1', label: 'quantum-box', platformTenantId: 'tn_1' }
const personal = { id: 'org-2', label: 'us_123', platformTenantId: 'tn_2', isPersonalSpace: true }
const props = {
  organizations: [team, personal],
  selectedOrganizationId: null as string | null,
  loading: false,
  creatingPersonalSpace: false,
  personalSpaceError: null as string | null,
  onSelect: vi.fn(),
  onCreatePersonalSpace: vi.fn(),
  onAddOrganization: vi.fn(),
}

describe('OrganizationPicker', () => {
  beforeEach(() => vi.clearAllMocks())

  it('names the personal space by the username and lists it first', () => {
    render(<OrganizationPicker {...props} selectedOrganizationId="org-2" />)
    expect(screen.getByTestId('organization-picker')).toHaveTextContent('Personal space · taro')

    fireEvent.click(screen.getByTestId('organization-picker'))
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Personal space · taro', 'quantum-box', 'All organizations', 'Add organization',
    ])
    fireEvent.click(screen.getByRole('option', { name: 'All organizations' }))
    expect(props.onSelect).toHaveBeenCalledWith(null)
  })

  it('offers to create a personal space only while there is none', () => {
    render(<OrganizationPicker {...props} organizations={[team]} />)
    fireEvent.click(screen.getByTestId('organization-picker'))
    fireEvent.click(screen.getByRole('option', { name: 'Create personal space' }))
    expect(props.onCreatePersonalSpace).toHaveBeenCalledOnce()
  })

  it('shows both ways to start when there is no organization', () => {
    const { rerender } = render(<OrganizationPicker {...props} organizations={[]} loading />)
    expect(screen.getByTestId('organization-picker')).toBeDisabled()

    rerender(<OrganizationPicker {...props} organizations={[]} personalSpaceError="offline" />)
    fireEvent.click(screen.getByRole('button', { name: 'Create personal space' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add organization' }))
    expect(props.onCreatePersonalSpace).toHaveBeenCalledOnce()
    expect(props.onAddOrganization).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert')).toHaveTextContent('offline')
  })
})
