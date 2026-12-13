import { ArrowDown } from 'lucide-react'
import { OpenLibrary } from './Header'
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
					<p className='lp-kicker' lang='en'>
						Planet Library
					</p>
					<h1 id='lp-headline'>
						{ja ? (
							<>
								<span>人とAIのための</span>
								<span>世界モデル。</span>
							</>
						) : (
							<>
								<span>A world model</span>
								<span>for people and AI.</span>
							</>
						)}
					</h1>
					<p className='lp-lead'>
						{ja ? (
							<>
								知識をつなぎ、過去のある日を再現する。
								<br />
								同じ事実から、いくつもの未来を試す。
							</>
						) : (
							'Connect records and revisit any saved moment. People and AI can start from the same facts and test different futures.'
						)}
					</p>
					<div className='lp-cta-row'>
						<OpenLibrary lang={lang} />
						<a className='lp-btn lp-secondary' href='#features'>
							{ja ? '仕組みを体験する' : 'Try the model'}
							<ArrowDown size={18} aria-hidden />
						</a>
					</div>
				</div>
				<KnowledgeGlobe lang={lang} onChoose={onChoose} />
			</div>
		</section>
	)
}
