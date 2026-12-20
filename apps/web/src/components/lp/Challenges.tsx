import { ArrowRight, ArrowUpRight, Check, GitBranch, Minus } from 'lucide-react'
import { useState } from 'react'
import { checkPlans, currentIndex, district } from './district'
import { LIBRARY_MCP_GUIDE_URL } from './links'
import { type LpLanguage, pagePath } from './seo'

const copy = {
	ja: {
		title: 'AIが提案し、人が決める。',
		intro:
			'Libraryに接続したAIは、保存した版をもとに計画を提案できます。Libraryが各案を同じ式で検証し、人が理由を添えて承認します。',
		label: '2030年の緑地率の目標',
		unit: '以上',
		base: '2025年の記録',
		output: '目標を満たす案',
		pass: '目標達成',

		plans: [
			'両案とも目標に届きません。',
			'B案だけが目標を満たします。',
			'どちらの案も目標を満たします。',
		],
		more: '採用計画で試す',
		limit:
			'目標を動かして、条件を満たす案がどう変わるか試してみてください。ここでは用意した2案を使います。',
	},
	en: {
		title: 'AI proposes. People decide.',
		intro:
			'Connect an AI assistant to Library to propose plans from a saved revision. Library checks each one with the same formula. A person approves a plan and records why.',
		label: 'Minimum green space in 2030',
		unit: '',
		base: '2025 record',
		output: 'Eligible plans',
		pass: 'Meets goal',

		plans: [
			'Neither plan meets the goal.',
			'Only plan B meets the goal.',
			'Both plans meet the goal.',
		],
		more: 'Try a hiring plan',
		limit:
			'This demo uses two preset proposals. Change the target to check both again.',
	},
}

export function Challenges({ lang }: { lang: LpLanguage }) {
	const t = copy[lang]
	const ja = lang === 'ja'
	const [goal, setGoal] = useState(40)
	const results = checkPlans(goal)
	const count = results.filter(p => p.passes).length
	return (
		<section className='lp-checks' id='challenges'>
			<div className='lp-wrap'>
				<div className='lp-section-head'>
					<h2>{t.title}</h2>
					<p>{t.intro}</p>
				</div>
				<div className='lp-review'>
					<div className='lp-goal'>
						<label htmlFor='lp-target'>{t.label}</label>
						<div>
							<strong>{goal}%</strong> {t.unit}
						</div>
						<input
							id='lp-target'
							type='range'
							min={32}
							max={44}
							step={1}
							aria-valuetext={`${goal}%${t.unit}`}
							value={goal}
							onChange={event => setGoal(Number(event.target.value))}
						/>
						<div className='lp-scale'>
							<span>32%</span>
							<span>44%</span>
						</div>
						<p>{t.limit}</p>
					</div>
					<div className='lp-branches'>
						<div className='lp-base'>
							<GitBranch size={20} aria-hidden />
							<span>{t.base}</span>
							<strong>{district(currentIndex).share}%</strong>
						</div>
						<svg
							className='lp-fork'
							viewBox='0 0 500 54'
							preserveAspectRatio='none'
							fill='none'
							aria-hidden='true'
						>
							<path
								d='M250 0V10Q250 27 232 27H142Q125 27 125 44V54M250 10Q250 27 268 27H358Q375 27 375 44V54'
								stroke='currentColor'
								strokeWidth='1.6'
							/>
						</svg>
						<div className='lp-plans'>
							{results.map(plan => (
								<div
									className='lp-option'
									key={plan.id}
									data-pass={plan.passes}
								>
									<span>
										{ja ? `${plan.id}案` : `Plan ${plan.id}`}　+
										{plan.plots.length} ha
									</span>
									<strong>{plan.share}%</strong>
									<span>
										{plan.passes ? (
											<>
												<Check size={17} aria-hidden />
												{t.pass}
											</>
										) : (
											<>
												<Minus size={17} aria-hidden />
												{ja
													? `${goal - plan.share}ポイント不足`
													: `${goal - plan.share} points short`}
											</>
										)}
									</span>
								</div>
							))}
						</div>
						<output
							htmlFor='lp-target'
							aria-label={t.output}
							aria-live='polite'
						>
							{t.plans[count]}
						</output>
					</div>
				</div>
				<div className='lp-check-links'>
					<a
						className='lp-link'
						href={`${pagePath(lang, 'use-cases')}#capabilities`}
					>
						{t.more}
						<ArrowRight size={18} aria-hidden />
					</a>
					<a className='lp-link' href={LIBRARY_MCP_GUIDE_URL}>
						{ja ? 'AIとつなぐ手順（MCP）' : 'Connect via MCP (JA)'}
						<ArrowUpRight size={18} aria-hidden />
					</a>
				</div>
			</div>
		</section>
	)
}
