import { ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { LIBRARY_MCP_GUIDE_URL, LIBRARY_USER_GUIDE_URL } from '../links'
import { type LpLanguage, pagePath } from '../seo'
import { type Chapter, chapterImage, chapters, tourCopy } from './chapters'

type Props = {
	lang: LpLanguage
	name: Chapter
	children: ReactNode
	visual?: ReactNode
	instructions: ReactNode
	action?: string
	nextSearch?: string
}
export function ChapterLayout({
	lang,
	name,
	children,
	visual,
	instructions,
	action,
	nextSearch = '',
}: Props) {
	const ja = lang === 'ja'
	const copy = tourCopy[lang]
	const t = copy[name]
	const index = chapters.indexOf(name)
	const next = chapters[index + 1]
	const guide = name === 'ai' ? LIBRARY_MCP_GUIDE_URL : LIBRARY_USER_GUIDE_URL
	return (
		<div className='lp-chapter' data-chapter={name}>
			<section
				className='lp-cover lp-wrap'
				aria-labelledby='chapter-title'
				data-enter=''
			>
				<div className='lp-cover-text'>
					<a href={`${pagePath(lang)}#tour`} className='lp-index-link'>
						<ArrowLeft size={16} aria-hidden />
						{ja ? '星見島の観測会' : 'Stargazing on Hoshimi Island'}
					</a>
					<p className='lp-kicker'>
						<span>0{index + 1}</span>
						{t.label}
					</p>
					<h1 id='chapter-title'>
						{t.title[0]}
						<br />
						<span>{t.title[1]}</span>
					</h1>
					<p className='lp-lead'>{t.lead}</p>
					<div className='lp-cta-row'>
						<a className='lp-btn lp-open' href='#experience'>
							{action ?? t.action}
							<ArrowDown size={18} aria-hidden />
						</a>
					</div>
				</div>
				<figure className='lp-scene' data-enter-media=''>
					<img
						src={chapterImage(name)}
						alt={t.alt}
						width='1600'
						height='1200'
					/>
					{visual}
				</figure>
			</section>
			<section
				className='lp-experience'
				id='experience'
				aria-labelledby='experience-heading'
			>
				<div className='lp-wrap'>{children}</div>
			</section>
			<div className='lp-wrap'>
				<section className='lp-instructions'>
					<div>
						<p className='lp-kicker'>Planet Library</p>
						<h2>{ja ? '自分の記録で試す' : 'Try it with your records'}</h2>
						<a className='lp-link' href={guide}>
							{name === 'ai'
								? ja
									? 'MCPの接続手順'
									: 'Set up MCP (JA)'
								: ja
									? '使い方を読む'
									: 'User guide (JA)'}
							<ArrowUpRight size={16} aria-hidden />
						</a>
					</div>
					<div className='lp-instruction-copy'>
						{instructions}
						<p className='lp-tour-note'>
							{ja
								? '架空のデータを使ったデモです。Libraryでシナリオを作成・閲覧するには、リポジトリの編集権限が必要です。'
								: 'This demo uses fictional records. To create or view scenarios in Library, you need edit access to the repository.'}
						</p>
					</div>
				</section>
				<nav
					aria-label={ja ? '次に読む' : 'Continue exploring'}
					className='lp-next'
				>
					<a
						href={
							next
								? pagePath(lang, next) + nextSearch
								: pagePath(lang, 'use-cases')
						}
					>
						<span>
							<small>
								{next
									? ja
										? '次のページ'
										: 'Up next'
									: ja
										? '企業での活用'
										: 'Use cases'}
							</small>
							<strong>
								{next
									? copy[next].question
									: ja
										? '次は、採用計画で試してみる。'
										: 'Try the hiring simulator.'}
							</strong>
						</span>
						<ArrowRight size={36} aria-hidden />
					</a>
				</nav>
			</div>
		</div>
	)
}
