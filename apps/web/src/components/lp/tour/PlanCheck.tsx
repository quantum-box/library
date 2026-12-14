import { Check, Minus } from 'lucide-react'
import type { LpLanguage } from '../seo'
import { tourLabels } from './labels'
import { type Plan, budget, evaluate, target } from './model'

export function PlanCheck({ lang, plan }: { lang: LpLanguage; plan: Plan }) {
	const ja = lang === 'ja'
	const { guests, price } = tourLabels(lang)
	const { capacity, placesOK, cost, budgetOK } = evaluate(plan)
	const items = [
		{
			label: ja ? `定員 ${target}人以上` : `Capacity ≥ ${target}`,
			amount: guests(capacity),
			pass: placesOK,
			message: placesOK
				? ja
					? '人数を確保'
					: 'Enough places'
				: ja
					? `${target - capacity}人不足`
					: `${target - capacity} short`,
		},
		{
			label: ja ? `予算 ${price(budget)}以内` : `Cost ≤ ${price(budget)}`,
			amount: price(cost),
			pass: budgetOK,
			message: budgetOK
				? ja
					? '予算内'
					: 'Within budget'
				: ja
					? `${price(cost - budget)}超過`
					: `${price(cost - budget)} over`,
		},
	]
	return (
		<dl className='lp-plan-check'>
			{items.map(({ label, amount, pass, message }) => (
				<div key={label}>
					<dt>{label}</dt>
					<dd>
						<strong>{amount}</strong>
						<span data-ok={pass}>
							{pass ? (
								<Check size={16} aria-hidden />
							) : (
								<Minus size={16} aria-hidden />
							)}
							{message}
						</span>
					</dd>
				</div>
			))}
		</dl>
	)
}
