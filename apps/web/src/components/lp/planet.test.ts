import { describe, expect, it } from 'vitest'
import { camera, route, satellite } from './planet'

describe('globe geometry', () => {
	it('turns a point out of sight and brings it back after a full rotation', () => {
		const front = camera(0, 0)([0, 0, 1])
		expect(front.visible).toBe(true)
		expect(front.z).toBeCloseTo(1)
		expect(camera(180, 0)([0, 0, 1]).visible).toBe(false)
		expect(camera(360, 0)([0, 0, 1]).x).toBeCloseTo(front.x)
		expect(camera(0, 70)([0, 1, 0]).visible).toBe(true)
		expect(camera(0, -70)([0, 1, 0]).visible).toBe(false)
	})

	it('keeps the endpoints on the surface and arcs above it while dragging', () => {
		const a: [number, number, number] = [1, 0, 0]
		const b: [number, number, number] = [0, 0, 1]
		const view = camera(45, 12)
		expect(view(route(a, b, 0))).toEqual(view(a))
		expect(view(route(a, b, 1))).toEqual(view(b))
		expect(Math.hypot(...route(a, b, 0.5))).toBeGreaterThan(1)
	})

	it('occludes the back of an orbit but shows it beyond the horizon', () => {
		const ring = { radius: 1.35, tilt: 75, period: 12, phase: 0.25, angle: 0 }
		expect(satellite(ring, 0).visible).toBe(true)
		expect(satellite(ring, 6).visible).toBe(false)
		const edge = satellite(ring, 3.5)
		expect(edge.z).toBeLessThan(0)
		expect(edge.visible).toBe(true)
		expect(satellite(ring, 12).y).toBeCloseTo(satellite(ring, 0).y)
	})
})
