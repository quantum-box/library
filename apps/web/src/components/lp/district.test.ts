import { describe, expect, it } from 'vitest'
import {
	checkPlans,
	currentIndex,
	district,
	districtArea,
	plans,
	revisions,
} from './district'

describe('town model', () => {
	it('adds distinct one-hectare plots by year and keeps proposals separate', () => {
		const historical = revisions.map((_, index) => district(index))
		expect(historical.map(m => [m.year, m.share])).toEqual([
			[2010, 20],
			[2020, 26],
			[2025, 32],
		])
		const baseline = historical[currentIndex]
		const options = plans.map(p => district(currentIndex, p))
		expect(options.map(m => [m.year, m.share])).toEqual([
			[2030, 36],
			[2030, 40],
		])
		for (const m of [...historical, ...options]) {
			const all = new Set([...m.green, ...m.planted])
			expect(all.size).toBe(m.area)
			expect([...all].every(id => id >= 0 && id < districtArea)).toBe(true)
			expect(m.share).toBe((m.area * 100) / districtArea)
		}
		for (const m of options) expect(m.green).toEqual(baseline.green)
		expect(district(currentIndex)).toEqual(baseline)
		expect(baseline.planted.size).toBe(0)
	})
	it.each([
		[32, [true, true]],
		[36, [true, true]],
		[37, [false, true]],
		[40, [false, true]],
		[44, [false, false]],
	] as const)(
		'evaluates both plans against a %d percent goal',
		(target, passed) => {
			const results = checkPlans(target)
			expect(results.map(p => p.passes)).toEqual(passed)
			expect(results.map(p => p.share)).toEqual([36, 40])
		},
	)
})
