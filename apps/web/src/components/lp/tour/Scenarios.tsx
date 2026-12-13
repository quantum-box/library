import { ArrowRight, RotateCcw, Ship, Telescope } from 'lucide-react'
import { type LpLanguage, pagePath } from '../seo'
import { ChapterLayout } from './ChapterLayout'
import { PlanCheck } from './PlanCheck'
import { tourLabels } from './labels'
import {
	type Plan,
	baseline,
	currentFerry,
	evaluate,
	observatory,
	planSearch,
	sailingCost,
	sailings,
	sessions,
	target,
} from './model'

export function Scenarios({
	lang,
	personal,
	onPlanChange,
}: {
	lang: LpLanguage
	personal: Plan | null
	onPlanChange: (plan: Plan) => void
}) {
	const ja = lang === 'ja'
	const { guests, boats, shows, price } = tourLabels(lang)
	const plan = personal ?? baseline
	const setPlan = (nextPlan: Plan) => {
		onPlanChange(nextPlan)
		const url = new URL(window.location.href)
		url.searchParams.set('boats', String(nextPlan.boats))
		url.searchParams.set('shows', String(nextPlan.shows))
		window.history.replaceState(window.history.state, '', url)
	}
	const result = evaluate(plan)
	const original = evaluate(baseline)
	const next = `${planSearch(plan)}#experience`
	const hint = result.passes
		? ja
			? '60人を予算内で迎えられます。'
			: 'This plan fits all 60 guests within the budget.'
		: !result.budgetOK
			? ja
				? '予算を超えています。便数か回数を減らしてみてください。'
				: 'This plan costs too much. Try fewer sailings or sessions.'
			: result.ferry < target
				? ja
					? '船の席が足りません。便数を増やしてみてください。'
					: 'Try adding a sailing to make room on the ferry.'
				: ja
					? '天文台の枠が足りません。観測の回数を増やしてみてください。'
					: 'Try adding a session to make room at the observatory.'
	const controls = [
		{
			key: 'boats',
			Icon: Ship,
			label: ja ? '船の便数' : 'Ferry sailings',
			unit: ja ? '1便' : 'Per sailing',
			options: sailings,
			format: boats,
			rate: sailingCost,
			places: currentFerry.seats,
			total: result.ferry,
		},
		{
			key: 'shows',
			Icon: Telescope,
			label: ja ? '観測の回数' : 'Observatory sessions',
			unit: ja ? '1回' : 'Per session',
			options: sessions,
			format: shows,
			rate: observatory.perSession,
			places: observatory.places,
			total: result.venue,
		},
	] as const
	return (
		<ChapterLayout
			name='scenarios'
			lang={lang}
			nextSearch={planSearch(plan)}
			visual={
				<figcaption className='lp-scene-note'>
					<span>{ja ? '観測会の目標' : 'Attendance goal'}</span>
					<strong>{ja ? '48人から60人へ' : 'From 48 to 60 guests'}</strong>
				</figcaption>
			}
			instructions={
				<>
					<p>
						{ja
							? '「シナリオ」の「モデルを作成」から「自由に設計」を選びます。便数や観測回数を変数に、船や天文台の定員を記録の値にします。'
							: 'Create a custom model in Scenarios. Make the number of sailings and sessions editable variables, then reference the ferry and observatory capacity records.'}
					</p>
					<p>
						{ja
							? '費用の式、最低人数、予算の上限を登録して、ルールの承認を依頼します。「別案を試す」で変数を変えると、同じ版から始めた案を比較できます。'
							: 'Set the cost formula, guest minimum and budget ceiling. Once the rules are approved, compare alternatives by varying the inputs from the same revision.'}
					</p>
				</>
			}
		>
			<header className='lp-trip-heading'>
				<h2 id='experience-heading'>
					{ja ? '60人を、8万円以内で。' : '60 guests for ¥80,000.'}
				</h2>
				<p>
					{ja
						? '元の計画は船2便、観測会2回。便数や回数を変えて、定員と運営費を確かめましょう。'
						: 'Try changing the original two sailings and two sessions. Watch capacity and cost change together.'}
				</p>
			</header>
			<div className='lp-planner'>
				<div className='lp-config'>
					{controls.map(
						({
							key,
							Icon,
							label,
							unit,
							places,
							options,
							rate,
							format,
							total,
						}) => (
							<fieldset key={key}>
								<legend>
									<Icon size={21} aria-hidden />
									{label}
								</legend>
								<div className='lp-calc-label'>
									<span>
										{unit} · {guests(places)} / {price(rate)}
									</span>
									<strong>{guests(total)}</strong>
								</div>
								<div className='lp-toggle'>
									{options.map(n => (
										<button
											type='button'
											key={n}
											aria-pressed={plan[key] === n}
											onClick={() => setPlan({ ...plan, [key]: n })}
										>
											{format(n)}
										</button>
									))}
								</div>
							</fieldset>
						),
					)}
					<button
						type='button'
						className='lp-reset-plan'
						onClick={() => setPlan(baseline)}
					>
						<RotateCcw size={16} aria-hidden />
						{ja ? '元の計画に戻す' : 'Reset to original'}
					</button>
				</div>
				<div className='lp-plan-output'>
					<div aria-live='polite' aria-atomic='true'>
						<PlanCheck lang={lang} plan={plan} />
						<div className='lp-allocation'>
							<p>{ja ? '招待したい60人のうち' : 'Places filled out of 60'}</p>
							<strong>
								{Math.min(target, result.capacity)} / {target}
							</strong>
						</div>
						<div className='lp-seatmap' aria-hidden='true'>
							{Array.from({ length: target }, (_, i) => (
								<span
									key={i}
									data-seat={
										i >= result.capacity
											? 'open'
											: i >= original.capacity
												? 'extra'
												: 'filled'
									}
								/>
							))}
						</div>
						<p className='lp-plan-message'>{hint}</p>
					</div>
					<a href={pagePath(lang, 'ai') + next} className='lp-link'>
						{ja ? 'この案とAIの案を比べる' : 'Compare with the AI proposals'}
						<ArrowRight size={17} aria-hidden />
					</a>
				</div>
			</div>
			<p className='lp-demo-footnote'>
				{ja
					? '定員は船の総座席数と天文台の総観測枠のうち小さい方です。運営費は船の費用と観測会の費用の合計です。'
					: 'Capacity is the smaller of the two totals. Operating cost is the sum of ferry and observatory costs.'}
			</p>
		</ChapterLayout>
	)
}
