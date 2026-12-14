// This is the published RC range. RU prices depend on the workload.
export const requestRate = { min: 2, max: 10 }

export function estimateRequests(input: string) {
	const value = input.trim().normalize('NFKC')
	if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value))
		return { error: 'invalid' as const }
	const requests = Number(value.replace(/,/g, ''))
	if (!Number.isSafeInteger(requests * requestRate.max))
		return { error: 'tooLarge' as const }
	return {
		requests,
		low: requests * requestRate.min,
		high: requests * requestRate.max,
	}
}
