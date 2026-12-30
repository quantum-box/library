import { useCallback, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { columnWidth, type LibraryTableLayout } from '../libraryTable/tableLayout'
import type { LibraryRelationRecordLoader } from '../libraryTable/relationRecords'
import type { LibraryProperty } from '../recordsApi'

export interface TimelineColumnOptions {
  properties: LibraryProperty[]
  showUpdatedAt: boolean
  layout: LibraryTableLayout
  relationLoader?: LibraryRelationRecordLoader
  onResize: (id: string, width?: number) => void
}

export type TimelineColumns = ReturnType<typeof useTimelineColumns>

export function useTimelineColumns(viewport: number, mobile: boolean, options?: TimelineColumnOptions) {
  const [preview, setPreview] = useState<{ id: string; width: number } | null>(null)
  const [localWidth, setLocalWidth] = useState<number>()
  const { properties, layout, showUpdatedAt } = options ?? {}
  // A shared layout may come from a much larger display. Keep at least
  // a third of a narrow screen for dates, and room for one complete field.
  const limit = viewport ? viewport - Math.min(288, Math.round(viewport / 3)) : 1024
  const minName = 112
  // Even on a 320px screen, leave two keyboard steps between the stops.
  const maxName = Math.max(minName + 16, limit - (properties?.length || showUpdatedAt ? 120 : 0))
  const preferred = preview?.id === 'name' ? preview.width : layout ? layout.widths.name : localWidth
  const nameWidth = Math.min(maxName, Math.max(minName, preferred ?? (mobile ? 144 : 252)))
  const maxField = Math.max(80, Math.min(640, limit - nameWidth))
  const fields = useMemo(() => {
    if (!layout || !properties) return []
    const columns: (LibraryProperty | 'updatedAt')[] = [...properties]
    if (showUpdatedAt) columns.push('updatedAt')
    return columns.map((column) => {
      const property = column === 'updatedAt' ? undefined : column
      const id = property?.id ?? 'updatedAt'
      const width = preview?.id === id ? preview.width : columnWidth(layout, column)
      return { id, property, width: Math.max(80, Math.min(maxField, width)) }
    })
  }, [layout, maxField, properties, showUpdatedAt, preview])
  const fieldWidth = fields.reduce((sum, field) => sum + field.width, 0)
  const windowWidth = Math.min(Math.max(80, limit - nameWidth), fieldWidth)
  const labelWidth = nameWidth + windowWidth
  const overflow = fieldWidth - windowWidth

  // The header and each row share a horizontal position. The calendar
  // keeps its own scroll position and the name stays pinned on the left.
  const offset = useRef(0)
  const strips = useRef(new Set<HTMLDivElement>())
  // Browsers round scrollLeft to physical pixels at fractional page zoom.
  // Keep the shared offset in the same CSS pixels as the column widths.
  const sync = useCallback((left: number) => {
    offset.current = left
    strips.current.forEach((strip) => {
      if (Math.round(strip.scrollLeft) !== left) strip.scrollLeft = left
    })
  }, [])
  const scroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const left = Math.max(0, Math.min(overflow, Math.round(event.currentTarget.scrollLeft)))
    if (left !== offset.current) sync(left)
    return left
  }, [overflow, sync])
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    const mounted = strips.current
    mounted.add(element)
    element.scrollLeft = offset.current
    return () => { mounted.delete(element) }
  }, [])
  const lastFields = useRef(fields)
  useLayoutEffect(() => {
    let left = Math.min(offset.current, overflow)
    // Bring a newly enabled property into view even on a phone.
    const added = fields.find((field) => !lastFields.current.some((old) => old.id === field.id))
    if (added) {
      const start = fields.slice(0, fields.indexOf(added)).reduce((sum, field) => sum + field.width, 0)
      left = Math.min(start, Math.max(left, start + added.width - windowWidth))
    }
    lastFields.current = fields
    if (left !== offset.current) sync(left)
  }, [fields, overflow, windowWidth, sync])

  function step(direction: number) {
    let start = 0
    for (const field of fields) {
      const end = start + field.width
      if (direction < 0 && start < offset.current && end >= offset.current) return sync(start)
      if (direction > 0 && end > offset.current + windowWidth) return sync(end - windowWidth)
      start = end
    }
  }

  function resize(id: string, width?: number) {
    setPreview(null)
    if (!options) setLocalWidth(width)
    else if (width !== options.layout.widths[id]) options.onResize(id, width)
  }

  return { fields, nameWidth, minName, maxName, maxField, labelWidth, overflow, step, attach, scroll, resize, setPreview }
}
