import { useEffect, useId, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { useI18n } from '../../i18n'

import { diagramLanguage } from './diagramLanguage'
import { cachedDiagram, renderDiagram, withDiagramId } from './diagramRenderer'

/** Start rendering a little before a diagram scrolls into view. */
const NEAR_VIEWPORT = '600px 0px'
/** Avoid a request/render on every keystroke. */
const EDIT_DEBOUNCE_MS = 350

export function DiagramPreview({
  language,
  source,
  defaultSourceVisible = true,
  onSourceVisibilityChange,
}: {
  language: string
  source: string
  defaultSourceVisible?: boolean
  onSourceVisibilityChange?: (visible: boolean) => void
}) {
  const { t } = useI18n()
  const kind = diagramLanguage(language)
  const container = useRef<HTMLDivElement>(null)
  // The last diagram this preview rendered, kept on screen while an edit
  // renders its replacement.
  const [shown, setShown] = useState<{ kind: string; key: string; svg: string } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  // Mermaid scopes styles and arrowhead markers by element id; this one is
  // unique to the preview even when the same diagram is on the page twice.
  const diagramId = `library-diagram-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  // A rebuilt block shows what it showed before at once, without a
  // "loading" flash or a layout jump.
  const key = `${kind}\n${source}`
  const cached = kind && source.trim() ? cachedDiagram(kind, source) : undefined
  // Hold on to what is on screen: the shared cache may evict it later.
  if (kind && cached !== undefined && (shown?.key !== key || shown.svg !== cached)) {
    setShown({ kind, key, svg: cached })
  }
  const svg = cached ?? (shown && shown.kind === kind ? shown.svg : '')
  const failed = cached === undefined && failedKey === key
  const [sourceVisible, setSourceVisible] = useState(defaultSourceVisible)
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined')
  // The source this preview was mounted with renders without the edit debounce.
  const mountedSource = useRef(source)

  useEffect(() => {
    if (nearViewport) return
    const element = container.current
    if (!element) return
    // Phones cannot afford to render every diagram of a long page at once.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setNearViewport(true)
        observer.disconnect()
      }
    }, { rootMargin: NEAR_VIEWPORT })
    observer.observe(element)
    return () => observer.disconnect()
    // `kind` decides whether the container exists at all.
  }, [kind, nearViewport])

  useEffect(() => {
    if (!kind || !source.trim() || !nearViewport) return
    if (cachedDiagram(kind, source) !== undefined) return
    const controller = new AbortController()
    const render = () => {
      renderDiagram(kind, source, controller.signal).then(
        (result) => { if (!controller.signal.aborted) setShown({ kind, key: `${kind}\n${source}`, svg: result }) },
        () => {
          // Only this preview leaving is not a failure; a render that timed
          // out or was dropped must not stay "loading".
          if (controller.signal.aborted) return
          setShown(null)
          setFailedKey(`${kind}\n${source}`)
        },
      )
    }
    if (source === mountedSource.current) {
      render()
      return () => controller.abort()
    }
    // While editing, keep the previous diagram until the new one is ready.
    const timer = window.setTimeout(render, EDIT_DEBOUNCE_MS)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [kind, nearViewport, source])

  if (!kind) return null
  const drawn = Boolean(source.trim() && svg && !failed)
  return (
    <div ref={container} contentEditable={false} className="library-code-diagram overflow-auto rounded border border-border bg-white p-4 text-black">
      {(onSourceVisibilityChange || drawn) && (
        <div className="mb-2 flex items-center justify-end gap-1">
          {onSourceVisibilityChange && (
            <button
              type="button"
              className="rounded px-2 py-1 text-sm text-gray-600 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2"
              aria-expanded={sourceVisible}
              onClick={() => {
                const visible = !sourceVisible
                setSourceVisible(visible)
                onSourceVisibilityChange(visible)
              }}
            >
              {t(sourceVisible ? 'editor.diagramOnly' : 'editor.diagramShowCode')}
            </button>
          )}
          {/* The editor around the block opens the enlarged view: see useMediaPreview. */}
          {drawn && (
            <button
              type="button"
              className="library-diagram-expand rounded p-1.5 text-gray-600 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2"
              aria-label={t('editor.zoomDiagram')}
              title={t('editor.zoomDiagram')}
              aria-haspopup="dialog"
            >
              <Maximize2 size={16} />
            </button>
          )}
        </div>
      )}
      {source.trim() && (
        failed ? <p role="status">{t('editor.diagramFailed')}</p>
          : svg ? <div className="library-diagram-image" dangerouslySetInnerHTML={{ __html: withDiagramId(svg, diagramId) }} />
            : <p role="status">{t('editor.diagramLoading')}</p>
      )}
    </div>
  )
}
