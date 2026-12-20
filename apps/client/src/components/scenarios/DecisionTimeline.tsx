import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Check, ChevronRight, GitBranch } from 'lucide-react'
import { useI18n } from '../../i18n'
import './decision-timeline.css'

export interface DecisionPoint {
  id: string
  version: number
  base: number
  date?: string
  title: string
  adopted?: boolean
  focusOnMount?: boolean
  planCount?: number
  note?: ReactNode
  alternatives: {
    id: string
    selected: boolean
    content: ReactNode
    onSelect: () => void
  }[]
}

interface Props {
  points: DecisionPoint[]
  origin: string
  choosePoint: (id: string) => void
  showYear?: boolean
}

// Approved plans are both the result of a decision and the next branch point.
// Render them once, on the continuous path. Selecting a side branch only
// changes the inspector and the focus ring, never the shape of that path.
export function DecisionTimeline({ points, origin, choosePoint, showYear = true }: Props) {
  const { t, formatDate, formatCount } = useI18n()
  const viewport = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLDivElement>(null)
  const selected = points.find((point) => point.id === origin)?.alternatives.find((plan) => plan.selected)

  useLayoutEffect(() => {
    const frame = viewport.current
    const stage = active.current
    if (!stage || !frame) return
    // Keep the graph in view without scrolling the page (particularly when
    // entering a deep link or prepending a page of older decisions).
    const bounds = frame.getBoundingClientRect()
    const column = stage.getBoundingClientRect()
    const target = stage.querySelector('.decision-plan[aria-pressed="true"]') ??
      (column.height <= bounds.height ? stage : stage.querySelector('.decision-point'))
    if (!target) return
    const row = target.getBoundingClientRect()
    if (column.left < bounds.left) frame.scrollLeft += column.left - bounds.left
    else if (column.right > bounds.right) frame.scrollLeft += column.right - bounds.right
    if (row.top < bounds.top || row.height > bounds.height) frame.scrollTop += row.top - bounds.top
    else if (row.bottom > bounds.bottom) frame.scrollTop += row.bottom - bounds.bottom
  }, [origin, selected?.id, points.length])

  return (
    <section className="decision-timeline" aria-label={t('scenario.timeline')}>
      <div className="decision-viewport" ref={viewport} role="group" aria-label={t('scenario.origin')}>
        {points.map((point, i) => {
          const next = points[i + 1]
          const current = point.id === origin
          const version = `v${formatCount(point.version)}`
          const date = point.date && formatDate(point.date, {
            year: showYear ? 'numeric' : undefined,
            month: showYear ? 'numeric' : 'short',
            day: 'numeric',
            timeZone: 'UTC',
          })
          const count = point.planCount ? formatCount(point.planCount) : undefined
          const name = [date, version, point.title, point.adopted && t('scenario.adopted'),
            count && `${t('scenario.branches')} ${count}`].filter(Boolean).join(' · ')
          const linked = next && point.date && next.date && next.base === point.version
          return (
            <div
              key={point.id}
              className="decision-stage"
              ref={current ? active : undefined}
              data-current={current || undefined}
              data-adopted={point.adopted || undefined}
              data-missing={!date || undefined}
            >
              {next && (
                <span className="decision-route" aria-hidden data-gap={!linked || undefined}>
                  {linked ? <ChevronRight size={15} strokeWidth={2.6} /> : <span>…</span>}
                </span>
              )}
              <button
                type="button"
                className="decision-point"
                autoFocus={point.focusOnMount}
                title={name}
                aria-label={name}
                disabled={!date}
                aria-pressed={current}
                onClick={() => choosePoint(point.id)}
              >
                <span className="decision-date">
                  {date && <time dateTime={point.date}>{date}</time>}
                  <span>{version}</span>
                  {count && <span className="decision-count"><GitBranch size={12} />{count}</span>}
                </span>
                <span className="decision-dot" aria-hidden>
                  {point.adopted && <Check size={13} strokeWidth={3} />}
                </span>
                <span className="decision-label">
                  {point.adopted && <span className="decision-adopted">{t('scenario.adopted')}</span>}
                  <span>{point.title}</span>
                </span>
              </button>
              {point.note}
              {point.alternatives.length > 0 && (
                <div className="decision-alternatives" role="group" aria-label={`${t('scenario.branches')} · ${version}`}>
                  {point.alternatives.map((plan) => (
                    <button
                      key={plan.id}
                      type="button"
                      className="decision-plan"
                      aria-pressed={plan.selected}
                      onClick={plan.onSelect}
                    >
                      <span className="decision-join" aria-hidden />
                      {plan.content}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
