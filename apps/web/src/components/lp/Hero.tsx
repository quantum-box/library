import { ArrowDown, MousePointerClick } from 'lucide-react'
import { KnowledgeGlobe, type View } from './KnowledgeGlobe'
import type { LpLanguage } from './seo'

export function Hero({
	lang,
	onChoose,
}: { lang: LpLanguage; onChoose: (view: View) => void }) {
	const ja = lang === 'ja'
	return (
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
								<span>文書と表が、</span>
								<span>ひとつになる。</span>
							</>
						) : (
							<>
								<span>One place for</span>
								<span>docs and data.</span>
							</>
						)}
					</h1>
					<p className='lp-lead'>
						{ja ? (
							<>
								<span>Libraryは、チームの文書とデータベースを</span>
								<span>つなぐワークスペースです。</span>
								<span>企画書で日程を変えると、進捗表も更新。</span>
								<span>過去の記録をもとに、AIと別案を試せます。</span>
							</>
						) : (
							'Library brings your team’s documents and databases into one workspace. Change a date in a brief and your tracker updates too. Revisit past decisions and test new plans with AI.'
						)}
					</p>
					<div className='lp-cta-row'>
						<a className='lp-btn lp-open' href='#try'>
							{ja ? 'デモを試す' : 'Try the demo'}
							<MousePointerClick size={18} aria-hidden />
						</a>
						<a className='lp-btn lp-secondary' href='#product'>
							{ja ? '製品画面を見る' : 'See Library'}
							<ArrowDown size={18} aria-hidden />
						</a>
					</div>
				</div>
				<KnowledgeGlobe lang={lang} onChoose={onChoose} />
			</div>
		</section>
	)
}
