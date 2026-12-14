import { ArrowDown } from 'lucide-react'

type Jump = { id: string; label: string }

export function DetailIntro({
	title,
	description,
	jumps,
}: { title: string; description: string; jumps: Jump[] }) {
	return (
		<div className='lp-detail-head' data-enter=''>
			<div className='lp-wrap'>
				<h1>{title}</h1>
				<p className='lp-lead'>{description}</p>
				<nav aria-label={title}>
					{jumps.map(({ id, label }) => (
						<a key={id} href={`#${id}`}>
							{label}
							<ArrowDown size={16} aria-hidden />
						</a>
					))}
				</nav>
			</div>
		</div>
	)
}
