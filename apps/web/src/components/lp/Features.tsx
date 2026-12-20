import { ArrowDown, ArrowRight, Map as MapIcon } from 'lucide-react'
import { useState } from 'react'
import { DistrictMap } from './DistrictMap'
import { type View, icons, views } from './KnowledgeGlobe'
import {
	currentIndex,
	district,
	districtArea,
	plans,
	revisions,
} from './district'
import type { LpLanguage } from './seo'

const copy = {
	ja: {
		title: 'ひとつの街の、過去と未来。',
		intro:
			'記録同士のつながりと、いつ何が変わったかを一緒に残す。これがLibraryの世界モデルです。街の地図と緑地台帳で試してみましょう。',
		connections: [
			'知識をつなぐ',
			'街の面積は地図から、緑地の面積は台帳から。2つの記録をつなぐと、街に占める緑地の割合がわかります。',
		],
		history: [
			'時間をさかのぼる',
			'年を選ぶと、地図と台帳が一緒に切り替わります。15年間で、どこに緑が増えたでしょうか。',
		],
		futures: [
			'未来を分岐させる',
			'2025年の記録を起点に、緑地を4 ha増やす案と8 ha増やす案を比べます。どちらを試しても元の地図は残ります。',
		],
		next: '2つの案を検証する',
		share: '緑地率',
		area: '緑地台帳',
		city: '街の面積',
		record: '土地利用図',
		proposal: '計画案',
		year: '記録年',
		which: '計画案の選択',
		data: '街の緑地の記録',
		stage: '世界モデルの見方',
	},
	en: {
		title: 'One town, many possible futures.',
		intro:
			'Library’s world model keeps track of how records connect and how they change over time. Try it with a town map and its parks register.',
		connections: [
			'Connect the records',
			'Link the map to the parks register to see how much of the town is green and where the figures came from.',
		],
		history: [
			'Revisit the past',
			'Choose a year. The map and the register move together, so you can check a decision against the figures available then.',
		],
		futures: [
			'Branch into the future',
			'Test two plans for new parks, adding four or eight hectares. Both keep the original 2025 records intact.',
		],
		next: 'Check both plans',
		share: 'Green space',
		area: 'Parks register',
		city: 'Town area',
		record: 'Land use',
		proposal: 'Proposal',
		year: 'Record year',
		which: 'Choose a plan',
		data: 'Green space by year',
		stage: 'Views of the world model',
	},
}

export function Features({
	lang,
	view,
	onChoose,
}: { lang: LpLanguage; view: View; onChoose: (v: View) => void }) {
	const t = copy[lang]
	const ja = lang === 'ja'
	const [year, setYear] = useState(0)
	const [plan, setPlan] = useState(1)
	const model = district(
		view === 'history' ? year : currentIndex,
		view === 'futures' ? plans[plan] : undefined,
	)
	const date = (n: number) => n + (ja ? '年' : '')
	return (
		<section id='features' className='lp-model' aria-labelledby='model-title'>
			<div className='lp-wrap'>
				<div className='lp-section-head'>
					<h2 id='model-title'>{t.title}</h2>
					<p>{t.intro}</p>
				</div>
				<div className='lp-explorer'>
					<div className='lp-views'>
						<fieldset aria-label={t.stage}>
							{views.map(key => {
								const Icon = icons[key]
								return (
									<button
										key={key}
										type='button'
										id={`model-${key}`}
										aria-pressed={view === key}
										aria-controls='lp-atlas'
										onClick={() => onChoose(key)}
									>
										<Icon size={22} aria-hidden />
										<span>{t[key][0]}</span>
										<ArrowRight size={20} aria-hidden />
									</button>
								)
							})}
						</fieldset>
						<p>{t[view][1]}</p>
						<a className='lp-link' href='#challenges'>
							{t.next}
							<ArrowDown size={16} aria-hidden />
						</a>
					</div>
					<figure className='lp-atlas' id='lp-atlas' aria-label={t.data}>
						<div className='lp-atlas-top' aria-live='polite' aria-atomic='true'>
							<span>
								<MapIcon size={18} aria-hidden />
								{view === 'futures' ? t.proposal : t.record} &nbsp; / &nbsp;{' '}
								{date(model.year)}
							</span>
							<span>
								{t.share} <strong>{model.share}%</strong>
							</span>
						</div>
						<DistrictMap model={model} />
						{view === 'connections' ? (
							<div className='lp-relation'>
								<span>
									{t.area}
									<strong>{model.area} ha</strong>
								</span>
								<b>÷</b>
								<span>
									{t.city}
									<strong>{districtArea} ha</strong>
								</span>
								<b>=</b>
								<span>
									{t.share}
									<strong>{model.share}%</strong>
								</span>
							</div>
						) : view === 'history' ? (
							<fieldset className='lp-choices lp-years' aria-label={t.year}>
								{revisions.map((revision, i) => (
									<button
										key={revision.year}
										type='button'
										aria-pressed={year === i}
										onClick={() => setYear(i)}
									>
										{date(revision.year)}
										<span>{district(i).area} ha</span>
									</button>
								))}
							</fieldset>
						) : (
							<fieldset className='lp-choices' aria-label={t.which}>
								{plans.map((p, i) => (
									<button
										key={p.id}
										type='button'
										aria-pressed={plan === i}
										onClick={() => setPlan(i)}
									>
										{ja ? `${p.id}案` : `Plan ${p.id}`}　+{p.plots.length} ha
									</button>
								))}
							</fieldset>
						)}
					</figure>
				</div>
			</div>
		</section>
	)
}
