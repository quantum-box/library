import {
	ArrowDown,
	ArrowRight,
	Check,
	Minus,
	Plus,
	Ship,
	Telescope,
} from 'lucide-react'
import { useState } from 'react'
import type { LpLanguage } from '../seo'
import { ChapterLayout } from './ChapterLayout'
import { tourLabels } from './labels'
import { baseline, currentFerry, evaluate, observatory } from './model'

export function Connections({ lang }: { lang: LpLanguage }) {
	const ja = lang === 'ja'
	const { guests, boats, shows } = tourLabels(lang)
	const base = evaluate(baseline)
	const sources = [
		{
			id: 'ferry',
			icon: Ship,
			name: ja ? '定期船' : 'Ferry',
			label: ja ? '定期船の時刻表' : 'Ferry schedule',
			amount: base.ferry,
			formula: `${guests(currentFerry.seats)} × ${boats(baseline.boats)}`,
			detail: ja
				? '観測会に間に合うのは16時と17時の2便。各便に24人ずつ乗れます。'
				: 'The 4 pm and 5 pm ferries arrive in time. Each sailing has 24 passenger seats.',
			effect: ja
				? '船の席が先に埋まります。観測の回数だけ増やしても、定員は48人のままです。'
				: 'The ferry fills first. Adding sessions alone leaves the limit at 48 guests.',
		},
		{
			id: 'venue',
			icon: Telescope,
			name: ja ? '天文台' : 'Observatory',
			label: ja ? '天文台の観測枠' : 'Observatory calendar',
			amount: base.venue,
			formula: `${guests(observatory.places)} × ${shows(baseline.shows)}`,
			detail: ja
				? '観測会は19時と20時の2回。各回の受付人数は30人です。'
				: 'The 7 pm and 8 pm sessions each have 30 places.',
			effect: ja
				? '天文台には12人分の空きがあります。船を1便増やせば、60人全員を迎えられます。'
				: 'There are 12 spare places at the observatory. One extra sailing would let all 60 guests attend.',
		},
	]
	const [pin, setPin] = useState<number | null>(null)
	const [source, setSource] = useState(0)
	const record = sources[source]
	return (
		<ChapterLayout
			name='connections'
			lang={lang}
			visual={sources.map(({ id, icon: Icon, name, formula }, index) => (
				<button
					type='button'
					className={`lp-pin lp-pin-${id}`}
					key={id}
					aria-expanded={pin === index}
					onClick={() => {
						setPin(pin === index ? null : index)
						setSource(index)
					}}
				>
					<span>
						<Icon size={18} aria-hidden />
						{name}
						{pin === index ? (
							<Minus size={14} aria-hidden />
						) : (
							<Plus size={14} aria-hidden />
						)}
					</span>
					{pin === index && <strong>{formula}</strong>}
				</button>
			))}
			instructions={
				<>
					<p>
						{ja
							? '時刻表や利用案内をそれぞれ記録し、関連する記録をプロパティでつなぎます。リポジトリの「シナリオ」で「記録のまとまり」を選び、関係する資料を同じ版に取り込みます。'
							: 'Link the schedule and the booking guide through record properties. In Scenarios, create a collection in the repository and capture the related records together.'}
					</p>
					<p>
						{ja
							? '同じ版に含めた記録同士は、参照元にも参照先にも移動できます。計算に使う数値は、モデルの「記録の値」で元の項目を指定します。'
							: 'Within the saved revision, you can follow a link in either direction. To use a figure in a model, select the numeric field from its source record.'}
					</p>
				</>
			}
		>
			<header className='lp-trip-heading'>
				<h2 id='experience-heading'>
					{ja ? '定員は、どちらで決まる？' : 'Which record sets the limit?'}
				</h2>
				<p>
					{ja
						? '参加者は全員、定期船で島に渡り、一人1回ずつ観測します。船と天文台の記録を切り替えて、定員への影響を確かめてください。'
						: 'Every guest takes the ferry and attends one session. Select either record to see how it affects the guest limit.'}
				</p>
			</header>
			<div className='lp-source-demo'>
				<div className='lp-source-flow'>
					<fieldset aria-label={ja ? '根拠となる記録' : 'Source records'}>
						{sources.map(({ id, icon: Icon, label, amount, formula }, i) => (
							<button
								type='button'
								key={id}
								aria-pressed={source === i}
								aria-controls='lp-source-record'
								onClick={() => {
									setSource(i)
									setPin(i)
								}}
							>
								<Icon aria-hidden size={22} />
								<span>{label}</span>
								<strong>{guests(amount)}</strong>
								<small>{formula}</small>
							</button>
						))}
					</fieldset>
					<svg
						viewBox='0 0 400 52'
						preserveAspectRatio='none'
						fill='none'
						aria-hidden='true'
					>
						{[96, 304].map((x, i) => (
							<path
								key={x}
								d={`M${x} 0 V10 Q${x} 24 ${x + (i ? -16 : 16)} 24 H${i ? 216 : 184} Q200 24 200 40 V52`}
								strokeWidth={source === i ? 2 : 1.2}
								stroke={source === i ? '#164de3' : '#9fb6da'}
							/>
						))}
					</svg>
					<div className='lp-source-limit'>
						<ArrowDown aria-hidden size={17} />
						<span>{ja ? '観測会の定員' : 'Guest limit'}</span>
						<strong>{guests(base.capacity)}</strong>
					</div>
				</div>
				<div
					className='lp-source-record'
					id='lp-source-record'
					aria-live='polite'
					aria-atomic='true'
				>
					<p className='lp-kicker'>{ja ? '元の記録' : 'Source record'}</p>
					<h3>{record.label}</h3>
					<p>{record.detail}</p>
					<div className='lp-record-equation'>
						{record.formula} <ArrowRight size={18} aria-hidden />{' '}
						{guests(record.amount)}
					</div>
					<p>{record.effect}</p>
					<p className='lp-source-rule'>
						<Check size={17} aria-hidden />
						{ja
							? '小さい方の人数を定員とします。'
							: 'The lower capacity sets the limit.'}
					</p>
				</div>
			</div>
		</ChapterLayout>
	)
}
