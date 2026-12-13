import { Challenges } from '@/components/lp/Challenges'
import { Features } from '@/components/lp/Features'
import { Footer } from '@/components/lp/Footer'
import { Header } from '@/components/lp/Header'
import { Hero } from '@/components/lp/Hero'
import type { View } from '@/components/lp/KnowledgeGlobe'
import { Pricing } from '@/components/lp/Pricing'
import { UseCases } from '@/components/lp/UseCases'
import type { LpLanguage, PageName } from '@/components/lp/seo'
import { useState } from 'react'
import '@/components/lp/landing.css'
import '@/components/lp/details.css'

export type { LpLanguage } from '@/components/lp/seo'

function Home({ lang }: { lang: LpLanguage }) {
	const [view, choose] = useState<View>('connections')
	return (
		<>
			<Hero
				lang={lang}
				onChoose={key => {
					choose(key)
					document
						.getElementById(`model-${key}`)
						?.focus({ preventScroll: true })
					document.getElementById('features')?.scrollIntoView()
				}}
			/>
			<Features lang={lang} view={view} onChoose={choose} />
			<Challenges lang={lang} />
		</>
	)
}

export default function LP({
	lang,
	page = 'home',
}: { lang: LpLanguage; page?: PageName }) {
	return (
		<div className='lp' lang={lang}>
			<Header lang={lang} page={page} />
			<main id='top'>
				{page === 'home' ? (
					<Home lang={lang} />
				) : page === 'pricing' ? (
					<Pricing lang={lang} />
				) : (
					<UseCases lang={lang} />
				)}
			</main>
			<Footer lang={lang} page={page} />
		</div>
	)
}
