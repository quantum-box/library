import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseRecord } from '../data/mock'
import { PX_PER_DAY } from '../lib/databaseViews/timelineLayout'
import type { DatabaseViewTimelineSettings } from '../lib/databaseViews/types'
import { TimelineView } from './TimelineView'

const settings: DatabaseViewTimelineSettings = { startField: 'createdAt', scale: 'day' }

function record(id: string, createdAt: string, updatedAt: string): DatabaseRecord {
  return {
    id,
    identifier: `DATA-${id}`,
    title: `Record ${id}`,
    status: 'todo',
    priority: 'none',
    assignee: null,
    labels: [],
    project: 'Test',
    createdAt,
    updatedAt,
    description: '',
  }
}

const early = record('early', '2026-03-03T00:00:00.000Z', '2026-03-04T00:00:00.000Z')
const late = record('late', '2026-03-06T00:00:00.000Z', '2026-03-06T00:00:00.000Z')

function ZoomableTimeline() {
  const [view, setView] = useState<DatabaseViewTimelineSettings>({ startField: 'updatedAt', scale: 'week' })
  return <TimelineView records={[early]} selectedRecordId={null} onSelectRecord={() => undefined}
    settings={view} onSettingsChange={setView} />
}

function gesture(element: HTMLElement, type: string, scale: number) {
  return fireEvent(element, Object.assign(new Event(type, { cancelable: true, bubbles: true }), { scale }))
}

// jsdom does not lay out percentages. Resolve the bar against the calendar
// portion of the canvas, excluding the sticky column.
function barWidth() {
  const bar = screen.getByTestId('timeline-bar-early')
  const canvas = screen.getByTestId('timeline-scroller').firstElementChild as HTMLElement
  const label = screen.getByTestId('timeline-row-early').firstElementChild as HTMLElement
  return parseFloat(bar.style.width) / 100 * (parseFloat(canvas.style.width) - parseFloat(label.style.width))
}
const frame = () => act(() => { vi.advanceTimersToNextFrame() })

afterEach(() => { vi.useRealTimers() })

describe('TimelineView', () => {
  it('resizes and resets the pinned column without changing bar length, zoom or selection', () => {
    const select = vi.fn()
    const change = vi.fn()
    render(<TimelineView records={[early, late]} selectedRecordId={null} onSelectRecord={select}
      settings={settings} onSettingsChange={change} />)
    const grip = screen.getByRole('separator', { name: 'Resize Name' })
    const initial = Number(grip.getAttribute('aria-valuenow'))
    fireEvent.keyDown(grip, { key: 'ArrowRight', shiftKey: true })
    expect(grip).toHaveAttribute('aria-valuenow', String(initial + 32))
    for (const row of screen.getAllByTestId(/^timeline-row-/)) {
      expect(row.firstElementChild).toHaveStyle({ width: `${initial + 32}px` })
    }
    fireEvent.keyDown(grip, { key: 'Home' })
    expect(grip).toHaveAttribute('aria-valuenow', grip.getAttribute('aria-valuemin'))
    fireEvent.keyDown(grip, { key: 'ArrowLeft' })
    expect(grip).toHaveAttribute('aria-valuenow', grip.getAttribute('aria-valuemin'))
    expect(barWidth()).toBe(2 * PX_PER_DAY.day)
    fireEvent.doubleClick(grip)
    expect(grip).toHaveAttribute('aria-valuenow', String(initial))
    expect(change).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
  })

  it('cancels a pending column drag when a pinch takes over', () => {
    render(<ZoomableTimeline />)
    const track = screen.getByTestId('timeline-scroller')
    const grip = screen.getByRole('separator', { name: 'Resize Name' })
    const initial = Number(grip.getAttribute('aria-valuenow'))
    grip.setPointerCapture = vi.fn()
    const point = { button: 0, isPrimary: true, pointerId: 1, clientX: initial }
    fireEvent.pointerDown(grip, point)
    fireEvent.pointerMove(grip, { ...point, clientX: initial + 60 })
    expect(grip).toHaveAttribute('aria-valuenow', String(initial + 60))
    gesture(track, 'gesturestart', 1)
    gesture(track, 'gesturechange', 1.3)
    gesture(track, 'gestureend', 1.3)
    fireEvent.pointerUp(grip, { ...point, clientX: initial + 60 })
    expect(grip).toHaveAttribute('aria-valuenow', String(initial))
    expect(barWidth()).toBeCloseTo(PX_PER_DAY.week * 1.3)
  })

  it('lays bars out on a shared axis, earliest first', () => {
    render(
      <TimelineView
        records={[late, early]}
        selectedRecordId={null}
        onSelectRecord={() => undefined}
        settings={settings}
      />
    )

    const rows = screen.getAllByTestId(/^timeline-row-/)
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      'timeline-row-early',
      'timeline-row-late',
    ])

    expect(screen.getByTestId('timeline-bar-early')).toHaveStyle({ left: '0%', width: '50%' })
    expect(screen.getByTestId('timeline-bar-late')).toHaveStyle({ left: '75%', width: '25%' })
    expect(barWidth()).toBe(2 * PX_PER_DAY.day)
  })

  it('keeps the given order when the view is explicitly sorted', () => {
    render(
      <TimelineView
        records={[late, early]}
        selectedRecordId={null}
        onSelectRecord={() => undefined}
        settings={settings}
        preserveOrder
      />
    )

    expect(
      screen.getAllByTestId(/^timeline-row-/).map((row) => row.dataset.testid)
    ).toEqual(['timeline-row-late', 'timeline-row-early'])
  })

  it('selects a record from its bar', () => {
    const onSelectRecord = vi.fn()
    render(
      <TimelineView
        records={[early]}
        selectedRecordId={null}
        onSelectRecord={onSelectRecord}
        settings={settings}
      />
    )

    screen.getByTestId('timeline-bar-early').click()

    expect(onSelectRecord).toHaveBeenCalledWith(early)
  })

  it('changes zoom without touching the rest of the view settings', () => {
    const onSettingsChange = vi.fn()
    render(
      <TimelineView
        records={[early]}
        selectedRecordId={null}
        onSelectRecord={() => undefined}
        settings={settings}
        onSettingsChange={onSettingsChange}
      />
    )

    screen.getByTestId('timeline-scale-month').click()

    expect(onSettingsChange).toHaveBeenCalledWith({ startField: 'createdAt', scale: 'month' })
  })

  it('interpolates wheel input and accepts more deltas in either direction during a burst', () => {
    vi.useFakeTimers()
    render(<ZoomableTimeline />)
    const track = screen.getByTestId('timeline-scroller')
    const wheel = (deltaY: number) => fireEvent.wheel(track, { ctrlKey: true, deltaY })
    expect(fireEvent.wheel(track, { deltaY: 120 })).toBe(true)
    expect(fireEvent.wheel(track, { ctrlKey: true, deltaX: 120 })).toBe(true)
    expect(wheel(-50)).toBe(false)
    frame()
    const first = barWidth()
    expect(first).toBeGreaterThan(PX_PER_DAY.week)
    expect(first).toBeLessThan(PX_PER_DAY.week * Math.exp(0.5))
    wheel(-50)
    frame()
    expect(barWidth()).toBeGreaterThan(first)
    act(() => vi.advanceTimersByTime(300))
    expect(barWidth()).toBeCloseTo(PX_PER_DAY.week * Math.E)
    expect(screen.getByTestId('timeline-scale-day')).toHaveAttribute('aria-pressed', 'true')
    wheel(20)
    wheel(-10)
    act(() => vi.advanceTimersByTime(300))
    expect(barWidth()).toBeCloseTo(PX_PER_DAY.week * Math.exp(0.9))
  })

  it('keeps the exact WebKit magnification on release and permits reversing within one pinch', () => {
    vi.useFakeTimers()
    render(<ZoomableTimeline />)
    const track = screen.getByTestId('timeline-scroller')
    expect(gesture(track, 'gesturestart', 1)).toBe(false)
    expect(gesture(track, 'gesturechange', 1.04)).toBe(false)
    frame()
    expect(barWidth()).toBeCloseTo(17.68)
    gesture(track, 'gesturechange', 3)
    frame()
    expect(barWidth()).toBeCloseTo(51)
    expect(screen.getByTestId('timeline-scale-day')).toHaveAttribute('aria-pressed', 'true')
    gesture(track, 'gesturechange', 1.8)
    gesture(track, 'gestureend', 1.8)
    expect(barWidth()).toBeCloseTo(30.6)
    expect(screen.getByTestId('timeline-scale-week')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByTestId('timeline-scale-week'))
    expect(barWidth()).toBe(PX_PER_DAY.week)
  })

  it('uses the two-finger distance even when Safari sends overlapping gesture events', () => {
    vi.useFakeTimers()
    render(<ZoomableTimeline />)
    const track = screen.getByTestId('timeline-scroller')
    const points = (...ys: number[]) => ({ touches: ys.map((clientY) => ({ clientX: 350, clientY })) })
    expect(fireEvent.touchStart(track, points(120))).toBe(true)
    expect(fireEvent.touchMove(track, points(140))).toBe(true)
    expect(fireEvent.touchStart(track, points(140, 240))).toBe(false)
    gesture(track, 'gesturestart', 1)
    gesture(track, 'gesturechange', 1.5)
    fireEvent.touchMove(track, points(150, 250))
    frame()
    expect(barWidth()).toBe(PX_PER_DAY.week)
    fireEvent.touchMove(track, points(160, 220))
    frame()
    expect(barWidth()).toBeCloseTo(10.2)
    fireEvent.touchMove(track, points(170, 210))
    fireEvent.touchEnd(track, points())
    gesture(track, 'gestureend', 1.5)
    expect(screen.getByTestId('timeline-scale-month')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.touchStart(track, points(140, 240))
    fireEvent.touchCancel(track, points())
    fireEvent.touchMove(track, points(100, 300))
    frame()
    expect(screen.getByTestId('timeline-scale-month')).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps ticks stable near a boundary and commits only the final interval', () => {
    vi.useFakeTimers()
    const onSettingsChange = vi.fn()
    render(<TimelineView records={[early]} selectedRecordId={null} onSelectRecord={vi.fn()}
      settings={settings} onSettingsChange={onSettingsChange} />)
    const track = screen.getByTestId('timeline-scroller')
    gesture(track, 'gesturestart', 1)
    for (const [width, scale] of [[39.5, 'day'], [38, 'week'], [40.5, 'week'], [8, 'month'], [8.9, 'month'], [11, 'week']] as const) {
      gesture(track, 'gesturechange', width / PX_PER_DAY.day)
      frame()
      expect(screen.getByTestId(`timeline-scale-${scale}`)).toHaveAttribute('aria-pressed', 'true')
      expect(barWidth()).toBeCloseTo(width * 2)
      expect(onSettingsChange).not.toHaveBeenCalled()
    }
    gesture(track, 'gestureend', 11 / PX_PER_DAY.day)
    expect(onSettingsChange).toHaveBeenCalledExactlyOnceWith({ ...settings, scale: 'week' })
  })

  it('clamps continuous zoom and lets a preset interrupt wheel animation', () => {
    vi.useFakeTimers()
    render(<ZoomableTimeline />)
    const track = screen.getByTestId('timeline-scroller')
    gesture(track, 'gesturestart', 1)
    gesture(track, 'gesturechange', 10)
    gesture(track, 'gestureend', 10)
    expect(barWidth()).toBe(128)
    expect(fireEvent.wheel(track, { ctrlKey: true, deltaY: -100 })).toBe(false)
    frame()
    expect(barWidth()).toBe(128)
    fireEvent.wheel(track, { ctrlKey: true, deltaY: 200 })
    frame()
    const month = screen.getByTestId('timeline-scale-month')
    fireEvent.pointerDown(month)
    fireEvent.click(month)
    act(() => vi.advanceTimersByTime(400))
    expect(month).toHaveAttribute('aria-pressed', 'true')
  })

  it('does not take over zoom when scale controls are disabled or there is no time axis', () => {
    const onSettingsChange = vi.fn()
    const props = { selectedRecordId: null, onSelectRecord: vi.fn(), settings }
    const { rerender } = render(<TimelineView {...props} records={[early]} />)
    const track = screen.getByTestId('timeline-scroller')
    expect(fireEvent.wheel(track, { ctrlKey: true, deltaY: 100 })).toBe(true)
    rerender(<TimelineView {...props} records={[early]} onSettingsChange={onSettingsChange} />)
    expect(gesture(track, 'gesturestart', 1)).toBe(false)
    rerender(<TimelineView {...props} records={[]} onSettingsChange={onSettingsChange} />)
    expect(gesture(track, 'gesturechange', 0.6)).toBe(true)
    expect(fireEvent.wheel(track, { ctrlKey: true, deltaY: 100 })).toBe(true)
    expect(onSettingsChange).not.toHaveBeenCalled()
  })

  it('hides properties the view turned off', () => {
    render(
      <TimelineView
        records={[early]}
        selectedRecordId={null}
        onSelectRecord={() => undefined}
        settings={settings}
        visibleProperties={['title']}
      />
    )

    expect(screen.queryByText('DATA-early')).not.toBeInTheDocument()
    expect(screen.getAllByText('Record early').length).toBeGreaterThan(0)
  })

  it('reports an empty axis when no record carries a usable date', () => {
    render(
      <TimelineView
        records={[]}
        selectedRecordId={null}
        onSelectRecord={() => undefined}
        settings={settings}
      />
    )

    expect(screen.queryAllByTestId(/^timeline-row-/)).toHaveLength(0)
    expect(screen.getAllByText('No dated data').length).toBeGreaterThan(0)
  })
})
