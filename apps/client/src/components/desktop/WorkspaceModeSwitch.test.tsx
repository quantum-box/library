import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceModeSwitch } from './WorkspaceModeSwitch'

const supportsLocalWorkspace = vi.fn()

vi.mock('../../lib/desktop/localWorkspace', () => ({
  supportsLocalWorkspace: () => supportsLocalWorkspace(),
}))

beforeEach(() => {
  supportsLocalWorkspace.mockReset()
})

describe('WorkspaceModeSwitch', () => {
  it('links the cloud and local workspaces in the desktop app', () => {
    supportsLocalWorkspace.mockReturnValue(true)
    render(<WorkspaceModeSwitch current="cloud" />)

    const cloud = screen.getByTestId('workspace-mode-cloud')
    const local = screen.getByTestId('workspace-mode-local')
    expect(cloud).toHaveAttribute('href', '/home')
    expect(cloud).toHaveAttribute('aria-current', 'page')
    expect(local).toHaveAttribute('href', '/local')
    expect(local).not.toHaveAttribute('aria-current')
  })

  it('renders nothing outside the desktop app', () => {
    supportsLocalWorkspace.mockReturnValue(false)
    const { container } = render(<WorkspaceModeSwitch current="cloud" />)
    expect(container).toBeEmptyDOMElement()
  })
})
