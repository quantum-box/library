// Orthographic projection of Natural Earth land. See scripts/land-scanlines.mjs.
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
]

function vector(lon: number, lat: number) {
	const parallel = Math.cos(lat * rad)
	return [
		Math.sin(lon * rad) * parallel,
		Math.sin(lat * rad),
		Math.cos(lon * rad) * parallel,
	]
}

// Even spacing on parallels, sampled once. Dragging only changes the view matrix.
function landPoints() {
	const points: number[][] = []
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

export function createPlanet(context: CanvasRenderingContext2D) {
	const points = landPoints()
	const cities = sites.map(([lon, lat]) => vector(lon, lat))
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

	return (longitude: number, latitude = 23) => {
		const sl = Math.sin(longitude * rad)
		const cl = Math.cos(longitude * rad)
		const st = Math.sin(latitude * rad)
		const ct = Math.cos(latitude * rad)
		function project([x, y, z]: number[]) {
			const depth = x * sl + z * cl
			return [
				(x * cl - z * sl) * radius,
				(depth * st - y * ct) * radius,
				y * st + depth * ct,
			]
		}

		context.clearRect(-380, -380, planetSize, planetSize)
		context.save()
		context.rotate(-0.19)
		context.beginPath()
		context.arc(0, 0, radius, 0, 2 * Math.PI)
		context.fillStyle = sea
		context.fill()
		context.save()
		context.clip()
		context.beginPath()
		for (let lon = -180; lon < 180; lon += 15) {
			for (let lat = -90; lat <= 90; lat += 2) {
				const [x, y, z] = project(vector(lon, lat))
				if (lat === -90 || z < 0) context.moveTo(x, y)
				else context.lineTo(x, y)
			}
		}
		for (let lat = -75; lat <= 75; lat += 15) {
			for (let lon = -180; lon <= 180; lon += 2) {
				const [x, y, z] = project(vector(lon, lat))
				if (lon === -180 || z < 0) context.moveTo(x, y)
				else context.lineTo(x, y)
			}
		}
		context.strokeStyle = 'rgba(47,106,229,.18)'
		context.lineWidth = 0.65
		context.stroke()
		context.fillStyle = ink
		let batch = 0
		context.beginPath()
		for (const [px, py, pz] of points) {
			const depth = px * sl + pz * cl
			const z = py * st + depth * ct
			if (z <= 0) continue
			const x = (px * cl - pz * sl) * radius
			const y = (depth * st - py * ct) * radius
			const size = 0.75 + 0.63 * z
			context.moveTo(x + size, y)
			context.arc(x, y, size, 0, Math.PI * 2)
			// Many disjoint subpaths in one fill make the rasterizer do unnecessary work.
			if (++batch === 80) {
				context.fill()
				context.beginPath()
				batch = 0
			}
		}
		context.fill()
		context.fillStyle = light
		context.fillRect(-radius, -radius, 2 * radius, 2 * radius)
		context.restore()
		const nodes = cities.map(project)
		for (const [i, j] of links) {
			const a = nodes[i]
			const b = nodes[j]
			if (a[2] < -0.35 || b[2] < -0.35) continue
			const height = Math.hypot(a[0] - b[0], a[1] - b[1]) / radius
			let visible = false
			context.beginPath()
			for (let n = 0; n <= 40; n++) {
				const t = n / 40
				const x = (a[0] * (1 - t) + b[0] * t) / radius
				const y = (a[1] * (1 - t) + b[1] * t) / radius
				const z = a[2] * (1 - t) + b[2] * t
				const scale =
					(1 + Math.sin(t * Math.PI) * height * 0.19) / Math.hypot(x, y, z)
				if (z < 0 && Math.hypot(x, y) * scale < 1) {
					visible = false
					continue
				}
				if (visible) context.lineTo(x * radius * scale, y * radius * scale)
				else context.moveTo(x * radius * scale, y * radius * scale)
				visible = true
			}
			context.lineWidth = i === 0 ? 1.4 : 0.85
			context.strokeStyle = i === 0 ? '#134dea' : 'rgba(44,94,230,.50)'
			context.stroke()
		}
		for (const [i, [x, y, z]] of nodes.entries()) {
			if (z < 0.04) continue
			const r = i < 4 ? 5 : 3
			context.fillStyle = '#144be7'
			context.strokeStyle = '#fff'
			context.lineWidth = 1.7
			context.beginPath()
			context.arc(x, y, r, 0, 2 * Math.PI)
			context.fill()
			context.stroke()
		}
		context.restore()
	}
}
