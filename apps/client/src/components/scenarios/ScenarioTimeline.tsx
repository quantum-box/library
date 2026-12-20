import { useId, type ReactNode } from 'react'
import { ChevronRight, GitBranch } from 'lucide-react'
import { useI18n } from '../../i18n'
import './scenario-timeline.css'

export interface TimePoint {
  id: string
  date: string
  caption: string
  detail?: string
  planCount?: number
}

export interface Branch {
  id: string
  selected?: boolean
  action?: string
  content: ReactNode
  onSelect?: () => void
}

export interface TimelineSource {
  points: TimePoint[]
  origin: string
  choosePoint?: (id: string) => void
  showYear?: boolean
}

interface TimelineProps extends TimelineSource {
  branches: Branch[]
}

// Both the date buttons and the SVG use the centre of each equal-width column.
// Keep labels in the DOM so text can wrap and all controls work without a pointer.
function centre(index: number, count: number) {
  return ((index + 0.5) * 100) / count
}

export function ScenarioTimeline({ points, origin, choosePoint, branches, showYear = true }: TimelineProps) {
  const { t, formatDate, formatCount } = useI18n()
  const outcomes = useId()
  const index = points.findIndex((point) => point.id === origin)
  if (index < 0) return null
  // Keep the previous and next revisions in reach, including on narrow screens.
  const start = Math.max(0, Math.min(index - 1, points.length - 3))
  const visible = points.slice(start, start + 3)
  const source = centre(index - start, visible.length)
  const pointLabel = (point: TimePoint) =>
    formatDate(point.date, {
      year: showYear ? 'numeric' : undefined,
      month: showYear ? 'numeric' : 'short',
      day: 'numeric',
      timeZone: 'UTC',
    })

  return (
    <section className="scenario-timeline" aria-label={t('scenario.timeline')}>
      <div className="scenario-track" role="group" aria-label={t('scenario.origin')}>
        <div className="scenario-track-line" aria-hidden>
          <span style={{ width: `${source}%` }} />
          <ChevronRight size={14} />
        </div>
        {visible.map((point) => {
          const selected = point.id === origin
          const date = pointLabel(point)
          const count = point.planCount ? formatCount(point.planCount) : undefined
          const label = (
            <>
              <time dateTime={point.date}>{date}</time>
              <span className="flex max-w-full items-center gap-1.5">
                <span className="scenario-caption">{point.caption}</span>
                {count && (
                  <span
                    aria-hidden
                    className="inline-flex shrink-0 items-center gap-0.5 font-medium tabular-nums"
                  >
                    <GitBranch size={12} />
                    {count}
                  </span>
                )}
              </span>
              <i aria-hidden />
            </>
          )
          return choosePoint ? (
            <button
              type="button"
              key={point.id}
              className="scenario-point"
              title={point.detail}
              aria-label={[date, point.caption, count && `${t('scenario.branches')} ${count}`]
                .filter(Boolean)
                .join(' · ')}
              aria-pressed={selected}
              aria-controls={branches.length ? outcomes : undefined}
              onClick={() => choosePoint(point.id)}
            >
              {label}
            </button>
          ) : (
            <div key={point.id} className="scenario-point" data-fixed>
              {label}
            </div>
          )
        })}
      </div>
      {branches.length > 0 && (
        <div className="scenario-fork">
          <svg
            key={origin}
            aria-hidden
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="scenario-fan"
          >
            {branches.map((branch, i) => {
              const end = centre(i, branches.length)
              return (
                <path
                  key={branch.id}
                  d={`M${source} 0 C${source} 50 ${end} 50 ${end} 100`}
                  className={branch.selected ? 'is-selected' : branch.action ? 'is-new' : undefined}
                  vectorEffect="non-scaling-stroke"
                />
              )
            })}
          </svg>
          <svg
            key={`rail-${origin}`}
            aria-hidden
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="scenario-elbow"
          >
            <path d={`M${source} 0 C${source} 66 0 24 0 100`} vectorEffect="non-scaling-stroke" />
          </svg>
          <div id={outcomes} className="scenario-outcomes" role="group" aria-label={t('scenario.branches')}>
            {branches.map(({ id, selected, action, content, onSelect }) => (
              <button
                key={id}
                type="button"
                className="scenario-outcome"
                aria-label={action}
                aria-pressed={action ? undefined : !!selected}
                data-action={action ? '' : undefined}
                disabled={!onSelect}
                onClick={onSelect}
              >
                <span aria-hidden className="scenario-join" />
                {content}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
