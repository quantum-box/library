import { Challenges } from '@/components/lp/Challenges'
import { Features } from '@/components/lp/Features'
import { Footer } from '@/components/lp/Footer'
import { Header } from '@/components/lp/Header'
import { Hero } from '@/components/lp/Hero'
import type { View } from '@/components/lp/KnowledgeGlobe'
import { Pricing } from '@/components/lp/Pricing'
import { ProductShowcase } from '@/components/lp/ProductShowcase'
import { RecordDemo } from '@/components/lp/RecordDemo'
import { UseCases } from '@/components/lp/UseCases'
import type { LpLanguage, PageName } from '@/components/lp/seo'
import { Connections } from '@/components/lp/tour/Connections'
import { Explore } from '@/components/lp/tour/Explore'
import { History } from '@/components/lp/tour/History'
import { Review } from '@/components/lp/tour/Review'
import { Scenarios } from '@/components/lp/tour/Scenarios'
import {
	type Plan,
	type ScheduleDates,
	planSearch,
	readPlan,
	readSchedule,
	recordDates,
	scheduleSearch,
	stargazingDay,
} from '@/components/lp/tour/model'
import { useEffect, useState } from 'react'
import '@/components/lp/landing.css'
import '@/components/lp/timeline.css'
import '@/components/lp/details.css'
import '@/components/lp/product.css'
import '@/components/lp/record-demo.css'
import '@/components/lp/tour/tour.css'

export type { LpLanguage } from '@/components/lp/seo'

function Home({
	lang,
	schedule,
	onScheduleChange,
}: {
	lang: LpLanguage
	schedule: ScheduleDates | null
	onScheduleChange: (dates: ScheduleDates) => void
}) {
	const [view, choose] = useState<View>('connections')
	return (
		<>
			<Hero
				lang={lang}
				knownOn={schedule?.asOf ?? recordDates[1]}
				onChange={asOf => onScheduleChange({ event: stargazingDay, asOf })}
				onChoose={key => {
					choose(key)
					document
						.getElementById(`model-${key}`)
						?.focus({ preventScroll: true })
					document.getElementById('features')?.scrollIntoView()
				}}
			/>
			<RecordDemo lang={lang} />
			<ProductShowcase lang={lang} />
			<Explore lang={lang} />
			<Features lang={lang} view={view} onChoose={choose} />
			<Challenges lang={lang} />
		</>
	)
}

const pages = {
	home: Home,
	'use-cases': UseCases,
	pricing: Pricing,
	connections: Connections,
	history: History,
	scenarios: Scenarios,
	ai: Review,
}

export default function LP({
	lang,
	page = 'home',
}: { lang: LpLanguage; page?: PageName }) {
	const Content = pages[page]
	// Both sides of the comparison and the language link use the same inputs.
	// Read a shared plan after hydration so that page HTML stays independent of the query.
	const [personal, setPersonal] = useState<Plan | null>(null)
	const [schedule, setSchedule] = useState<ScheduleDates | null>(null)
	useEffect(() => {
		if (page === 'ai' || page === 'scenarios')
			setPersonal(readPlan(window.location.search))
		if (page === 'history' || page === 'home') {
			const dates = readSchedule(window.location.search)
			if (page === 'history' || dates?.event === stargazingDay)
				setSchedule(dates)
		}
	}, [page])
	function changeSchedule(dates: ScheduleDates) {
		setSchedule(dates)
		const url = new URL(window.location.href)
		url.searchParams.set('event', dates.event)
		url.searchParams.set('asOf', dates.asOf)
		window.history.replaceState(window.history.state, '', url)
	}
	const localeSuffix = schedule
		? `${scheduleSearch(schedule)}#${page === 'home' ? 'timeline' : 'experience'}`
		: personal
			? `${planSearch(personal)}#experience`
			: ''
	return (
		<div className='lp' lang={lang}>
			<Header lang={lang} page={page} localeSuffix={localeSuffix} />
			<main id='top'>
				<Content
					lang={lang}
					personal={personal}
					onPlanChange={setPersonal}
					schedule={schedule}
					onScheduleChange={changeSchedule}
				/>
			</main>
			<Footer lang={lang} page={page} />
		</div>
	)
}
