import { GitBranch, History, Network } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { LpLanguage } from './seo'

export const views = ['connections', 'history', 'futures'] as const
export type View = (typeof views)[number]
export const icons = {
	connections: Network,
	history: History,
	futures: GitBranch,
}

const labels = {
	ja: {
		connections: '知識のつながり',
		history: '時間の流れ',
		futures: '未来の分岐',
	},
	en: {
		connections: 'Connections',
		history: 'History',
		futures: 'Possible futures',
	},
}

// The still and the interactive canvas share the same map and projection.
// Ordinary page views never load the coordinates or start a render loop.
function Earth() {
	const ref = useRef<HTMLCanvasElement>(null)
	useEffect(() => {
		const canvas = ref.current
		if (!canvas) return
		let drag: { id: number; x: number; y: number; width: number } | null = null
		let offset = 0
		let tilt = 23
		let frame = 0
		let draw: (() => void) | undefined
		let disposed = false
		let started = false
		function paint() {
			frame = 0
			draw?.()
		}
		async function activate() {
			if (!canvas || started) return
			started = true
			try {
				const { createPlanet, initialLongitude, planetSize } = await import(
					'./planet'
				)
				if (disposed) return
				const context = canvas.getContext('2d')
				if (!context) return
				const side = Math.min(
					planetSize * 2,
					Math.ceil(canvas.clientWidth * window.devicePixelRatio),
				)
				canvas.width = side
				canvas.height = side
				context.scale(side / planetSize, side / planetSize)
				context.translate(planetSize / 2, planetSize / 2)
				const render = createPlanet(context)
				draw = () => {
					render(initialLongitude + offset, tilt)
					canvas.dataset.drawn = 'true'
				}
				if (offset !== 0 || tilt !== 23) paint()
			} catch {
				// The server-rendered atlas stays visible when offline.
				started = false
			}
		}
		function start(e: PointerEvent) {
			if (!canvas || !e.isPrimary || e.button !== 0) return
			void activate()
			drag = {
				id: e.pointerId,
				x: e.clientX,
				y: e.clientY,
				width: canvas.clientWidth,
			}
			canvas.setPointerCapture(e.pointerId)
		}
		function move(e: PointerEvent) {
			if (!drag || drag.id !== e.pointerId) return
			offset = (offset - ((e.clientX - drag.x) * 200) / drag.width) % 360
			if (e.pointerType !== 'touch')
				tilt = Math.max(
					-75,
					Math.min(75, tilt + ((e.clientY - drag.y) * 160) / drag.width),
				)
			drag.x = e.clientX
			drag.y = e.clientY
			if (!frame && draw) frame = requestAnimationFrame(paint)
		}
		function stop() {
			drag = null
		}
		canvas.addEventListener('pointerdown', start)
		canvas.addEventListener('pointermove', move)
		canvas.addEventListener('lostpointercapture', stop)
		return () => {
			disposed = true
			cancelAnimationFrame(frame)
			canvas.removeEventListener('pointerdown', start)
			canvas.removeEventListener('pointermove', move)
			canvas.removeEventListener('lostpointercapture', stop)
		}
	}, [])
	return (
		<>
			<canvas ref={ref} width='760' height='760' />
			<img
				width='1520'
				height='1520'
				src='/brand/planet-library-earth.webp'
				alt=''
				draggable={false}
			/>
		</>
	)
}

export function KnowledgeGlobe({
	lang,
	onChoose,
}: { lang: LpLanguage; onChoose: (view: View) => void }) {
	return (
		<div className='lp-orbit' data-enter-media=''>
			<svg
				viewBox='0 0 760 760'
				fill='none'
				aria-hidden='true'
				className='lp-orbit-back'
			>
				<g stroke='#749cf5' strokeWidth='0.85'>
					<circle
						cx='380'
						cy='380'
						r='322'
						opacity='.44'
						strokeDasharray='2 6'
					/>
					<ellipse
						cx='380'
						cy='380'
						rx='382'
						ry='114'
						transform='rotate(-24 380 380)'
						opacity='.65'
					/>
					<ellipse
						cx='380'
						cy='380'
						rx='352'
						ry='175'
						transform='rotate(36 380 380)'
						opacity='.55'
					/>
					<ellipse
						cx='380'
						cy='380'
						rx='329'
						ry='154'
						transform='rotate(-55 380 380)'
						opacity='.85'
						strokeDasharray='3 4'
					/>
				</g>
				{[
					[93, 199],
					[68, 503],
					[532, 65],
					[629, 629],
					[602, 82],
					[103, 288],
					[93, 560],
					[670, 208],
					[264, 658],
					[621, 119],
					[71, 377],
					[58, 352],
					[449, 704],
					[46, 237],
					[541, 649],
					[189, 100],
					[116, 389],
					[319, 80],
					[695, 345],
					[685, 413],
					[185, 644],
				].map(([x, y], i) => (
					<circle
						key={`${x}-${y}`}
						cx={x}
						cy={y}
						r={i % 3 === 1 ? 2.4 : 1.5}
						fill='#3575f4'
						opacity={i % 3 === 0 ? 0.85 : 0.4}
					/>
				))}
			</svg>
			<Earth />
			<svg
				viewBox='0 0 760 760'
				fill='none'
				aria-hidden='true'
				className='lp-orbit-front'
			>
				<defs>
					<linearGradient id='lp-ring-ink' x1='0%' y1='0%' x2='100%' y2='0%'>
						<stop stopColor='#8daeff' />
						<stop offset='.24' stopColor='#235dfa' />
						<stop offset='.73' stopColor='#fff' />
						<stop offset='1' stopColor='#427fee' />
					</linearGradient>
				</defs>
				<g transform='rotate(-24 380 380)'>
					<path
						d='M-2 380a382 114 0 0 0 764 0'
						id='lp-orbit-path'
						stroke='url(#lp-ring-ink)'
						strokeWidth='2'
					/>
					<use
						href='#lp-orbit-path'
						className='lp-spark'
						stroke='#fff'
						strokeLinecap='round'
						strokeDasharray='32 1000'
						strokeWidth='3'
					/>
					<circle
						cx='105'
						cy='459'
						r='8'
						fill='#2457ef'
						stroke='white'
						strokeWidth='2.5'
					/>
					<circle
						cx='699'
						cy='443'
						r='6'
						fill='#3169fa'
						stroke='white'
						strokeWidth='2'
					/>
				</g>
				<path
					d='M28 380h14M35 373v14m657-79h14m-7-7v14M490 711h12m-6-6v12'
					stroke='#5788f9'
					opacity='.6'
				/>
			</svg>
			{views.map(view => {
				const Icon = icons[view]
				return (
					<button
						type='button'
						key={view}
						className={`lp-orbit-key ${view}`}
						aria-controls='features'
						onClick={() => onChoose(view)}
					>
						<Icon size={18} aria-hidden />
						{labels[lang][view]}
					</button>
				)
			})}
		</div>
	)
}
