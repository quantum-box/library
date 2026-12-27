import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import { useMediaPreview } from './useMediaPreview'

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
    this.dispatchEvent(new Event('close'))
  }
})

const mermaid = '<svg id="library-diagram-a" width="100%" viewBox="0 0 800 200" style="max-width: 800px"><style>#library-diagram-a .node{}</style><text>Node</text><a href="#x"><text>Link</text></a></svg>'

function Body({ svg }: { svg: string }) {
  const { openMediaPreview, mediaPreview } = useMediaPreview()
  return (
    <div onClickCapture={(event) => { openMediaPreview(event.target) }}>
      <div className="library-code-diagram">
        <button type="button">Show code</button>
        <button type="button" className="library-diagram-expand">Expand</button>
        <div className="library-diagram-image" data-testid="inline" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
      {mediaPreview}
    </div>
  )
}

it('enlarges a diagram from its button, zooms it and closes', () => {
  render(<Body svg={mermaid} />)
  fireEvent.click(screen.getByText('Expand'))
  expect(screen.getByRole('dialog', { name: 'Diagram preview' })).toHaveAttribute('open')
  const enlarged = screen.getByTestId('diagram-preview')
  const svg = enlarged.querySelector('svg')!
  expect(svg.style.maxWidth).toBe('none')
  expect(svg.style.height).toBe('100%')
  // The copy is styled by its own id, and the original is left alone.
  expect(svg.id).toBe('library-diagram-enlarged')
  expect(svg.querySelector('style')?.textContent).toContain('#library-diagram-enlarged ')
  expect(screen.getByTestId('inline').querySelector('svg')?.style.maxWidth).toBe('800px')

  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  expect(enlarged.style.transform).toContain('scale(1.5)')

  fireEvent.click(screen.getAllByRole('button', { name: 'Close diagram preview' })[1])
  expect(screen.queryByTestId('diagram-preview')).toBeNull()
})

it('enlarges a diagram that is clicked, but not its links or other controls', () => {
  render(<Body svg={mermaid} />)
  fireEvent.click(screen.getByText('Link'))
  fireEvent.click(screen.getByText('Show code'))
  expect(screen.queryByTestId('diagram-preview')).toBeNull()
  fireEvent.click(screen.getByText('Node'))
  expect(screen.getByTestId('diagram-preview')).toBeInTheDocument()
})

it('keeps the proportions of a diagram with fixed sides', () => {
  render(<Body svg='<svg width="300px" height="150px" preserveAspectRatio="none" style="width:300px;height:150px"><text>Fixed</text></svg>' />)
  fireEvent.click(screen.getByText('Fixed'))
  const svg = screen.getByTestId('diagram-preview').querySelector('svg')!
  expect(svg.getAttribute('viewBox')).toBe('0 0 300 150')
  expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet')
  expect(svg.style.width).toBe('100%')
})
