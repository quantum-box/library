import { describe, expect, it } from 'vitest'
import { estimateRequests } from './request-cost'

describe('RC monthly estimate', () => {
	it.each(['1000', '1,000', ' １，０００ ', '１０００'])(
		'supports whole requests in %s',
		input => {
			expect(estimateRequests(input)).toEqual({
				requests: 1000,
				low: 2000,
				high: 10000,
			})
		},
	)
	it('handles zero and irregular volumes without rounding', () => {
		expect(estimateRequests('0')).toEqual({ requests: 0, low: 0, high: 0 })
		expect(estimateRequests('10,001')).toEqual({
			requests: 10001,
			low: 20002,
			high: 100010,
		})
	})
	it.each([
		'',
		' ',
		'-1',
		'1.0',
		'1.5',
		'1e5',
		'5,00',
		'1,000,00',
		'3 RC',
		'1 00',
	])('does not quote invalid volumes (%s)', input => {
		expect(estimateRequests(input)).toEqual({ error: 'invalid' })
	})
	it('never rounds costs outside safe integer precision', () => {
		expect(estimateRequests('900719925474100')).toEqual({ error: 'tooLarge' })
	})
})
