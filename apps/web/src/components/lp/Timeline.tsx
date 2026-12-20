import { ArrowRight, ArrowUpRight, Check, Ship, Telescope } from 'lucide-react'
import { type LpLanguage, pagePath } from './seo'
import { tourLabels } from './tour/labels'
import {
	type RecordDate,
	evaluate,
	extraSailing,
	extraSession,
	planSearch,
	recordDates,
	scheduleSearch,
	seatsOn,
	stargazingDay,
	target,
} from './tour/model'

const options = [
	{
		plan: extraSailing,
		icon: Ship,
		ja: '船を1便増やす',
		en: 'Add one sailing',
	},
	{
		plan: extraSession,
		icon: Telescope,
		ja: '観測会を1回増やす',
		en: 'Add one session',
	},
]

export function Timeline({
	lang,
	knownOn,
	onChange,
}: {
	lang: LpLanguage
	knownOn: RecordDate
	onChange: (date: RecordDate) => void
}) {
	const ja = lang === 'ja'
	const { day, guests } = tourLabels(lang)
	const history = scheduleSearch({ event: stargazingDay, asOf: knownOn })
	const earlier = knownOn === recordDates[0]
	const start = earlier ? 17 : 58
	// Keep the fork clear of both labels when the date buttons are close together.
	const fork = earlier ? start : start + 9
	return (
		<section id='timeline' className='lp-time' aria-labelledby='time-heading'>
			<div className='lp-wrap'>
				<div className='lp-time-intro'>
					<p className='lp-kicker'>
						{ja
							? `星見島の観測会・${day(stargazingDay)}`
							: `Hoshimi Island · ${day(stargazingDay)}`}
					</p>
					<h2 id='time-heading'>
						{ja ? '60人を招くには？' : 'Can all 60 attend?'}
					</h2>
					<p>
						{ja ? (
							<>
								<span>船は2便、観測会は2回。</span>
								<span>日付を選ぶと、</span>
								<span>当時の情報で</span>
								<span>2案を試算します。</span>
							</>
						) : (
							'Two sailings, two sessions. Pick a date to compare both plans.'
						)}
					</p>
				</div>
				<div className='lp-time-graph'>
					<fieldset
						aria-label={ja ? '計画の起点を選択' : 'Choose a starting date'}
					>
						<svg
							className='lp-time-path'
							viewBox='0 0 100 200'
							preserveAspectRatio='none'
							aria-hidden='true'
						>
							<path d='M0 100 H58' className='lp-time-track' />
							<path d={`M0 100 H${start}`} />
							{[50, 150].map(y => (
								<path
									key={`${start}-${y}`}
									d={`M${start} 100 H${fork} C${fork + 17} 100 ${fork + 12} ${y} ${fork + 29} ${y} H100`}
									className='lp-time-branch'
								/>
							))}
						</svg>
						<svg
							className='lp-time-split'
							viewBox='0 0 100 100'
							preserveAspectRatio='none'
							aria-hidden='true'
						>
							<path d='M0 0H100' className='lp-time-track' />
							<path d={earlier ? 'M0 0H25' : 'M0 0H75'} />
							<g
								key={knownOn}
								transform={earlier ? undefined : 'translate(100 0) scale(-1 1)'}
							>
								<path className='lp-time-branch' d='M25 0V100' />
								<path className='lp-time-branch' d='M25 0C25 65 75 35 75 100' />
							</g>
						</svg>
						{recordDates.map(date => (
							<button
								type='button'
								key={date}
								id={`time-${date}`}
								aria-pressed={knownOn === date}
								aria-controls='time-plans'
								onClick={() => onChange(date)}
							>
								<time dateTime={date}>
									{ja ? `${day(date)}時点` : `As of ${day(date)}`}
								</time>
								<span aria-hidden='true' />
								<small>
									{ja
										? `1便${seatsOn(date)}席`
										: `${seatsOn(date)} seats / trip`}
								</small>
							</button>
						))}
					</fieldset>
					<div
						id='time-plans'
						className='lp-time-plans'
						aria-live='polite'
						aria-atomic='true'
					>
						<span className='sr-only'>
							{ja ? `${day(knownOn)}時点の試算` : `Plans as of ${day(knownOn)}`}
						</span>
						{options.map(({ plan: proposal, icon: Icon, ...label }) => {
							const plan = { ...proposal, asOf: knownOn }
							const { capacity, passes, ferry, venue } = evaluate(plan)
							return (
								<a
									key={label.en}
									className='lp-time-plan'
									data-passes={passes}
									href={`${pagePath(lang, 'scenarios')}${planSearch(plan)}#experience`}
								>
									<Icon size={22} aria-hidden />
									<div>
										<strong>
											{label[lang]}
											<ArrowUpRight size={15} aria-hidden />
										</strong>
										<small>
											{ja
												? `船${ferry}席・観測枠${venue}人`
												: `${ferry} seats · ${venue} places`}
										</small>
									</div>
									<div key={knownOn} className='lp-time-result'>
										<strong>{guests(capacity)}</strong>
										<small>
											{passes ? (
												<>
													<Check size={15} aria-hidden />
													{ja ? '目標達成' : 'Meets goal'}
												</>
											) : ja ? (
												`${target - capacity}人不足`
											) : (
												`${target - capacity} short`
											)}
										</small>
									</div>
								</a>
							)
						})}
					</div>
				</div>
				<a
					className='lp-link'
					href={`${pagePath(lang, 'history')}${history}#experience`}
				>
					{ja ? '時刻表の履歴を見る' : 'Explore the schedule history'}
					<ArrowRight size={16} aria-hidden />
				</a>
			</div>
		</section>
	)
}
