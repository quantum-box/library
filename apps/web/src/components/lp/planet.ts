// Perspective globe built from Natural Earth land. See scripts/land-scanlines.mjs.
// Coordinates belong to the illustration, not to the records in a visitor's Library.
import coast from './land.json'

const rad = Math.PI / 180
const radius = 262
export const initialLongitude = 118
export const planetSize = 760

// Longitudes and latitudes used for arcs between points on the globe.
const sites = [
	[139.7, 35.7],
	[103.8, 1.4],
	[77.2, 28.6],
	[151.2, -33.9],
	[121.5, 31.2],
	[37.6, 55.8],
	[116.4, 39.9],
	[174.7, -36.9],
	[106.8, -6.2],
	[100.5, 13.8],
	[90.4, 23.8],
	[55.3, 25.2],
	[126.9, 37.6],
	[114.2, 22.3],
	[135.5, 34.7],
	[18.4, -33.9],
	[28.9, 41],
	[37, -1.3],
	[104.3, 52.3],
	[113.9, 62.5],
	[-122.4, 37.8],
	[-73.9, 40.7],
	[-46.6, -23.6],
	[2.4, 48.9],
	[-99.1, 19.4],
	[-77.1, -12.1],
	[-0.1, 51.5],
	[-157.8, 21.3],
	[-70.7, -33.5],
	[-22, 64.1],
	[135.3, 48.5],
	[87.6, 43.8],
	[115.9, -31.9],
	[121, 14.6],
	[57.5, -20.1],
]
const links = [
	[0, 1],
	[0, 2],
	[0, 3],
	[0, 4],
	[0, 12],
	[0, 18],
	[0, 19],
	[0, 27],
	[0, 30],
	[1, 3],
	[1, 8],
	[1, 9],
	[1, 13],
	[1, 32],
	[2, 10],
	[2, 11],
	[2, 5],
	[2, 6],
	[3, 7],
	[3, 8],
	[3, 32],
	[4, 6],
	[4, 13],
	[4, 14],
	[4, 33],
	[5, 6],
	[5, 16],
	[5, 18],
	[5, 23],
	[5, 26],
	[6, 12],
	[6, 18],
	[6, 31],
	[8, 33],
	[9, 10],
	[9, 13],
	[10, 13],
	[10, 31],
	[11, 16],
	[11, 17],
	[11, 9],
	[11, 34],
	[12, 14],
	[13, 33],
	[15, 17],
	[15, 34],
	[16, 17],
	[16, 23],
	[16, 31],
	[17, 34],
	[18, 19],
	[18, 31],
	[19, 30],
	[19, 5],
	[20, 21],
	[20, 24],
	[20, 27],
	[21, 22],
	[21, 24],
	[21, 26],
	[21, 29],
	[22, 25],
	[22, 28],
	[22, 15],
	[23, 26],
	[24, 25],
	[25, 28],
	[26, 29],
	[27, 7],
	[30, 12],
	[30, 6],
	[31, 2],
	[32, 34],
	[7, 28],
	[0, 20],
	[3, 27],
]

type Point = [number, number, number]
const tau = Math.PI * 2

// Camera distance in Earth radii. Scale the focal length so the silhouette
// stays aligned with the poster, independent of the camera's viewing angle.
const distance = 7
const focal = radius * Math.sqrt(distance ** 2 - 1)
const horizon = 1 / distance

function vector(lon: number, lat: number): Point {
	const parallel = Math.cos(lat * rad)
	return [
		Math.sin(lon * rad) * parallel,
		Math.sin(lat * rad),
		Math.cos(lon * rad) * parallel,
	]
}

// Project a point in camera space. Far-side arcs are still visible where
// they rise above the limb. All of our geometry is on or above the surface.
function project(x: number, y: number, z: number) {
	const scale = focal / (distance - z)
	const u = x * scale
	const v = y * scale
	return {
		x: u,
		y: v,
		z,
		visible: z >= horizon || u * u + v * v >= radius * radius,
	}
}

export function camera(longitude: number, latitude: number) {
	const sl = Math.sin(longitude * rad)
	const cl = Math.cos(longitude * rad)
	const st = Math.sin(latitude * rad)
	const ct = Math.cos(latitude * rad)
	const cos = Math.cos(-0.19)
	const sin = Math.sin(-0.19)
	return ([x, y, z]: Point) => {
		const depth = x * sl + z * cl
		const u = x * cl - z * sl
		const v = depth * st - y * ct
		return project(u * cos - v * sin, u * sin + v * cos, y * st + depth * ct)
	}
}

function landPoints() {
	const points: Point[] = []
	coast.forEach((row, i) => {
		const latitude = 90 - ((i + 0.5) * 180) / coast.length
		const spacing =
			360 / Math.round(coast.length * 2 * Math.cos(latitude * rad))
		for (let j = 0; j < row.length; j += 2) {
			const start = Math.ceil(row[j] / 10 / spacing)
			for (let k = start; k * spacing < row[j + 1] / 10; k++) {
				points.push(vector(k * spacing, latitude))
			}
		}
	})
	return points
}

function gridLines() {
	const lines: Point[][] = []
	for (let lon = -180; lon < 180; lon += 15)
		lines.push(Array.from({ length: 61 }, (_, i) => vector(lon, i * 3 - 90)))
	for (let lat = -75; lat <= 75; lat += 15)
		lines.push(Array.from({ length: 121 }, (_, i) => vector(i * 3 - 180, lat)))
	return lines
}

// An elevated great-circle arc fixed to two pins, even when viewed end-on.
export function route(a: Point, b: Point, t: number): Point {
	const x = a[0] + (b[0] - a[0]) * t
	const y = a[1] + (b[1] - a[1]) * t
	const z = a[2] + (b[2] - a[2]) * t
	const span = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
	const scale = (1 + Math.sin(Math.PI * t) * span * 0.19) / Math.hypot(x, y, z)
	return [x * scale, y * scale, z * scale]
}

const orbits = [
	{ radius: 1.39, angle: -24, tilt: 74, period: 15, phase: 0.39 },
	{ radius: 1.31, angle: 36, tilt: 64, period: 23, phase: 0.11 },
]

export function satellite(orbit: (typeof orbits)[number], time: number) {
	const angle = tau * (orbit.phase - time / orbit.period)
	const side = orbit.radius * Math.sin(angle)
	return project(
		orbit.radius * Math.cos(angle),
		side * Math.cos(orbit.tilt * rad),
		side * Math.sin(orbit.tilt * rad),
	)
}

type ScreenPoint = ReturnType<typeof project>
function trace(context: CanvasRenderingContext2D, points: ScreenPoint[]) {
	let pen = false
	for (const { x, y, visible } of points) {
		if (visible) {
			if (pen) context.lineTo(x, y)
			else context.moveTo(x, y)
		}
		pen = visible
	}
}

// The sea and lighting stay put while the continents turn. Cache their
// shaded pixels, then rasterize the moving point cloud in one pass instead
// of issuing a separate drawing command for every dot.
function surface(context: CanvasRenderingContext2D) {
	const scale = context.canvas.width / planetSize
	const half = context.canvas.width / 2
	const ink = context.createRadialGradient(-110, -110, 24, -100, -125, 420)
	ink.addColorStop(0, '#80aefe')
	ink.addColorStop(0.54, '#336eff')
	ink.addColorStop(1, '#002db6')
	const sea = context.createRadialGradient(-134, -150, 12, -80, -90, 380)
	sea.addColorStop(0, '#ffffff')
	sea.addColorStop(0.5, '#e3f0ff')
	sea.addColorStop(0.77, '#adceff')
	sea.addColorStop(0.96, '#467ff8')
	sea.addColorStop(1, '#3267ef')
	const light = context.createRadialGradient(0, 0, radius * 0.6, 0, 0, radius)
	light.addColorStop(0, 'rgba(255,255,255,0)')
	light.addColorStop(0.92, 'rgba(255,255,255,.06)')
	light.addColorStop(1, 'rgba(255,255,255,.5)')
	const extent = Math.ceil(radius * scale)
	const side = extent * 2
	const start = half - extent

	function shade(color: CanvasGradient) {
		context.clearRect(-380, -380, 760, 760)
		context.save()
		context.beginPath()
		context.arc(0, 0, radius, 0, tau)
		context.clip()
		context.fillStyle = color
		context.fillRect(-radius, -radius, 2 * radius, 2 * radius)
		context.fillStyle = light
		context.fillRect(-radius, -radius, 2 * radius, 2 * radius)
		context.restore()
		return context.getImageData(start, start, side, side).data
	}

	const water = shade(sea)
	const color = shade(ink)
	const frame = context.createImageData(side, side)
	const pixels = frame.data
	const points = landPoints()
	return (view: ReturnType<typeof camera>) => {
		pixels.set(water)
		for (const point of points) {
			const { x, y, z } = view(point)
			if (z <= horizon) continue
			const r = (0.7 + 0.77 * z) * scale
			const cx = x * scale + extent - 0.5
			const cy = y * scale + extent - 0.5
			const left = Math.max(0, Math.ceil(cx - r - 0.5))
			const right = Math.min(side - 1, cx + r + 0.5)
			const top = Math.max(0, Math.ceil(cy - r - 0.5))
			const bottom = Math.min(side - 1, cy + r + 0.5)
			for (let py = top; py <= bottom; py++) {
				for (let px = left; px <= right; px++) {
					const weight = r + 0.5 - Math.sqrt((px - cx) ** 2 + (py - cy) ** 2)
					if (weight <= 0) continue
					const i = (py * side + px) * 4
					for (let j = i; j < i + 3; j++)
						pixels[j] += (color[j] - pixels[j]) * Math.min(1, weight)
				}
			}
		}
		context.putImageData(frame, start, start)
	}
}

export function createPlanet(context: CanvasRenderingContext2D) {
	// All geometry is sampled once. Only the camera and the moving lights
	// change between frames. Canvas also works on devices without WebGL.
	const drawSurface = surface(context)
	const grid = gridLines()
	const cities = sites.map(([lon, lat]) => vector(lon, lat))
	const routes = links.map(([from, to]) => ({
		from,
		to,
		path: Array.from({ length: 49 }, (_, i) =>
			route(cities[from], cities[to], i / 48),
		),
	}))
	const tracks = orbits.map(orbit =>
		Array.from({ length: 181 }, (_, i) =>
			satellite(orbit, (i / 180) * orbit.period),
		),
	)
	function marker(point: ScreenPoint, size: number, glow = false) {
		if (!point.visible) return
		const { x, y } = point
		if (glow) {
			context.fillStyle = 'rgba(56,126,255,.18)'
			context.beginPath()
			context.arc(x, y, size * 2.25, 0, tau)
			context.fill()
		}
		context.beginPath()
		context.arc(x, y, size, 0, tau)
		context.fillStyle = '#144be7'
		context.fill()
		context.strokeStyle = '#fff'
		context.lineWidth = glow ? 2.2 : 1.6
		context.stroke()
	}

	const ring = context.createLinearGradient(-370, 0, 370, 0)
	ring.addColorStop(0, '#94b3ff')
	ring.addColorStop(0.25, '#235dfa')
	ring.addColorStop(0.7, '#fff')
	ring.addColorStop(1, '#427fee')

	function orbitLights(time: number) {
		for (const [i, orbit] of orbits.entries()) {
			context.save()
			context.rotate(orbit.angle * rad)
			context.beginPath()
			trace(context, tracks[i])
			context.strokeStyle = i === 0 ? ring : 'rgba(67,120,246,.46)'
			context.lineWidth = i === 0 ? 1.85 : 0.9
			context.stroke()
			const light = satellite(orbit, time)
			if (light.visible) {
				const tail = satellite(orbit, time - 0.85)
				const trail = context.createLinearGradient(
					tail.x,
					tail.y,
					light.x,
					light.y,
				)
				trail.addColorStop(0, 'rgba(61,126,255,0)')
				trail.addColorStop(0.85, '#3876ff')
				trail.addColorStop(1, '#fff')
				context.beginPath()
				trace(
					context,
					Array.from({ length: 15 }, (_, n) =>
						satellite(orbit, time - n * 0.06),
					),
				)
				context.strokeStyle = trail
				context.lineWidth = i === 0 ? 3.4 : 2.3
				context.stroke()
				marker(
					light,
					((i === 0 ? 6.5 : 4.4) * distance) / (distance - light.z),
					true,
				)
			}
			context.restore()
		}
	}

	return (longitude: number, latitude: number, time: number) => {
		const view = camera(longitude, latitude)
		const half = planetSize / 2
		context.clearRect(-half, -half, planetSize, planetSize)
		drawSurface(view)
		context.save()
		context.beginPath()
		for (const line of grid) trace(context, line.map(view))
		context.strokeStyle = 'rgba(47,106,229,.18)'
		context.lineWidth = 0.65
		context.stroke()
		const nodes = cities.map(view)
		for (const [i, { from, to, path }] of routes.entries()) {
			if (nodes[from].z < horizon && nodes[to].z < horizon) continue
			const major = from === 0 || from === 20 || from === 21 || to === 23
			context.beginPath()
			trace(context, path.map(view))
			context.lineWidth = major ? 1.45 : 0.9
			context.strokeStyle = major ? '#134dea' : 'rgba(44,94,230,.52)'
			context.stroke()
			if (i % 3 === 0) {
				const phase = (time / 3.2 + i * 0.153) % 1
				marker(view(route(cities[from], cities[to], phase)), 2.6, true)
			}
		}
		for (const [i, point] of nodes.entries()) {
			if (point.z < horizon) continue
			const hub = i < 4 || i === 20 || i === 21 || i === 23
			marker(point, (hub ? 5.5 : 3.4) * (0.65 + point.z * 0.35))
		}
		context.restore()
		orbitLights(time)
	}
}
