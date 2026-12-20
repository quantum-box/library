import { GitBranch, History, Network, Pause, Play } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { mountGlobe } from './globeMotion'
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

function Earth({ lang }: { lang: LpLanguage }) {
	const ref = useRef<HTMLCanvasElement>(null)
	const controller = useRef<ReturnType<typeof mountGlobe>>()
	const [playing, setPlaying] = useState<boolean>()
	const help = useId()
	const ja = lang === 'ja'
	const label = playing
		? ja
			? '地球儀の自動回転を一時停止'
			: 'Pause globe rotation'
		: ja
			? '地球儀の自動回転を再生'
			: 'Play globe rotation'

	useEffect(() => {
		const canvas = ref.current
		if (!canvas) return
		let disposed = false
		let visible = false
		let loading = false
		const observer = new IntersectionObserver(async ([entry]) => {
			visible = entry.isIntersecting
			if (controller.current) {
				controller.current.resume(visible)
			} else if (visible && !loading) {
				loading = true
				try {
					const { mountGlobe } = await import('./globeMotion')
					if (disposed || !visible) return
					const ctx = canvas.getContext('2d')
					if (ctx) controller.current = mountGlobe(canvas, ctx, setPlaying)
				} catch {
					// Keep the server-rendered poster when the chunk is unavailable.
				} finally {
					loading = false
				}
			}
		})
		observer.observe(canvas)
		return () => {
			disposed = true
			observer.disconnect()
			controller.current?.dispose()
			controller.current = undefined
		}
	}, [])
	return (
		<>
			<canvas
				ref={ref}
				width='760'
				height='760'
				aria-label={
					ja ? '知識のつながりを描いた地球儀' : 'Globe of connected knowledge'
				}
			/>
			<img
				width='1520'
				height='1520'
				src='/brand/planet-library-earth.webp'
				alt=''
				draggable={false}
			/>
			{playing !== undefined && (
				<div className='lp-globe-control'>
					<button
						type='button'
						aria-label={label}
						title={label}
						aria-describedby={help}
						onClick={event => {
							// Safari does not focus a clicked button. Keep arrow keys on the globe.
							event.currentTarget.focus({ preventScroll: true })
							controller.current?.toggle()
						}}
						onKeyDown={event => {
							if (
								!event.altKey &&
								!event.ctrlKey &&
								!event.metaKey &&
								controller.current?.key(event.key)
							)
								event.preventDefault()
						}}
					>
						{playing ? (
							<Pause size={14} fill='currentColor' aria-hidden />
						) : (
							<Play size={14} fill='currentColor' aria-hidden />
						)}
					</button>
					<span id={help}>
						{ja ? 'ドラッグで回転' : 'Drag to rotate'}
						<span className='sr-only'>
							{ja
								? '。矢印キーでも回転できます。Homeキーで最初の位置に戻ります。'
								: '. Use the arrow keys to rotate or Home to reset.'}
						</span>
					</span>
				</div>
			)}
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
						className='lp-poster-ring'
						cx='380'
						cy='380'
						rx='382'
						ry='114'
						transform='rotate(-24 380 380)'
						opacity='.65'
					/>
					<ellipse
						className='lp-poster-ring'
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
			<Earth lang={lang} />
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
				<g className='lp-poster-ring' transform='rotate(-24 380 380)'>
					<path
						d='M-2 380a382 114 0 0 0 764 0'
						stroke='url(#lp-ring-ink)'
						strokeWidth='2'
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
