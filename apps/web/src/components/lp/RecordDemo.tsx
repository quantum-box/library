import {
	ArrowRight,
	CalendarDays,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	FileText,
	History,
	Link2,
	MousePointerClick,
	RotateCcw,
	Table2,
	UserRound,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { type LpLanguage, pagePath } from './seo'
import { extraSailing, planSearch } from './tour/model'

// A small, local copy of the records in the product screenshots. The table
// and page both read the same fields, even when following a related page.
const records = [
	{
		day: 24,
		owner: 0,
		related: 1,
		ja: {
			name: '夏の星空観測会',
			status: '進行中',
			note: '星見島の天文台に60人を招き、夏の大三角を観測します。島に渡る船の定員を確認しましょう。',
		},
		en: {
			name: 'Summer stargazing',
			status: 'In progress',
			note: 'Invite 60 guests to see the Summer Triangle on Hoshimi Island. Check how many can travel by ferry.',
		},
	},
	{
		day: 5,
		owner: 1,
		related: null,
		ja: {
			name: '定期船の時刻表',
			status: '完了',
			note: '星見港を16時と17時に出発。1便24人、2便で48人まで乗船できます。60人を招くには、あと12席必要です。',
		},
		en: {
			name: 'Ferry schedule',
			status: 'Done',
			note: 'Ferries leave at 4 pm and 5 pm. At 24 seats each, two boats can carry 48 guests. We need 12 more seats for all 60.',
		},
	},
	{
		day: 8,
		owner: 2,
		related: 0,
		ja: {
			name: '天文台の観測枠',
			status: 'レビュー中',
			note: '観測は19時と20時の2回です。各回の定員は30人。天文台には合計60人が入れます。',
		},
		en: {
			name: 'Observatory sessions',
			status: 'In review',
			note: 'Sessions start at 7 pm and 8 pm. Each has 30 places, enough for all 60 guests.',
		},
	},
	{
		day: 12,
		owner: 1,
		related: 0,
		ja: {
			name: '観測会の参加案内',
			status: '未着手',
			note: '星見港の集合場所と持ち物を案内します。夜は冷え込むので、上着を持参してください。',
		},
		en: {
			name: 'Visitor guide',
			status: 'To do',
			note: 'Share the meeting point at Hoshimi Port and a packing list. Remind guests to bring a jacket for the evening.',
		},
	},
]
const owners = {
	ja: ['青木 葵', '中村 海', '森 凛'],
	en: ['Aoi', 'Kai', 'Rin'],
}
const july = Array.from({ length: 31 }, (_, i) => i + 1)
const initial = records.map(({ day, owner }) => ({ day, owner }))

export function RecordDemo({ lang }: { lang: LpLanguage }) {
	const ja = lang === 'ja'
	const [active, open] = useState(0)
	const [rows, setRows] = useState(initial)
	const [change, setChange] = useState('')
	const title = useRef<HTMLHeadingElement>(null)
	const current = records[active]
	const { related } = current
	const { day, owner } = rows[active]
	const date = (n: number) => (ja ? `7月${n}日` : `Jul ${n}`)
	const labels = ja
		? { day: '日程', owner: '担当者' }
		: { day: 'Date', owner: 'Owner' }

	function update(index: number, field: 'day' | 'owner', value: number) {
		const format = (n: number) => (field === 'day' ? date(n) : owners[lang][n])
		open(index)
		setChange(
			`${records[index][lang].name} · ${format(rows[index][field])} → ${format(value)}`,
		)
		setRows(
			rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)),
		)
	}

	return (
		<section className='lp-demo' id='try' aria-labelledby='demo-heading'>
			<div className='lp-wrap'>
				<p className='lp-kicker'>
					{ja ? 'Libraryのワークスペース' : 'The Library workspace'}
				</p>
				<div className='lp-section-head'>
					<h2 id='demo-heading'>
						{ja ? (
							<>
								<span>企画書から、</span>
								<span>判断の根拠へ。</span>
							</>
						) : (
							'Trace a plan back to its sources.'
						)}
					</h2>
					<p>
						{ja ? (
							<>
								進捗表の一行が、ひとつのページです。
								<br />
								企画書から「定期船の時刻表」を開いてみましょう。
							</>
						) : (
							'Every row is a page. Follow the link in the stargazing plan to the ferry schedule behind it.'
						)}
					</p>
				</div>
				{/* Disable history restoration on the whole form. WebKit can restore
				    individual selects before hydration even when they opt out. */}
				<form
					className='lp-desk'
					autoComplete='off'
					aria-labelledby='demo-heading'
				>
					<div className='lp-desk-bar'>
						<strong>
							<img src='/favicon-light.png' width='24' height='24' alt='' />
							{ja ? '星見島' : 'Hoshimi Island'}
							<ChevronRight size={15} aria-hidden />
							{ja ? '観測会の準備' : 'Event planning'}
						</strong>
						<button
							type='button'
							disabled={!change && !active}
							onClick={() => {
								open(0)
								setRows(initial)
								setChange('')
							}}
						>
							<RotateCcw size={15} aria-hidden />
							{ja ? 'リセット' : 'Reset'}
						</button>
					</div>
					<div className='lp-desk-panels'>
						<div className='lp-tracker'>
							<table>
								<caption>
									<Table2 size={18} aria-hidden />
									{ja ? '進捗表' : 'Project tracker'}
								</caption>
								<thead>
									<tr>
										<th scope='col'>{ja ? 'ページ名' : 'Page'}</th>
										<th scope='col' className='lp-tracker-status'>
											{ja ? 'ステータス' : 'Status'}
										</th>
										<th scope='col'>{labels.owner}</th>
										<th scope='col'>{labels.day}</th>
									</tr>
								</thead>
								<tbody>
									{records.map((record, i) => (
										<tr key={record[lang].name} data-selected={i === active}>
											<th scope='row'>
												<button
													type='button'
													aria-pressed={i === active}
													aria-controls='demo-page'
													onClick={() => open(i)}
												>
													<FileText size={16} aria-hidden />
													{record[lang].name}
												</button>
											</th>
											<td className='lp-tracker-status'>
												<span>{record[lang].status}</span>
											</td>
											<td>{owners[lang][rows[i].owner]}</td>
											<td>
												<label className='lp-field'>
													<select
														aria-label={`${record[lang].name} · ${labels.day}`}
														value={rows[i].day}
														onChange={event =>
															update(i, 'day', Number(event.target.value))
														}
													>
														{july.map(n => (
															<option key={n} value={n}>
																{date(n)}
															</option>
														))}
													</select>
													<ChevronDown size={14} aria-hidden />
												</label>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
						<article
							id='demo-page'
							className='lp-note'
							aria-labelledby='demo-title'
						>
							<h3 id='demo-title' ref={title} tabIndex={-1} aria-live='polite'>
								<FileText size={24} aria-hidden />
								{current[lang].name}
							</h3>
							<dl>
								<dt>
									<CalendarDays size={16} aria-hidden />
									{labels.day}
								</dt>
								<dd className='lp-day'>
									<button
										type='button'
										aria-label={ja ? '日程を1日早める' : 'Move one day earlier'}
										disabled={day === 1}
										onClick={() => update(active, 'day', day - 1)}
									>
										<ChevronLeft size={18} aria-hidden />
									</button>
									<span>{date(day)}</span>
									<button
										type='button'
										aria-label={ja ? '日程を1日遅らせる' : 'Move one day later'}
										disabled={day === 31}
										onClick={() => update(active, 'day', day + 1)}
									>
										<ChevronRight size={18} aria-hidden />
									</button>
								</dd>
								<dt>
									<UserRound size={16} aria-hidden />
									{labels.owner}
								</dt>
								<dd>
									<label className='lp-field'>
										<select
											aria-label={labels.owner}
											value={owner}
											onChange={event =>
												update(active, 'owner', Number(event.target.value))
											}
										>
											{owners[lang].map((name, i) => (
												<option value={i} key={name}>
													{name}
												</option>
											))}
										</select>
										<ChevronDown size={14} aria-hidden />
									</label>
								</dd>
							</dl>
							<p>{current[lang].note}</p>
							{related === null ? (
								<a
									className='lp-link'
									href={`${pagePath(lang, 'scenarios')}${planSearch(extraSailing)}#experience`}
								>
									{ja ? '船を1便増やす案を試す' : 'Try one extra sailing'}
									<ArrowRight size={15} aria-hidden />
								</a>
							) : (
								<button
									type='button'
									className='lp-link'
									aria-controls='demo-page'
									onClick={() => {
										open(related)
										title.current?.focus({ preventScroll: true })
									}}
								>
									<Link2 size={16} aria-hidden />
									{records[related][lang].name}
									<ArrowRight size={15} aria-hidden />
								</button>
							)}
						</article>
					</div>
					<div className='lp-desk-log'>
						{change ? (
							<History size={16} aria-hidden />
						) : (
							<MousePointerClick size={16} aria-hidden />
						)}
						<output>
							{change ||
								(ja
									? 'ページの日程を変えると、進捗表も同じ日付に変わります。'
									: 'Change a date on the page to update the tracker, too.')}
						</output>
					</div>
				</form>
				<div className='lp-demo-footer'>
					<p>
						{ja
							? 'デモ用のデータです。変更は保存されません。'
							: 'This demo uses sample data. Your changes won’t be saved.'}
					</p>
					<a className='lp-link' href='#product'>
						{ja ? '実際の製品画面を見る' : 'See the full workspace'}{' '}
						<ArrowRight size={16} aria-hidden />
					</a>
				</div>
			</div>
		</section>
	)
}
