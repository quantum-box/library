import { describe, expect, it } from 'vitest'
import { evaluateHiringPlan, hiringPlans } from './hiring'

describe('April–March example', () => {
	it('counts the full starting month, stays within integer yen and rechecks every plan', () => {
		const plans = hiringPlans.map(plan =>
			evaluateHiringPlan(plan, 60_000_000, false),
		)
		expect(plans.map(plan => plan.cost)).toEqual([
			72_000_000, 60_000_000, 60_000_000, 60_000_000,
		])
		expect(plans.filter(plan => plan.passed).map(plan => plan.id)).toEqual([
			'C',
			'D',
		])
		expect(plans[3].monthly).toEqual([8, 8, 8, 8, 8, 8, 12, 12, 12, 12, 12, 12])
		expect(
			hiringPlans
				.filter(plan => evaluateHiringPlan(plan, 60_000_000, true).passed)
				.map(plan => plan.id),
		).toEqual(['D'])
		expect(
			hiringPlans.some(
				plan => evaluateHiringPlan(plan, 59_999_999, false).passed,
			),
		).toBe(false)
		expect(evaluateHiringPlan(hiringPlans[0], 72_000_000, true).passed).toBe(
			true,
		)
	})
})
