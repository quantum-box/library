import { useEffect, useRef, useState } from 'react'
import { Minus, Plus, RotateCcw, X } from 'lucide-react'
import { t } from '../i18n'
import { fitDiagram, type FittedDiagram } from './blocknote/fitDiagram'

type MediaPreview =
  | { type: 'image'; src: string; alt: string }
  | ({ type: 'diagram' } & FittedDiagram)

interface PreviewOffset {
  x: number
  y: number
}

interface PreviewPoint {
  x: number
  y: number
}

type PreviewGesture =
  | { type: 'pan'; point: PreviewPoint; offset: PreviewOffset }
  | {
    type: 'pinch'
    distance: number
    midpoint: PreviewPoint
    zoom: number
    offset: PreviewOffset
  }

const MAX_PREVIEW_ZOOM = 6

function clampPreviewZoom(zoom: number) {
  return Math.min(MAX_PREVIEW_ZOOM, Math.max(1, zoom))
}

function constrainPreviewOffset(offset: PreviewOffset, zoom: number, width: number, height: number) {
  const maxX = (width * (zoom - 1)) / 2
  const maxY = (height * (zoom - 1)) / 2
  return {
    x: Math.max(-maxX, Math.min(maxX, offset.x)),
    y: Math.max(-maxY, Math.min(maxY, offset.y)),
  }
}

function previewMidpoint(first: PreviewPoint, second: PreviewPoint, rect: DOMRect) {
  return {
    x: (first.x + second.x) / 2 - rect.left,
    y: (first.y + second.y) / 2 - rect.top,
  }
}

/** What a click or key press on `target` asks to see larger, if anything. */
function previewFor(target: EventTarget): MediaPreview | null {
  if (!(target instanceof Element)) return null
  const image = target.closest<HTMLImageElement>('img.bn-visual-media')
  if (image) {
    const src = image.currentSrc || image.src
    return src ? { type: 'image', src, alt: image.alt } : null
  }
  if (!target.closest('.library-diagram-expand')) {
    // Links inside a diagram, and selecting its text, keep working.
    if (!target.closest('.library-diagram-image') || target.closest('a')) return null
    if (window.getSelection()?.isCollapsed === false) return null
  }
  const svg = target.closest('.library-code-diagram')?.querySelector<SVGSVGElement>('.library-diagram-image svg')
  return svg ? { type: 'diagram', ...fitDiagram(svg) } : null
}

/**
 * The full-screen, zoomable view of a body's images and diagrams.
 *
 * It belongs to the editor rather than to the block: node views are rebuilt
 * by remote edits, which would close a dialog they own.
 */
export function useMediaPreview() {
  const [preview, setPreview] = useState<MediaPreview | null>(null)
  const [previewZoom, setPreviewZoom] = useState(1)
  const [previewOffset, setPreviewOffset] = useState<PreviewOffset>({ x: 0, y: 0 })
  const previewDialogRef = useRef<HTMLDialogElement>(null)
  const previewCloseRef = useRef<HTMLButtonElement>(null)
  const previewStageRef = useRef<HTMLDivElement>(null)
  const previewPointers = useRef(new Map<number, PreviewPoint>())
  const previewGesture = useRef<PreviewGesture | null>(null)

  useEffect(() => {
    const dialog = previewDialogRef.current
    if (preview && dialog && !dialog.open) {
      dialog.showModal()
      previewCloseRef.current?.focus()
    }
  }, [preview])

  /** Returns whether `target` belongs to something that can be enlarged. */
  const openMediaPreview = (target: EventTarget) => {
    const preview = previewFor(target)
    if (!preview) return false
    previewPointers.current.clear()
    previewGesture.current = null
    setPreviewZoom(1)
    setPreviewOffset({ x: 0, y: 0 })
    setPreview(preview)
    return true
  }

  const closePreview = () => {
    const dialog = previewDialogRef.current
    if (dialog?.open) dialog.close()
    else setPreview(null)
  }

  const zoomAt = (zoom: number, clientX?: number, clientY?: number) => {
    const stage = previewStageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    const nextZoom = clampPreviewZoom(zoom)
    if (nextZoom === 1) {
      setPreviewOffset({ x: 0, y: 0 })
    } else {
      const focusX = (clientX ?? rect.left + rect.width / 2) - rect.left
      const focusY = (clientY ?? rect.top + rect.height / 2) - rect.top
      const nextOffset = {
        x: focusX - rect.width / 2 - ((focusX - rect.width / 2 - previewOffset.x) / previewZoom) * nextZoom,
        y: focusY - rect.height / 2 - ((focusY - rect.height / 2 - previewOffset.y) / previewZoom) * nextZoom,
      }
      setPreviewOffset(constrainPreviewOffset(nextOffset, nextZoom, rect.width, rect.height))
    }
    setPreviewZoom(nextZoom)
  }

  const handlePreviewPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const stage = event.currentTarget
    stage.setPointerCapture(event.pointerId)
    const pointers = previewPointers.current
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const points = [...pointers.values()]
    if (points.length >= 2) {
      const rect = stage.getBoundingClientRect()
      previewGesture.current = {
        type: 'pinch',
        distance: Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y),
        midpoint: previewMidpoint(points[0], points[1], rect),
        zoom: previewZoom,
        offset: previewOffset,
      }
    } else {
      previewGesture.current = {
        type: 'pan',
        point: { x: event.clientX, y: event.clientY },
        offset: previewOffset,
      }
    }
  }

  const handlePreviewPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pointers = previewPointers.current
    if (!pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    const gesture = previewGesture.current
    const stage = event.currentTarget
    const rect = stage.getBoundingClientRect()
    const points = [...pointers.values()]

    if (points.length >= 2 && gesture?.type === 'pinch') {
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
      const nextZoom = clampPreviewZoom(gesture.zoom * distance / Math.max(gesture.distance, 1))
      const midpoint = previewMidpoint(points[0], points[1], rect)
      const nextOffset = nextZoom === 1
        ? { x: 0, y: 0 }
        : {
          x: midpoint.x - rect.width / 2 - ((gesture.midpoint.x - rect.width / 2 - gesture.offset.x) / gesture.zoom) * nextZoom,
          y: midpoint.y - rect.height / 2 - ((gesture.midpoint.y - rect.height / 2 - gesture.offset.y) / gesture.zoom) * nextZoom,
        }
      setPreviewZoom(nextZoom)
      setPreviewOffset(constrainPreviewOffset(nextOffset, nextZoom, rect.width, rect.height))
    } else if (points.length === 1 && gesture?.type === 'pan' && previewZoom > 1) {
      const nextOffset = {
        x: gesture.offset.x + event.clientX - gesture.point.x,
        y: gesture.offset.y + event.clientY - gesture.point.y,
      }
      setPreviewOffset(constrainPreviewOffset(nextOffset, previewZoom, rect.width, rect.height))
    }
  }

  const finishPreviewPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const stage = event.currentTarget
    const pointers = previewPointers.current
    pointers.delete(event.pointerId)
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId)
    const remaining = [...pointers.values()]
    if (remaining.length === 1) {
      previewGesture.current = {
        type: 'pan',
        point: remaining[0],
        offset: previewOffset,
      }
    } else {
      previewGesture.current = null
    }
  }

  const handlePreviewWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault()
    zoomAt(previewZoom * Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY)
  }

  const diagram = preview?.type === 'diagram'
  const label = t(diagram ? 'editor.diagramPreview' : 'editor.imagePreview')
  const closeLabel = t(diagram ? 'editor.closeDiagramPreview' : 'editor.closeImagePreview')
  // A 2D transform: a 3D one may leave an enlarged diagram blurry.
  const transform = `translate(${previewOffset.x}px, ${previewOffset.y}px) scale(${previewZoom})`

  const mediaPreview = (
    <dialog
      ref={previewDialogRef}
      className="m-0 h-dvh w-screen max-h-none max-w-none overflow-hidden border-0 bg-transparent p-0 text-white backdrop:bg-black/45 backdrop:backdrop-blur-sm"
      aria-label={label}
      onClose={() => {
        previewPointers.current.clear()
        previewGesture.current = null
        setPreview(null)
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) closePreview()
      }}
    >
      {preview && (
        <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
          <button
            type="button"
            className="absolute inset-0 z-0 h-full w-full cursor-zoom-out border-0 bg-transparent p-0"
            aria-label={closeLabel}
            onClick={closePreview}
          />
          <div
            ref={previewStageRef}
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center overflow-hidden"
            onPointerDown={handlePreviewPointerDown}
            onPointerMove={handlePreviewPointerMove}
            onPointerUp={finishPreviewPointer}
            onPointerCancel={finishPreviewPointer}
            onDoubleClick={(event) => zoomAt(previewZoom > 1 ? 1 : 2, event.clientX, event.clientY)}
            onWheel={handlePreviewWheel}
          >
            {preview.type === 'image' ? (
              <img
                src={preview.src}
                alt={preview.alt}
                draggable={false}
                className="pointer-events-auto max-h-[90dvh] max-w-[95vw] touch-none select-none object-contain"
                style={{ transform }}
              />
            ) : (
              <div
                data-testid="diagram-preview"
                className="pointer-events-auto touch-none select-none rounded bg-white p-4 text-black"
                style={{
                  // The padding (2rem in all) goes around the drawing's own shape.
                  boxSizing: 'content-box',
                  width: `min(95vw - 2rem, (90dvh - 2rem) * ${preview.ratio})`,
                  aspectRatio: preview.ratio,
                  transform,
                }}
                dangerouslySetInnerHTML={{ __html: preview.svg }}
              />
            )}
          </div>
          <div
            className="absolute right-4 top-4 z-20 flex items-center gap-1.5 rounded-full bg-black/70 p-1.5 text-sm shadow-lg"
            style={{ top: 'max(env(safe-area-inset-top), 1rem)', right: 'max(env(safe-area-inset-right), 1rem)' }}
            role="group"
            aria-label={label}
          >
            <button
              type="button"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40"
              aria-label={t('editor.zoomOutImage')}
              onClick={() => zoomAt(previewZoom - 0.5)}
              disabled={previewZoom <= 1}
            >
              <Minus size={20} />
            </button>
            <span className="min-w-12 text-center tabular-nums" aria-live="polite">{Math.round(previewZoom * 100)}%</span>
            <button
              type="button"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40"
              aria-label={t('editor.zoomInImage')}
              onClick={() => zoomAt(previewZoom + 0.5)}
              disabled={previewZoom >= MAX_PREVIEW_ZOOM}
            >
              <Plus size={20} />
            </button>
            <button
              type="button"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15"
              aria-label={t('editor.resetImageZoom')}
              onClick={() => zoomAt(1)}
            >
              <RotateCcw size={18} />
            </button>
            <button
              ref={previewCloseRef}
              type="button"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15"
              aria-label={closeLabel}
              onClick={closePreview}
            >
              <X size={20} />
            </button>
          </div>
        </div>
      )}
    </dialog>
  )

  return { openMediaPreview, mediaPreview }
}
