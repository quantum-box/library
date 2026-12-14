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
								Libraryは、文書とデータをつなぐ
								<br />
								ワークスペースです。過去の記録をたどり、
								<br />
								人とAIが同じ条件で未来を試せます。
							</>
						) : (
							'Library is a workspace for connected documents and data. People and AI can revisit the same records and test different futures.'
						)}
					</p>
					<div className='lp-cta-row'>
						<OpenLibrary lang={lang} />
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
