import { ArrowUpRight } from 'lucide-react'
import { Brand, OpenLibrary, siteLinks } from './Header'
import {
	LIBRARY_MCP_GUIDE_URL,
	LIBRARY_USER_GUIDE_URL,
	contactUrl,
} from './links'
import { type LpLanguage, type PageName, pagePath } from './seo'
import { chapters, tourCopy } from './tour/chapters'

export function Footer({ lang, page }: { lang: LpLanguage; page: PageName }) {
	const ja = lang === 'ja'
	const columns = [
		{ title: 'Library', items: siteLinks(lang) },
		{
			title: ja ? '体験ツアー' : 'Guided tour',
			items: chapters.map(page => ({
				label: tourCopy[lang][page].label,
				href: pagePath(lang, page),
			})),
		},
		{
			title: ja ? 'ガイド' : 'Guides',
			items: [
				{
					label: ja ? '文書と表のデモ' : 'Documents and tables',
					href: `${pagePath(lang)}#try`,
				},
				{
					label: ja ? '製品画面' : 'Product screens',
					href: `${pagePath(lang)}#product`,
				},
				{
					label: ja ? '使い方' : 'User guide (JA)',
					href: LIBRARY_USER_GUIDE_URL,
				},
				{
					label: ja ? 'MCPの接続手順' : 'Set up MCP (JA)',
					href: LIBRARY_MCP_GUIDE_URL,
				},
				{
					label: ja ? '採用計画のデモ' : 'Hiring demo',
					href: `${pagePath(lang, 'use-cases')}#capabilities`,
				},
			],
		},
		{
			title: 'Quantum Box',
			items: [
				{
					label: ja ? '運営会社' : 'Company',
					href: 'https://quantum-box.com/',
				},
				{
					label: ja ? 'プロダクト' : 'Products',
					href: 'https://quantum-box.com/products',
				},
				{ label: ja ? 'お問い合わせ' : 'Contact', href: contactUrl },
			],
		},
	]
	return (
		<footer className='lp-footer'>
			<div className='lp-wrap'>
				{page === 'home' && (
					<section className='lp-vision' id='roadmap'>
						<div>
							<h2>
								{ja
									? '100年後にも、判断の理由を。'
									: 'A decision someone can trace a century from now.'}
							</h2>
							<p>
								{ja
									? '今日の決断を、未来の人が当時の記録からたどり、別の選択肢まで試せるように。私たちは、組織や世代を越えて知識のつながりを残せる世界を目指しています。'
									: 'Imagine opening a decision a century later, reading the evidence as it was then and testing the paths people could have taken. We want these connections to survive across generations and organizations.'}
							</p>
						</div>
						<OpenLibrary lang={lang} />
					</section>
				)}
				<div className='lp-directory'>
					<Brand lang={lang} />
					{columns.map(({ items, title }) => (
						<nav key={title} aria-label={title}>
							<h3>{title}</h3>
							{items.map(item => (
								<a key={item.href} href={item.href}>
									{item.label}
									{item.href.startsWith('https:') && (
										<ArrowUpRight aria-hidden size={14} />
									)}
								</a>
							))}
						</nav>
					))}
				</div>
				<div className='lp-legal'>
					<span>© {new Date().getFullYear()} Quantum Box, Inc.</span>
					<a href='https://quantum-box.com/terms'>
						{ja ? '利用規約' : 'Terms'}
					</a>
					<a href='https://quantum-box.com/privacy'>
						{ja ? 'プライバシー' : 'Privacy'}
					</a>
					<a href='https://quantum-box.com/legal'>
						{ja ? '特定商取引法に基づく表記' : 'Commercial disclosure'}
					</a>
					<a href='https://quantum-box.com/security'>
						{ja ? 'セキュリティ' : 'Security'}
					</a>
					{page === 'home' && (
						<a href='https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/'>
							{ja ? '地図データ · Natural Earth' : 'Map data · Natural Earth'}
						</a>
					)}
				</div>
			</div>
		</footer>
	)
}
