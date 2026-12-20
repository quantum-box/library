import { ArrowRight, History, RotateCcw, Ship, Telescope } from 'lucide-react'
import { type LpLanguage, pagePath } from '../seo'
import { ChapterLayout } from './ChapterLayout'
import { PlanCheck } from './PlanCheck'
import { tourLabels } from './labels'
import {
	type Plan,
	baseline,
	budget,
	evaluate,
	extraSailing,
	extraSession,
	observatory,
	planSearch,
	recordDates,
	sailingCost,
	sailings,
	seatsOn,
	sessions,
	stargazingDay,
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
	const { guests, boats, shows, price, day } = tourLabels(lang)
	const plan = personal ?? baseline
	const knownOn = plan.asOf ?? recordDates[1]
	const seats = seatsOn(knownOn)
	const setPlan = (option: Plan, asOf = plan.asOf) => {
		const nextPlan = { ...option, asOf }
		onPlanChange(nextPlan)
		const url = new URL(window.location.href)
		url.searchParams.set('boats', String(nextPlan.boats))
		url.searchParams.set('shows', String(nextPlan.shows))
		if (asOf) url.searchParams.set('asOf', asOf)
		else url.searchParams.delete('asOf')
		window.history.replaceState(window.history.state, '', url)
	}
	const options = [
		{ label: ja ? '元の計画' : 'Original plan', plan: baseline },
		{
			label: ja ? '観測会を1回増やす' : 'Add one session',
			plan: extraSession,
		},
		{ label: ja ? '船を1便増やす' : 'Add one sailing', plan: extraSailing },
	]
	const result = evaluate(plan)
	const original = evaluate(baseline, seats)
	const required = {
		boats: Math.ceil(target / seats),
		shows: Math.ceil(target / observatory.places),
	}
	const minimumCost = evaluate(required, seats).cost
	const next = `${planSearch(plan)}#experience`
	function planHint() {
		if (minimumCost > budget)
			return ja
				? `60人を招くには船${boats(required.boats)}と観測会${shows(required.shows)}が必要で、最低でも${price(minimumCost)}かかります。同じ案を${day(recordDates[1])}時点で試してみましょう。`
				: `At this point, 60 guests need at least ${boats(required.boats)} and ${shows(required.shows)}, costing ${price(minimumCost)}. Try the same plan as of ${day(recordDates[1])}.`
		if (result.passes)
			return ja
				? `船の座席は${guests(result.ferry)}分。観測枠は${guests(result.venue)}分あるので、予算内で全員を招けます。`
				: `With ${result.ferry} ferry seats and ${result.venue} observatory places, everyone can come within budget.`
		if (!result.budgetOK)
			return ja
				? '予算を超えています。便数か回数を減らしてみてください。'
				: 'This plan costs too much. Try fewer sailings or sessions.'
		if (result.ferry < target && result.venue < target)
			return ja
				? '船の席も観測枠も足りません。便数と観測の回数を両方増やしてみましょう。'
				: 'The ferry and observatory both need more space. Try more sailings and more sessions.'
		if (result.ferry < target)
			return ja
				? '船の席が足りません。観測枠を増やしても島に渡れる人数は変わりません。船を増やしてみましょう。'
				: 'More sessions cannot bring more guests to the island. Try adding a sailing.'
		return ja
			? '天文台の枠が足りません。観測の回数を増やしてみてください。'
			: 'Try adding a session to make room at the observatory.'
	}
	const controls = [
		{
			key: 'boats',
			Icon: Ship,
			label: ja ? '船の便数' : 'Ferry sailings',
			unit: ja ? '1便' : 'Per sailing',
			options: sailings,
			format: boats,
			rate: sailingCost,
			places: seats,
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
					<strong>
						{ja
							? `${guests(original.capacity)}から60人へ`
							: `From ${original.capacity} to 60 guests`}
					</strong>
				</figcaption>
			}
			instructions={
				<>
					<ol className='lp-scenario-steps'>
						<li>
							<strong>{ja ? '比べる条件を決める' : 'Set the rules'}</strong>
							{ja
								? '「シナリオ」で「モデルを作成」→「自由に設計」を選びます。船の座席数や観測枠を記録から取り込み、便数と観測回数を変数にします。費用と定員の式を設定し、最低60人、予算8万円のルールで承認を依頼します。'
								: 'In Scenarios, choose New model, then Custom model. Make sailings and sessions editable. Use the capacity records to calculate places and costs, then submit the 60-guest minimum and ¥80,000 budget for review.'}
						</li>
						<li>
							<strong>
								{ja
									? '「別案を試す」で数値を変える'
									: 'Choose “Try another plan”'}
							</strong>
							{ja
								? '7月6日時点の承認済みの版を開き、船の便数を2から3に変えます。定員は48人から60人、費用は6万円から8万円。元の計画は変わりません。'
								: 'Open the revision approved as of July 6 and raise the number of sailings from two to three. Capacity rises from 48 to 60 and cost from ¥60,000 to ¥80,000. The original stays intact.'}
						</li>
						<li>
							<strong>
								{ja ? '選んだ理由を残す' : 'Record your decision'}
							</strong>
							{ja
								? '「観測枠を増やしても船の席が足りない」と理由を添えて増便案の承認を依頼します。履歴から各案を開き、判断の根拠と差分をあとで確認できます。'
								: 'Submit the extra sailing for review and explain why another session would leave guests stranded. History keeps the alternatives, their differences and the reasons for the choice.'}
						</li>
					</ol>
					<a
						className='lp-link'
						href={`${pagePath(lang, 'use-cases')}#capabilities`}
					>
						{ja ? '採用計画の例でも試す' : 'Compare hiring plans'}
						<ArrowRight size={16} aria-hidden />
					</a>
				</>
			}
		>
			<header className='lp-trip-heading'>
				<div>
					<h2 id='experience-heading'>
						{ja ? '60人を、8万円以内で。' : '60 guests for ¥80,000.'}
					</h2>
					<p>
						{ja
							? `${day(stargazingDay)}の計画は船2便、観測会2回。`
							: `The original plan for ${day(stargazingDay)} has two sailings and two sessions.`}
					</p>
				</div>
				<fieldset className='lp-plan-cutoff'>
					<legend>
						<History size={20} aria-hidden />
						{ja ? '試算に使う時刻表' : 'Ferry schedule for all plans'}
					</legend>
					<div className='lp-toggle'>
						{recordDates.map(date => (
							<button
								type='button'
								key={date}
								aria-pressed={date === knownOn}
								onClick={() => setPlan(plan, date)}
							>
								<time dateTime={date}>
									{ja ? `${day(date)}時点` : `As of ${day(date)}`}
								</time>
								<small>
									{ja
										? `1便${seatsOn(date)}席`
										: `${seatsOn(date)} seats / trip`}
								</small>
							</button>
						))}
					</div>
				</fieldset>
			</header>
			<fieldset
				className='lp-plan-options'
				aria-label={
					ja
						? '同じ条件で3案を比較'
						: 'Compare three plans under the same rules'
				}
			>
				{options.map(({ label, plan: option }) => {
					const { capacity, cost, passes } = evaluate(option, seats)
					return (
						<button
							type='button'
							key={label}
							aria-pressed={
								option.boats === plan.boats && option.shows === plan.shows
							}
							onClick={() => setPlan(option)}
						>
							<strong>{label}</strong>
							<span>
								{guests(capacity)} · {price(cost)}
							</span>
							<span data-ok={passes}>
								{passes
									? ja
										? '目標達成'
										: 'Meets goal'
									: ja
										? `${target - capacity}人不足`
										: `${target - capacity} short`}
							</span>
						</button>
					)
				})}
			</fieldset>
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
						<p className='lp-plan-message'>{planHint()}</p>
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
