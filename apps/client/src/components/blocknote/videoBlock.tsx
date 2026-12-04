import { createVideoBlockSpec } from '@blocknote/core'
import { createRoot } from 'react-dom/client'
import { VideoPlaybackSpeed } from './VideoPlaybackSpeed'

export function createRecordVideoBlockSpec() {
  const spec = createVideoBlockSpec()
  return {
    ...spec,
    implementation: {
      ...spec.implementation,
      render(
        this: ThisParameterType<typeof spec.implementation.render>,
        ...args: Parameters<typeof spec.implementation.render>
      ) {
        const view = spec.implementation.render.call(this, ...args)
        if (this.renderType !== 'nodeView') return view

        const video = view.dom.querySelector('video')
        const preview = video?.parentElement
        if (!video || !preview) return view

        const controls = document.createElement('div')
        controls.contentEditable = 'false'
        preview.after(controls)
        const root = createRoot(controls)
        root.render(<VideoPlaybackSpeed video={video} />)

        return {
          ...view,
          stopEvent: (event: Event) => event.target instanceof Node && controls.contains(event.target),
          destroy() {
            queueMicrotask(() => root.unmount())
            view.destroy?.()
          },
        }
      },
    },
  }
}
