// The public example runs without credentials or a backend. All arithmetic
// uses integer yen. The repository feature evaluates arbitrary saved models.
export const hiringPlans = [
	{ id: 'A', april: 12, june: 0, october: 0 },
	{ id: 'B', april: 10, june: 0, october: 0 },
	{ id: 'C', april: 0, june: 12, october: 0 },
	{ id: 'D', april: 8, june: 0, october: 4 },
]

export function evaluateHiringPlan(
	plan: (typeof hiringPlans)[number],
	budget: number,
	requireApril: boolean,
) {
	const monthly = Array.from(
		{ length: 12 },
		(_, i) =>
			plan.april + (i >= 2 ? plan.june : 0) + (i >= 6 ? plan.october : 0),
	)
	const personMonths = monthly.reduce((sum, count) => sum + count, 0)
	const cost = 500_000 * personMonths
	const headcount = plan.april + plan.june + plan.october
	const checks = [
		cost <= budget,
		headcount >= 12,
		!requireApril || plan.april >= 8,
	]
	return {
		...plan,
		monthly,
		personMonths,
		cost,
		headcount,
		checks,
		passed: checks.every(Boolean),
	}
}
