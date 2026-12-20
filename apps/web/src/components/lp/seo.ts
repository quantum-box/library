import { chapters, tourCopy } from './tour/chapters'

export const landingOrigin = 'https://planet-library.txcloud.app'
export const landingLanguages = ['ja', 'en'] as const
export type LpLanguage = (typeof landingLanguages)[number]
export const pageNames = ['home', ...chapters, 'use-cases', 'pricing'] as const
export type PageName = (typeof pageNames)[number]

const copy = {
	ja: {
		home: {
			title: 'Planet Library | 人とAIのための世界モデル',
			description:
				'Planet Libraryでは、チームの文書とデータベースをつなぎ、ある時点で何がわかっていたかをたどれます。同じ時点から複数のシナリオに分岐し、元の記録を変えずに、人とAIが同じ条件で結果を比較できます。',
		},
		'use-cases': {
			title: '企業での活用 | Planet Library',
			description:
				'採用計画の4案を比較するデモと、社内規程の改訂、製品仕様の管理、入社手続きやAIとの連携にPlanet Libraryを使う方法を紹介します。',
		},
		pricing: {
			title: '従量課金と料金シミュレーション | Planet Library',
			description:
				'Planet Library のリクエスト数に応じたRC料金を試算できます。リソースの利用量で計算するRUとの違いと見積もりの手順も紹介します。',
		},
	},
	en: {
		home: {
			title: 'Planet Library | A world model for people and AI',
			description:
				'Planet Library connects your team’s documents and databases. Revisit what was known on a given day, branch into different scenarios and compare outcomes with AI without changing the original records.',
		},
		'use-cases': {
			title: 'How companies use Planet Library',
			description:
				'Compare four hiring plans and see how teams use Planet Library to track policy changes, product decisions and onboarding instructions, including through MCP.',
		},
		pricing: {
			title: 'Usage-based pricing and calculator | Planet Library',
			description:
				'Estimate monthly request costs in yen, compare Request Count and Request Unit billing and see what to include in a Planet Library quote request.',
		},
	},
}

export function pagePath(lang: LpLanguage, page: PageName = 'home') {
	return (lang === 'ja' ? '/' : '/en/') + (page === 'home' ? '' : `${page}/`)
}

export function pageInfo(lang: LpLanguage, page: PageName = 'home') {
	const path = pagePath(lang, page)
	const locale = lang === 'ja' ? 'ja_JP' : 'en_US'
	if (page === 'home' || page === 'pricing' || page === 'use-cases') {
		return {
			...copy[lang][page],
			path,
			locale,
			image: `/brand/planet-library-share-${lang}.png`,
			imageAlt:
				lang === 'ja'
					? 'Planet Library — 人とAIのための世界モデル'
					: 'Planet Library — A world model for people and AI',
		}
	}
	const chapter = tourCopy[lang][page]
	return {
		path,
		locale,
		title: `${chapter.label} | Planet Library`,
		description: chapter.description,
		image: `/brand/hoshimi/${page}-${lang}.jpg`,
		imageAlt: chapter.title.join(lang === 'ja' ? '' : ' '),
	}
}

export function landingLocation(
	pathname: string,
): { lang: LpLanguage; page: PageName } | undefined {
	for (const lang of landingLanguages) {
		for (const page of pageNames) {
			const canonical = pagePath(lang, page)
			if (pathname === canonical || `${pathname}/` === canonical)
				return { lang, page }
		}
	}
}

// Keep bookmarks from the former single-page site, including the hiring demo.
export function legacyDestination(lang: LpLanguage, hash: string) {
	if (hash === '#pricing') return pagePath(lang, 'pricing')
	if (hash === '#use-cases') return pagePath(lang, 'use-cases')
	if (hash === '#capabilities')
		return `${pagePath(lang, 'use-cases')}#capabilities`
	return null
}
