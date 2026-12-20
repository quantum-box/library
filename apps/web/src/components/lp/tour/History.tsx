import { CalendarDays, Check, History as HistoryIcon, Ship } from 'lucide-react'
import type { LpLanguage } from '../seo'
import { ChapterLayout } from './ChapterLayout'
import { tourLabels } from './labels'
import {
	type ScheduleDates,
	baseline,
	evaluate,
	eventDates,
	ferryAt,
	ferryRevisions,
	recordDates,
} from './model'

export function History({
	lang,
	schedule,
	onScheduleChange,
}: {
	lang: LpLanguage
	schedule: ScheduleDates | null
	onScheduleChange: (dates: ScheduleDates) => void
}) {
	const ja = lang === 'ja'
	const { guests, day, boats } = tourLabels(lang)
	const { event, asOf: known } = schedule ?? {
		event: eventDates[1],
		asOf: recordDates[0],
	}
	const revision = ferryAt(event, known)
	if (!revision) return null
	function change(dates: ScheduleDates) {
		onScheduleChange(dates)
		const url = new URL(window.location.href)
		url.searchParams.set('event', dates.event)
		url.searchParams.set('asOf', dates.asOf)
		window.history.replaceState(window.history.state, '', url)
	}
	const [, after] = ferryRevisions
	const reason =
		event < after.effective
			? ja
				? '改訂の適用は7月1日から。6月の観測会には、あとから調べても旧版を使います。'
				: 'The change applies from July 1. The June event still uses the older schedule, even after the revision is approved.'
			: known < after.approved
				? ja
					? '7月3日には新しい時刻表がまだ承認されていません。当時使えたのは第1版です。'
					: 'The updated schedule had yet to be approved on July 3. Only the first revision was available.'
				: ja
					? `7月5日に、7月1日から適用する時刻表が承認されました。7月6日時点では、${day(event)}の観測会に第2版を使えます。`
					: `On July 5, a revised schedule was approved with effect from July 1. As of July 6, revision 2 applies to the ${day(event)} event.`
	const controls = [
		{
			label: ja ? '観測会の日' : 'Event date',
			Icon: CalendarDays,
			dates: eventDates,
			value: event,
			set: (date: string) => change({ event: date, asOf: known }),
		},
		{
			label: ja ? 'この日までの承認を反映' : 'Use approvals through',
			Icon: HistoryIcon,
			dates: recordDates,
			value: known,
			set: (date: string) => change({ event, asOf: date }),
		},
	]
	const name = (v: number) => (ja ? `第${v}版` : `Revision ${v}`)
	return (
		<ChapterLayout
			name='history'
			lang={lang}
			visual={
				<figcaption className='lp-scene-note'>
					<span>{ja ? '時刻表の改訂' : 'Schedule revision'}</span>
					<strong>
						{ja
							? '7月1日 適用　7月5日 承認'
							: 'Effective July 1 · Approved July 5'}
					</strong>
				</figcaption>
			}
			instructions={
				<>
					<p>
						{ja
							? '「シナリオ」で、時刻表のほかに、その判断で参照した記録もまとめて保存します。改訂するときは最新の承認済み版から始め、適用日と変更理由を記録して承認を依頼します。'
							: 'In Scenarios, save the schedule alongside the other records used in your decision. Start a revision from the latest approved version, enter its effective date and reason, and request approval.'}
					</p>
					<p>
						{ja
							? '「その時点の版を表示」に観測会の日を指定します。さらに「この時点で判明していた情報」を指定すると、その時点までに承認済みだった版に絞れます。'
							: 'Look up the revision for the date of the event. Set the knowledge cutoff as well to see only versions that had already been approved by that time.'}
					</p>
				</>
			}
		>
			<header className='lp-trip-heading'>
				<h2 id='experience-heading'>
					{ja ? '変わった日と、わかった日。' : 'Two dates tell the story.'}
				</h2>
				<p>
					{ja
						? '1便あたりの定員が18人から24人に増えました。観測会の日はそのままに、承認を反映する日を7月3日と7月6日で切り替えてみてください。'
						: 'Each sailing grew from 18 to 24 seats. Keep the event date fixed and switch the approval cutoff between July 3 and July 6.'}
				</p>
			</header>
			<div className='lp-archive'>
				<div className='lp-date-picker'>
					{controls.map(({ label, dates, value, set, Icon }) => (
						<fieldset key={label}>
							<legend>
								<Icon size={20} aria-hidden />
								{label}
							</legend>
							<div className='lp-toggle'>
								{dates.map(date => (
									<button
										key={date}
										type='button'
										aria-pressed={date === value}
										onClick={() => set(date)}
									>
										<time dateTime={date}>{day(date)}</time>
									</button>
								))}
							</div>
						</fieldset>
					))}
					<ol
						className='lp-timeline'
						aria-label={ja ? '時刻表の版と日付' : 'Schedule revisions'}
					>
						{ferryRevisions.map(r => (
							<li
								key={r.version}
								aria-current={revision === r ? 'true' : undefined}
							>
								<div>
									<strong>{name(r.version)}</strong>
									<span>
										{ja
											? `${day(r.effective)}適用`
											: `Effective ${day(r.effective)}`}
									</span>
									<span>
										{ja
											? `${day(r.approved)}承認`
											: `Approved ${day(r.approved)}`}
									</span>
								</div>
								<span>{guests(r.seats)}</span>
							</li>
						))}
					</ol>
				</div>
				<div
					className='lp-archive-record'
					aria-live='polite'
					aria-atomic='true'
				>
					<div className='lp-archive-stamp'>
						<span>
							<Ship aria-hidden size={20} />
							{ja ? '定期船の時刻表' : 'Ferry schedule'}
						</span>
						<strong>
							<Check size={16} aria-hidden />
							{name(revision.version)}
						</strong>
					</div>
					<p>{ja ? `${day(event)}の定員` : `Guest limit for ${day(event)}`}</p>
					<strong className='lp-trip-figure'>
						{guests(evaluate(baseline, revision.seats).capacity)}
					</strong>
					<p>
						{guests(revision.seats)} × {boats(baseline.boats)}
					</p>
					<p>{reason}</p>
				</div>
			</div>
			<p className='lp-demo-footnote'>
				{ja
					? 'ここでは増便前の計画を確認しています。どの日も船は2便、天文台の定員は60人です。'
					: 'This is the original plan, with two sailings and 60 places at the observatory on every date.'}
			</p>
		</ChapterLayout>
	)
}
