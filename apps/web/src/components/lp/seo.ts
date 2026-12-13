export const landingOrigin = 'https://planet-library.txcloud.app'
export const landingLanguages = ['ja', 'en'] as const
export type LpLanguage = (typeof landingLanguages)[number]
export const pageNames = ['home', 'use-cases', 'pricing'] as const
export type PageName = (typeof pageNames)[number]

const copy = {
	ja: {
		home: {
			title: 'Planet Library | 人とAIのための世界モデル',
			description:
				'知識のつながりをたどり、過去のある日を再現する。Planet Library では、人とAIが同じ事実をもとに、いくつもの未来を試せます。',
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
				'Trace connections between records, revisit a moment in time and test possible futures. People and AI can start from the same evidence in Planet Library.',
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
	return {
		...copy[lang][page],
		path: pagePath(lang, page),
		locale: lang === 'ja' ? 'ja_JP' : 'en_US',
		imageAlt:
			lang === 'ja'
				? 'Planet Library — 人とAIのための世界モデル'
				: 'Planet Library — A world model for people and AI',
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
