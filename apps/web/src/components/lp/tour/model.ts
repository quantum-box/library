// All four chapters use the same fictional event. No live Library records or
// AI calls are involved. ISO dates here are calendar days in the same locale.
export const ferryRevisions = [
	{ version: 1, effective: '2026-06-01', approved: '2026-06-01', seats: 18 },
	{ version: 2, effective: '2026-07-01', approved: '2026-07-05', seats: 24 },
] as const

export function ferryAt(eventDay: string, knownOn: string) {
	return [...ferryRevisions]
		.reverse()
		.find(r => r.effective <= eventDay && r.approved <= knownOn)
}

export const currentFerry = ferryRevisions[1]
export const stargazingDay = '2026-07-24'
export const eventDates = ['2026-06-30', '2026-07-03', stargazingDay]
export const recordDates = ['2026-07-03', '2026-07-06'] as const
export type RecordDate = (typeof recordDates)[number]
export type ScheduleDates = { event: string; asOf: RecordDate }

function readCutoff(query: URLSearchParams) {
	const dates = query.getAll('asOf')
	if (dates.length === 1) return recordDates.find(day => day === dates[0])
}

export function seatsOn(asOf: RecordDate = recordDates[1]) {
	const revision = ferryAt(stargazingDay, asOf)
	if (!revision) throw new Error('Missing schedule for the stargazing event')
	return revision.seats
}

// The link identifies the two dates, never a capacity or revision to trust.
export function scheduleSearch(dates: ScheduleDates) {
	return `?${new URLSearchParams(dates)}`
}

export function readSchedule(search: string): ScheduleDates | null {
	const query = new URLSearchParams(search)
	const event = query.get('event')
	const asOf = readCutoff(query)
	if (
		!event ||
		!asOf ||
		!eventDates.includes(event) ||
		query.getAll('event').length !== 1
	)
		return null
	return { event, asOf }
}

export const observatory = { places: 30, perSession: 10_000 }
export const sailingCost = 20_000
export const target = 60
export const budget = 80_000
export const sailings = [1, 2, 3, 4]
export const sessions = [1, 2, 3]
export type Plan = { boats: number; shows: number; asOf?: RecordDate }
export const extraSailing: Plan = { boats: 3, shows: 2 }
export const proposals = [
	{ boats: 2, shows: 2 },
	extraSailing,
	{ boats: 3, shows: 3 },
]
export const baseline = proposals[0]
export const extraSession: Plan = { ...baseline, shows: baseline.shows + 1 }

export function evaluate(plan: Plan, seats: number = seatsOn(plan.asOf)) {
	const ferry = plan.boats * seats
	const venue = plan.shows * observatory.places
	const capacity = Math.min(ferry, venue)
	const cost = plan.boats * sailingCost + plan.shows * observatory.perSession
	const placesOK = capacity >= target
	const budgetOK = cost <= budget
	return {
		ferry,
		venue,
		capacity,
		cost,
		placesOK,
		budgetOK,
		passes: placesOK && budgetOK,
	}
}

export type Decision = 'accept' | 'decline'

export function canDecide(plan: Plan, decision: Decision, reason: string) {
	return (
		reason.trim().length > 0 &&
		(decision === 'decline' || evaluate(plan).passes)
	)
}

// Only the two editable inputs and an optional cutoff travel with a plan.
// Reconstruct the approved schedule and recalculate both checks locally.
export function readPlan(search: string): Plan | null {
	const query = new URLSearchParams(search)
	const boats = sailings.find(n => String(n) === query.get('boats'))
	const shows = sessions.find(n => String(n) === query.get('shows'))
	const asOf = readCutoff(query)
	if (
		!boats ||
		!shows ||
		(query.has('asOf') && !asOf) ||
		query.getAll('boats').length !== 1 ||
		query.getAll('shows').length !== 1
	)
		return null
	return asOf ? { boats, shows, asOf } : { boats, shows }
}
export function planSearch(plan: Plan) {
	const query = new URLSearchParams({
		boats: String(plan.boats),
		shows: String(plan.shows),
	})
	if (plan.asOf) query.set('asOf', plan.asOf)
	return `?${query}`
}
