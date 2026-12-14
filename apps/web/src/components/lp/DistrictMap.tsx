import { currentIndex, district, districtArea, plans } from './district'

const futurePark = district(currentIndex, plans[1])

// Each symbol uses the same 56 × 28 isometric footprint. Draw from the far
// corner to the near corner, so that towers and trees occlude their neighbours.
function PlotSymbols() {
	return (
		<defs>
			<path
				id='plot'
				d='M0 -14L28 0 0 14 -28 0Z'
				stroke='#fff'
				strokeWidth='.65'
			/>
			<g id='tree'>
				<path d='M-2 0l10 1 4-2-8-2z' fill='#14795c' opacity='.24' />
				<path d='M0 0v-10' stroke='#246557' strokeWidth='1.8' />
				<path d='M0 -4C-12 -4 -5 -23 0 -23C5 -23 12 -4 0 -4' fill='#16846f' />
				<path d='M0 -4C-12 -4 -5 -23 0 -23Z' fill='#4ac79c' />
			</g>
			<g id='park'>
				<use href='#plot' fill='#96e1b5' />
				<use href='#tree' x='-1' y='-3' />
				<use href='#tree' transform='translate(12 2) scale(.74)' />
				<use href='#tree' transform='translate(-11 2) scale(.81)' />
				<use href='#tree' transform='translate(0 8) scale(.66)' />
			</g>
			<g id='parcel'>
				<use href='#plot' fill='#e4ecf7' />
				<path
					d='M-17 0L0 -8 17 0 0 8Z'
					fill='none'
					stroke='#a0b6d6'
					strokeDasharray='2 2'
				/>
			</g>
			<g id='road'>
				<use href='#plot' fill='#c2cee4' />
				<path
					d='M-14 -7L14 7'
					stroke='white'
					strokeWidth='1.4'
					strokeDasharray='4 3'
				/>
			</g>
			<g id='crossing'>
				<use href='#plot' fill='#c2cee4' />
				<path
					d='M-14 -7L14 7M-14 7L14 -7'
					stroke='white'
					strokeWidth='1.4'
					strokeDasharray='4 3'
				/>
			</g>
			<g id='river'>
				<use href='#plot' fill='#81c8ff' />
				<path d='M-10 -3l8 4m1 -6 14 7' stroke='#d9f6ff' strokeWidth='1.2' />
			</g>
			<g id='bridge'>
				<use href='#river' />
				<path d='M-25 3L3 -11 25 -1 -3 13V9Z' fill='#7c8bae' />
				<path
					d='M-25 1L3 -13 25 -3 -3 11Z'
					fill='#c2cee4'
					stroke='#fff'
					strokeWidth='1.6'
				/>
				<path
					d='M-14 5L14 -9'
					stroke='#fff'
					strokeWidth='1.4'
					strokeDasharray='4 3'
				/>
			</g>
			<g id='roof'>
				<path
					d='M-13 -10L0 -17 14 -10 0 -3Z'
					fill='#f6fbff'
					stroke='#a3b9e1'
					strokeWidth='.6'
				/>
				<path d='M-7 -10L0 -13 7 -10 0 -7Z' fill='#cadbf4' />
			</g>
			<g id='floor'>
				<path d='M-13 -10V0L0 7V-3Z' fill='#fff' />
				<path d='M14 -10V0L0 7V-3Z' fill='#8ca9dc' />
				<path
					d='M-10 -6v4m4 -2v4m10 0v-4m4 2v-4m4 2v-4'
					stroke='#436fad'
					strokeWidth='1.6'
				/>
			</g>
			{[1, 2, 3, 5].map(height => (
				<g key={height} id={`tower${height}`}>
					<use href='#plot' fill='#d9e6fa' />
					<path d='M-2 6l17 0 11-6-16-4z' fill='#adc2e6' />
					{Array.from({ length: height }, (_, i) => (
						<use key={i} href='#floor' y={-i * 10} />
					))}
					<use href='#roof' y={-(height - 1) * 10} />
				</g>
			))}
		</defs>
	)
}

function plotType(id: number) {
	const col = id % 10
	const row = Math.floor(id / 10)
	const street = row === 4 || row === 8
	if (col === 6) return street ? 'bridge' : 'river'
	if (col === 3 && street) return 'crossing'
	if (street || col === 3) return 'road'
	if (futurePark.green.has(id) || futurePark.planted.has(id)) return 'parcel'
	return `tower${[2, 1, 3, 2, 5, 1, 2][id % 7]}`
}

export function DistrictMap({ model }: { model: ReturnType<typeof district> }) {
	return (
		<svg className='lp-city' viewBox='0 0 600 354' aria-hidden='true'>
			<PlotSymbols />
			<path d='M20 173l280 140v16L20 189Z' fill='#b5c9e6' />
			<path d='M580 173L300 313v16l280-140Z' fill='#8da8d1' />
			{Array.from({ length: districtArea }, (_, id) => {
				const x = id % 10
				const y = Math.floor(id / 10)
				const added = model.planted.has(id)
				const kind = added || model.green.has(id) ? 'park' : plotType(id)
				return (
					<g
						key={id}
						transform={`translate(${300 + (x - y) * 28} ${47 + (x + y) * 14})`}
					>
						<use
							key={kind}
							href={`#${kind}`}
							transform={kind === 'road' && x === 3 ? 'scale(-1 1)' : undefined}
							className={kind === 'park' ? 'lp-tree' : undefined}
						/>
						{added && (
							<path
								d='M0 14L28 0M0 14L-28 0'
								fill='none'
								stroke='#04583f'
								strokeWidth='2'
							/>
						)}
					</g>
				)
			})}
		</svg>
	)
}
