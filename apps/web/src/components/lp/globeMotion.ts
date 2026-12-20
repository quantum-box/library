import { createPlanet, initialLongitude, planetSize } from './planet'

const speed = -6.5 // degrees per second
const clampTilt = (angle: number) => Math.max(-75, Math.min(75, angle))

export function mountGlobe(
	canvas: HTMLCanvasElement,
	ctx: CanvasRenderingContext2D,
	onPlayback: (playing: boolean) => void,
) {
	const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
	let playing = !motion.matches
	let visible = true
	let longitude = initialLongitude
	let tilt = 23
	let velocity = speed
	let time = 0
	let frame = 0
	let last: number | undefined
	let render: ReturnType<typeof createPlanet> | undefined
	let drag: { id: number; x: number; y: number; at: number } | undefined

	function request() {
		if (visible && !document.hidden && !frame)
			frame = requestAnimationFrame(paint)
	}

	function paint(now: number) {
		frame = 0
		const animate = playing && !drag
		if (animate && last !== undefined) {
			// Limit the work on high refresh rate displays. Use the clock for
			// both orbital motion and spin, so neither depends on frame rate.
			if (now - last < 1000 / 30 - 1) {
				request()
				return
			}
			const elapsed = Math.min(0.08, (now - last) / 1000)
			time += elapsed
			const damping = Math.exp(-3.6 * elapsed)
			longitude =
				(longitude +
					speed * elapsed +
					((velocity - speed) * (1 - damping)) / 3.6) %
				360
			velocity = speed + (velocity - speed) * damping
		}
		last = animate ? now : undefined
		if (!render) {
			const side = Math.min(
				1200,
				Math.ceil((canvas.clientWidth * window.devicePixelRatio) / 2) * 2,
			)
			if (!side) return
			canvas.width = canvas.height = side
			ctx.setTransform(
				side / planetSize,
				0,
				0,
				side / planetSize,
				side / 2,
				side / 2,
			)
			render = createPlanet(ctx)
		}
		render(longitude, tilt, time)
		if (!canvas.dataset.drawn) {
			canvas.dataset.drawn = 'true'
			onPlayback(playing)
		}
		if (animate) request()
	}

	function resume(inView: boolean) {
		visible = inView
		last = undefined
		cancelAnimationFrame(frame)
		frame = 0
		request()
	}
	function visibility() {
		resume(visible)
	}
	function playback(enabled: boolean) {
		playing = enabled
		velocity = speed
		onPlayback(playing)
		resume(visible)
	}
	function preference() {
		playback(!motion.matches)
	}
	function start(e: PointerEvent) {
		if (!e.isPrimary || e.button !== 0 || drag) return
		canvas.setPointerCapture(e.pointerId)
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp }
		velocity = 0
		last = undefined
	}
	function move(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return
		const factor = 180 / canvas.clientWidth
		const delta = (drag.x - e.clientX) * factor
		longitude = (longitude + delta) % 360
		tilt = clampTilt(tilt + (e.clientY - drag.y) * factor * 0.8)
		const rate = (1000 * delta) / Math.max(8, e.timeStamp - drag.at)
		velocity = Math.max(-135, Math.min(135, rate))
		drag.x = e.clientX
		drag.y = e.clientY
		drag.at = e.timeStamp
		request()
	}
	function stop(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return
		if (e.type !== 'pointerup' || e.timeStamp - drag.at > 75) velocity = 0
		drag = undefined
		request()
	}
	function key(key: string) {
		switch (key) {
			case 'ArrowLeft':
				longitude += 15
				break
			case 'ArrowRight':
				longitude -= 15
				break
			case 'ArrowUp':
				tilt = clampTilt(tilt - 10)
				break
			case 'ArrowDown':
				tilt = clampTilt(tilt + 10)
				break
			case 'Home':
				longitude = initialLongitude
				tilt = 23
				time = 0
				break
			default:
				return false
		}
		velocity = 0
		request()
		return true
	}
	const resize = new ResizeObserver(() => {
		render = undefined
		request()
	})
	resize.observe(canvas)
	motion.addEventListener('change', preference)
	document.addEventListener('visibilitychange', visibility)
	canvas.addEventListener('pointerdown', start)
	canvas.addEventListener('pointermove', move)
	canvas.addEventListener('pointerup', stop)
	canvas.addEventListener('pointercancel', stop)
	canvas.addEventListener('lostpointercapture', stop)
	request()

	return {
		resume,
		key,
		toggle: () => playback(!playing),
		dispose: () => {
			resize.disconnect()
			cancelAnimationFrame(frame)
			motion.removeEventListener('change', preference)
			document.removeEventListener('visibilitychange', visibility)
			canvas.removeEventListener('pointerdown', start)
			canvas.removeEventListener('pointermove', move)
			canvas.removeEventListener('pointerup', stop)
			canvas.removeEventListener('pointercancel', stop)
			canvas.removeEventListener('lostpointercapture', stop)
		},
	}
}
