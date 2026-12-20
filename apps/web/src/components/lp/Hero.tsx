import { ArrowDown, History, RotateCw } from 'lucide-react'
import { KnowledgeGlobe, type View } from './KnowledgeGlobe'
import { Timeline } from './Timeline'
import type { LpLanguage } from './seo'
import { type RecordDate, recordDates } from './tour/model'

export function Hero({
	lang,
	onChoose,
	knownOn,
	onChange,
}: {
	lang: LpLanguage
	onChoose: (view: View) => void
	knownOn: RecordDate
	onChange: (date: RecordDate) => void
}) {
	const ja = lang === 'ja'
	const earlier = knownOn === recordDates[0]
	function changeDate() {
		const date = earlier ? recordDates[1] : recordDates[0]
		onChange(date)
		const timeline = document.getElementById('timeline')
		if (!timeline) return
		document.getElementById(`time-${date}`)?.focus({ preventScroll: true })
		const { bottom } = timeline.getBoundingClientRect()
		if (bottom > window.innerHeight)
			timeline.scrollIntoView({ block: 'center' })
	}
	return (
		<>
			<section className='lp-hero' data-enter='' aria-labelledby='lp-headline'>
				<div className='lp-wrap'>
					<div className='lp-intro'>
						<p className='lp-kicker'>
							{ja
								? '人とAIのための世界モデル'
								: 'A world model for people and AI'}
						</p>
						<h1 id='lp-headline'>
							{ja ? (
								<>
									<span>あの日の記録から、</span>
									<span>いくつもの未来へ。</span>
								</>
							) : (
								<>
									<span>Revisit the past.</span>
									<span>Test different futures.</span>
								</>
							)}
						</h1>
						<p className='lp-lead'>
							{ja ? (
								<>
									<span>Libraryは、文書とデータをつなぎ、</span>
									<span>その日に何がわかっていたかを再現します。</span>
									<span>元の記録を変えずにシナリオを分岐させ、</span>
									<span>人とAIが同じ条件で結果を比べられます。</span>
								</>
							) : (
								'Library connects your documents and data so you can see what your team knew that day. Branch from that moment and test different plans with AI. The original records stay intact.'
							)}
						</p>
						<div className='lp-cta-row'>
							<button
								type='button'
								className='lp-btn lp-open'
								aria-controls='timeline'
								onClick={changeDate}
							>
								{earlier ? (
									<RotateCw size={18} aria-hidden />
								) : (
									<History size={18} aria-hidden />
								)}
								{earlier
									? ja
										? '時間を進めて試す'
										: 'Fast forward'
									: ja
										? '時間を戻して試す'
										: 'Rewind time'}
							</button>
							<a className='lp-btn lp-secondary' href='#product'>
								{ja ? '製品画面を見る' : 'See Library'}
								<ArrowDown size={18} aria-hidden />
							</a>
						</div>
					</div>
					<KnowledgeGlobe lang={lang} onChoose={onChoose} />
				</div>
			</section>
			<Timeline lang={lang} knownOn={knownOn} onChange={onChange} />
		</>
	)
}
