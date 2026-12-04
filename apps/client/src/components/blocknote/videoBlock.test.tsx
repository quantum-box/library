import { BlockNoteEditor } from '@blocknote/core'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { recordBodySchema } from './schema'

it.each([true, false])('changes each video’s playback speed independently (editable: %s)', async (editable) => {
  const url = 'https://example.com/video.mp4'
  const editor = BlockNoteEditor.create({
    schema: recordBodySchema,
    initialContent: [
      { type: 'video', props: { url, caption: 'Video caption' } },
      { type: 'video', props: { url } },
      { type: 'video', props: { url, showPreview: false } },
      { type: 'video' },
    ],
  })
  const host = document.createElement('div')
  document.body.append(host)
  try {
    await act(async () => {
      editor.mount(host)
      editor.isEditable = editable
    })
    const groups = within(host).getAllByRole('group', { name: 'Playback speed' })
    expect(groups).toHaveLength(2)
    expect(within(host).getByText('Video caption')).toBeInTheDocument()
    const [firstVideo, secondVideo] = host.querySelectorAll('video')
    const firstSpeed = within(groups[0])
    const originalDocument = JSON.stringify(editor.document)

    expect(firstSpeed.getByRole('button', { name: '1×', pressed: true })).toBeInTheDocument()
    fireEvent.click(firstSpeed.getByRole('button', { name: '1.5×' }))
    expect(firstVideo.playbackRate).toBe(1.5)
    expect(secondVideo.playbackRate).toBe(1)
    await waitFor(() => expect(firstSpeed.getByRole('button', { name: '1.5×', pressed: true })).toBeInTheDocument())

    firstVideo.playbackRate = 0.25
    await waitFor(() => expect(firstSpeed.getByRole('button', { name: '0.25×', pressed: true })).toBeInTheDocument())
    fireEvent.click(firstSpeed.getByRole('button', { name: '1×' }))
    expect(firstVideo.playbackRate).toBe(1)
    expect(JSON.stringify(editor.document)).toBe(originalDocument)
    expect(editor.blocksToHTMLLossy(editor.document)).not.toContain('Playback speed')
  } finally {
    await act(async () => { editor.unmount(); await Promise.resolve() })
    host.remove()
  }
})
