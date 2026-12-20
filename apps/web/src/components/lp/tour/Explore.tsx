import { ArrowRight } from 'lucide-react'
import { useState } from 'react'
import { type LpLanguage, pagePath } from '../seo'
import { type Chapter, chapterImage, chapters, tourCopy } from './chapters'

export function Explore({ lang }: { lang: LpLanguage }) {
	const [scene, setScene] = useState<Chapter>('ai')
	const ja = lang === 'ja'
	return (
		<section
			className='lp-explore lp-wrap'
			id='tour'
			aria-labelledby='tour-heading'
		>
			<div className='lp-trip-title'>
				<p className='lp-kicker'>
					{ja ? '星見島の観測会' : 'Stargazing on Hoshimi Island'}
				</p>
				<h2 id='tour-heading'>
					{ja
						? '今夜、何人が星を見られる？'
						: 'How many people can go stargazing tonight?'}
				</h2>
				<p>
					{ja
						? '企画書の目標は60人。船の時刻表と天文台の予定をつないで、予算内で全員を招けるか試してみましょう。'
						: 'The plan calls for 60 guests. Check the ferry and observatory schedules to see if everyone can go within budget.'}
				</p>
			</div>
			<div className='lp-explore-art' aria-hidden='true'>
				{chapters.map(key => (
					<img
						key={key}
						data-active={scene === key}
						src={chapterImage(key)}
						alt=''
						loading='lazy'
						width='1600'
						height='1200'
					/>
				))}
			</div>
			<nav aria-labelledby='tour-heading' className='lp-explore-list'>
				{chapters.map((key, index) => {
					const stop = tourCopy[lang][key]
					return (
						<a
							key={key}
							href={pagePath(lang, key)}
							onMouseEnter={() => setScene(key)}
							onFocus={() => setScene(key)}
						>
							<span className='lp-trip-number'>0{index + 1}</span>
							<span>
								<small>{stop.label}</small>
								{stop.question}
							</span>
							<ArrowRight size={21} aria-hidden />
						</a>
					)
				})}
			</nav>
		</section>
	)
}
