// The illustrated district has one hundred equal plots. The same record drives
// the map, the equation, and the checks, including when a plan is selected.
export const revisions = [
	{
		year: 2010,
		plots: [
			0, 1, 2, 10, 11, 20, 7, 8, 9, 18, 19, 37, 38, 52, 62, 55, 65, 75, 97, 98,
		],
	},
	{ year: 2020, plots: [12, 21, 17, 29, 57, 58] },
	{ year: 2025, plots: [22, 30, 27, 39, 68, 78] },
]
export const plans = [
	{ id: 'A', plots: [31, 50, 51, 61] },
	{ id: 'B', plots: [31, 50, 51, 61, 14, 15, 24, 25] },
]
export const districtArea = 100
export const currentIndex = revisions.length - 1

export function district(index: number, plan?: (typeof plans)[number]) {
	const green = new Set(revisions.slice(0, index + 1).flatMap(r => r.plots))
	const planted = new Set(plan?.plots)
	const area = green.size + planted.size
	return {
		green,
		planted,
		area,
		share: (area * 100) / districtArea,
		year: plan ? 2030 : revisions[index].year,
	}
}

export function checkPlans(target: number) {
	return plans.map(plan => {
		const { share } = district(currentIndex, plan)
		return { ...plan, share, passes: share >= target }
	})
}
