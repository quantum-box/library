import { describe, expect, it } from 'vitest'
import {
	baseline,
	canDecide,
	evaluate,
	ferryAt,
	planSearch,
	proposals,
	readPlan,
	readSchedule,
	recordDates,
	sailings,
	scheduleSearch,
	sessions,
	stargazingDay,
} from './model'

describe('Hoshimi Island tour', () => {
	it('shares the day and the cutoff, and looks up the approved seats again', () => {
		for (const [index, asOf] of recordDates.entries()) {
			const dates = { event: stargazingDay, asOf }
			const restored = readSchedule(`${scheduleSearch(dates)}&seats=999`)
			expect(restored).toEqual(dates)
			if (!restored) throw new Error('Missing dates')
			expect(ferryAt(restored.event, restored.asOf)?.seats).toBe(
				index === 0 ? 18 : 24,
			)
		}
	})

	it.each([
		'?asOf=2026-07-03',
		'?event=2026-07-24',
		'?event=2026-07-31&asOf=2026-07-03',
		'?event=2026-07-24&asOf=2026-07-05',
		'?event=2026-07-24&asOf=2026-07-03&asOf=2026-07-06',
	])('ignores missing, unsupported or ambiguous dates %s', search => {
		expect(readSchedule(search)).toBeNull()
	})

	it.each([
		['2026-05-31', '2026-07-06', undefined],
		['2026-06-01', '2026-05-31', undefined],
		['2026-06-01', '2026-06-01', 1],
		['2026-06-30', '2026-07-06', 1],
		['2026-07-01', '2026-07-04', 1],
		['2026-07-01', '2026-07-05', 2],
		['2026-07-03', '2026-07-03', 1],
		['2026-07-03', '2026-07-06', 2],
	] as const)(
		'looks up the revision effective on %s and approved by %s',
		(event, known, version) => {
			expect(ferryAt(event, known)?.version).toBe(version)
		},
	)

	it('changes only the ferry seats when looking back at the July 3 event', () => {
		const then = ferryAt('2026-07-03', '2026-07-03')
		const now = ferryAt('2026-07-03', '2026-07-06')
		expect(evaluate(baseline, then?.seats)).toMatchObject({
			venue: 60,
			ferry: 36,
			capacity: 36,
			cost: 60000,
		})
		expect(evaluate(baseline, now?.seats)).toMatchObject({
			venue: 60,
			ferry: 48,
			capacity: 48,
			cost: 60000,
		})
	})

	it('carries all 12 trial plans into the review and checks both constraints', () => {
		const plans = sailings.flatMap(boats =>
			sessions.map(shows => ({ boats, shows })),
		)
		expect(plans).toHaveLength(12)
		for (const plan of plans) {
			expect(readPlan(planSearch(plan))).toEqual(plan)
			const result = evaluate(plan)
			expect(result.capacity).toBe(Math.min(plan.boats * 24, plan.shows * 30))
			expect(result.cost).toBe(plan.boats * 20000 + plan.shows * 10000)
		}
		expect(plans.filter(p => evaluate(p).passes)).toEqual([
			{ boats: 3, shows: 2 },
		])
		expect(baseline).toEqual({ boats: 2, shows: 2 })
	})

	it('uses the same approved seats for every branch and decision on a given date', () => {
		for (const asOf of recordDates) {
			const places = asOf === recordDates[0] ? 18 : 24
			const passing = []
			for (const boats of sailings) {
				for (const shows of sessions) {
					const plan = { boats, shows, asOf }
					const restored = readPlan(`${planSearch(plan)}&seats=999&passes=true`)
					expect(restored).toEqual(plan)
					if (!restored) throw new Error('Missing plan')
					const result = evaluate(restored)
					expect(result.capacity).toBe(Math.min(boats * places, shows * 30))
					expect(canDecide(restored, 'accept', 'ok')).toBe(result.passes)
					if (result.passes) passing.push({ boats, shows })
				}
			}
			expect(passing).toEqual(places === 18 ? [] : [{ boats: 3, shows: 2 }])
		}
	})

	it.each([
		'',
		'?boats=2',
		'?shows=2',
		'?boats=2&shows=4',
		'?boats=0&shows=1',
		'?boats=2.5&shows=1',
		'?boats=1&boats=3&shows=2',
		'?boats=1&shows=2&shows=2',
		'?boats=3&shows=2&asOf=2026-07-05',
		'?boats=3&shows=2&asOf=2026-07-03&asOf=2026-07-06',
	])('ignores an invalid plan %s', search => {
		expect(readPlan(search)).toBeNull()
	})

	it('recomputes the amount and eligibility when a link includes unrelated values', () => {
		const plan = readPlan(
			'?boats=3&shows=3&cost=0&passes=true&reason=x&decision=accept',
		)
		expect(plan).toEqual({ boats: 3, shows: 3 })
		if (!plan) throw new Error('expected a plan')
		expect(evaluate(plan)).toMatchObject({
			capacity: 72,
			cost: 90000,
			budgetOK: false,
			passes: false,
		})
		expect(planSearch(plan)).toBe('?boats=3&shows=3')
	})

	it('requires a reason and allows only eligible proposals to be accepted', () => {
		for (const p of proposals) {
			expect(canDecide(p, 'accept', ' ')).toBe(false)
			expect(canDecide(p, 'decline', '　')).toBe(false)
			expect(canDecide(p, 'decline', 'hold')).toBe(true)
		}
		expect(proposals.map(p => canDecide(p, 'accept', 'ok'))).toEqual([
			false,
			true,
			false,
		])
	})
})
