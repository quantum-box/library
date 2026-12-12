import type { LpLanguage } from '@/app/lp'
import { Check, CircleMinus, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { SectionHeader } from './SectionHeader'
import { evaluateHiringPlan, hiringPlans } from './hiring'

const copy = {
	ja: {
		eyebrow: '試算デモ',
		heading: '年度内に12人、いつ採用する？',
		intro:
			'4月から翌3月まで、1人あたり月額50万円。月初に入社し、全員が年度末まで在籍する想定です。予算や条件を変えて、4案を比べてください。',
		plans: ['4月に12人', '4月に10人', '6月に12人', '4月に8人、10月に4人'],
		rules: ['予算超過', '採用人数が不足', '4月の人数が不足'],
		budget: '年間の追加予算',
		april: '4月時点で8人以上が必要',
		reset: '初期値に戻す',
		count: (n: number) => `4案のうち${n}案が条件を満たします`,
		pass: '条件を満たす',
		chart: '月ごとの在籍人数',
		cost: '年間の追加人件費',
		equation: (n: number) => `${n}人月 × 50万円`,
		months: ['4', '5', '6', '7', '8', '9', '10', '11', '12', '1', '2', '3'],
		unit: '月',
		note: 'このデモはサンプルデータを使います。変更は保存されません。',
	},
	en: {
		eyebrow: 'Interactive example',
		heading: 'When should the 12 new hires start?',
		intro:
			'Budget from April through March at ¥500,000 per person each month. Everyone starts on the first of the month and stays through March. Change the rules to compare four plans.',
		plans: [
			'12 in April',
			'10 in April',
			'12 in June',
			'8 in April, 4 in October',
		],
		rules: ['Over budget', 'Too few hires', 'Too few in April'],
		budget: 'Annual hiring budget',
		april: 'Require at least 8 people in April',
		reset: 'Reset',
		count: (n: number) => `${n} of 4 plans meet all requirements`,
		pass: 'Meets all rules',
		chart: 'Monthly headcount',
		cost: 'Additional payroll this year',
		equation: (n: number) => `${n} person-months × ¥500,000`,
		months: [
			'Apr',
			'May',
			'Jun',
			'Jul',
			'Aug',
			'Sep',
			'Oct',
			'Nov',
			'Dec',
			'Jan',
			'Feb',
			'Mar',
		],
		unit: '',
		note: 'This demo uses sample data. Your changes stay on this page.',
	},
}

export function Capabilities({ lang }: { lang: LpLanguage }) {
	const t = copy[lang]
	const [budget, setBudget] = useState(60_000_000)
	const [early, setEarly] = useState(false)
	const [index, setIndex] = useState(3)
	const plans = hiringPlans.map(plan => evaluateHiringPlan(plan, budget, early))
	const selected = plans[index]
	const money = (yen: number) =>
		lang === 'ja'
			? `${(yen / 10_000).toLocaleString('ja-JP')}万円`
			: `¥${yen / 1_000_000}M`
	const verdict = (plan: typeof selected) =>
		plan.passed
			? t.pass
			: t.rules
					.filter((_, i) => !plan.checks[i])
					.join(lang === 'ja' ? '・' : ', ')

	return (
		<section
			id='capabilities'
			className='scroll-mt-20 border-t border-slate-200 py-14 sm:py-16'
		>
			<SectionHeader
				chapter='02'
				eyebrow={t.eyebrow}
				title={t.heading}
				lead={t.intro}
			/>
			<div className='mt-8 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm'>
				<div className='flex flex-col gap-6 border-b border-slate-200 bg-slate-50 px-5 py-5 md:flex-row md:items-center md:gap-10 sm:px-8'>
					<label className='flex flex-col gap-2 text-sm font-medium md:w-2/5'>
						<span className='flex justify-between gap-3'>
							{t.budget}
							<strong className='text-blue-800 tabular-nums'>
								{money(budget)}
							</strong>
						</span>
						<input
							type='range'
							aria-label={t.budget}
							aria-valuetext={money(budget)}
							min={48_000_000}
							max={78_000_000}
							step={1_000_000}
							value={budget}
							onChange={e => setBudget(Number(e.target.value))}
							className='w-full cursor-pointer accent-blue-700'
						/>
					</label>
					<label className='flex cursor-pointer items-center gap-2.5 text-sm font-medium'>
						<input
							className='h-4 w-4 accent-blue-700'
							type='checkbox'
							checked={early}
							onChange={e => setEarly(e.target.checked)}
						/>
						{t.april}
					</label>
					<button
						type='button'
						className='flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-blue-700 md:ml-auto'
						onClick={() => {
							setBudget(60_000_000)
							setEarly(false)
							setIndex(3)
						}}
					>
						<RotateCcw className='h-3.5 w-3.5' aria-hidden />
						{t.reset}
					</button>
				</div>
				<div className='grid md:grid-cols-[1fr_1.08fr]'>
					<div className='min-w-0 p-4 sm:p-6'>
						<p
							aria-live='polite'
							className='mb-3 px-1 text-sm font-medium text-slate-700'
						>
							{t.count(plans.filter(plan => plan.passed).length)}
						</p>
						<div className='space-y-1.5'>
							{plans.map((plan, i) => (
								<button
									type='button'
									key={plan.id}
									aria-pressed={i === index}
									onClick={() => setIndex(i)}
									className={`flex w-full items-center gap-3 rounded-lg border px-3 py-3 text-left transition-colors ${i === index ? 'border-blue-600 bg-blue-50' : 'border-transparent hover:bg-slate-50'}`}
								>
									<span
										className={`shrink-0 rounded-md px-2 py-1 font-mono text-sm ${i === index ? 'bg-blue-700 text-white' : 'bg-slate-100 text-slate-600'}`}
									>
										{plan.id}
									</span>
									<span className='min-w-0 flex-1'>
										<span className='block text-sm font-semibold text-slate-900'>
											{t.plans[i]}
										</span>
										<span
											className={`mt-1 flex items-center gap-1 text-xs ${plan.passed ? 'text-emerald-800' : 'text-amber-800'}`}
										>
											{plan.passed ? (
												<Check className='h-3.5 w-3.5 shrink-0' aria-hidden />
											) : (
												<CircleMinus
													className='h-3.5 w-3.5 shrink-0'
													aria-hidden
												/>
											)}
											{verdict(plan)}
										</span>
									</span>
									<span className='text-sm tabular-nums text-slate-700'>
										{money(plan.cost)}
									</span>
								</button>
							))}
						</div>
					</div>
					<figure
						className='flex min-w-0 flex-col justify-between bg-slate-950 px-5 py-6 text-white sm:px-8 sm:py-8'
						aria-live='polite'
					>
						<figcaption className='flex flex-wrap items-baseline justify-between gap-3'>
							<strong className='font-medium'>
								{selected.id} · {t.plans[index]}
							</strong>
							<span className='text-xs text-slate-300'>{t.chart}</span>
						</figcaption>
						<div className='my-6 grid grid-cols-12 gap-1.5 sm:gap-2'>
							{selected.monthly.map((count, month) => (
								<div
									key={t.months[month]}
									className='flex min-w-0 flex-col items-center justify-end gap-1.5 font-mono text-xs tabular-nums'
								>
									<span>{count}</span>
									<span
										className='w-full rounded-t-sm bg-blue-400 transition-[height] motion-reduce:transition-none'
										style={{ height: count * 8 }}
									/>
									<span className='mt-1 text-[10px] text-slate-300 sm:text-xs'>
										{t.months[month]}
										{t.unit}
									</span>
								</div>
							))}
						</div>
						<div className='flex flex-wrap items-end justify-between gap-2 border-t border-slate-700 pt-5'>
							<div>
								<p className='text-xs text-slate-300'>{t.cost}</p>
								<p className='mt-1 text-3xl font-semibold tabular-nums'>
									{money(selected.cost)}
								</p>
							</div>
							<p className='text-sm text-slate-300'>
								{t.equation(selected.personMonths)}
							</p>
						</div>
					</figure>
				</div>
			</div>
			<p className='mt-3 text-xs text-slate-500'>{t.note}</p>
		</section>
	)
}
